import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  CENTRAL_LINK_ROUTE,
  type CentralState,
  EMPTY_CENTRAL_STATE,
} from "@t3tools/contracts/central";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as HttpRouter from "effect/http/HttpRouter";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as TestClock from "effect/testing/TestClock";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CentralHttp from "./centralHttp.ts";
import * as CentralStore from "./CentralStore.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const studio = descriptorOf("environment-studio", "Studio", { central: true });
const document = (revision: number) => ({
  revision,
  updatedAt: "2026-12-01T00:00:00.000Z",
  value: { a: revision },
});
const central: CentralState = {
  ...EMPTY_CENTRAL_STATE,
  role: "central",
  documents: { plans: document(3), defaults: document(1) },
};

/** Studio, answering with what its store holds, and a laptop linked to it read-only. */
const makePairWith = Effect.fnUntraced(function* (route: typeof CentralHttp.layer) {
  const state = yield* Ref.make(central);
  const b = yield* servePeer(studio, Layer.empty, route).pipe(
    Effect.provide(Layer.mock(CentralStore.CentralStore)({ state: Ref.get(state) })),
  );
  const a = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
  const links = Context.get(a, PeerLinks.PeerLinks);
  const link = yield* linkTo(links, b, "read-only");
  const { token } = yield* links.resolve(studio.environmentId);
  const http = yield* HttpClient.HttpClient;
  const bearer = { authorization: `Bearer ${token}` };
  const get = (query = "", headers: Record<string, string> = bearer) =>
    http.execute(
      HttpClientRequest.get(`${b.url}${CENTRAL_LINK_ROUTE}${query}`).pipe(
        HttpClientRequest.setHeaders(headers),
      ),
    );
  return {
    b,
    state,
    link,
    bearer,
    get,
    /** What it answers once the caller holds these revisions. */
    since: (revisions: Record<string, number>) =>
      get(`?since=${encodeURIComponent(JSON.stringify(revisions))}`).pipe(
        Effect.flatMap((response) => response.json),
      ),
    refusal: (query = "", headers: Record<string, string> = bearer) =>
      get(query, headers).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.json, (body) => ({ status: response.status, body })),
        ),
      ),
  };
});

const makePair = makePairWith(CentralHttp.layer);

const refused = (status: number, error: string) => ({ status, body: { error } });
const layerTest = Layer.merge(NodeHttpServer.layerTest, FetchHttpClient.layer);

it.effect("gives a link what it does not hold, and renews the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair;
      yield* TestClock.adjust("20 days");
      const response = yield* pair.get();
      expect(response.status).toBe(200);
      expect(yield* response.json).toEqual({ documents: central.documents });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]).toBe(
        DateTime.formatIso(DateTime.addDuration(pair.link.expiresAt, Duration.days(20))),
      );

      const { plans, defaults } = central.documents;
      expect(yield* pair.since({})).toEqual({ documents: { plans, defaults } });
      expect(yield* pair.since({ plans: 3 })).toEqual({ documents: { defaults } });
      expect(yield* pair.since({ plans: 2, defaults: 1 })).toEqual({ documents: { plans } });
      // A central server restored from a backup can be behind what the caller holds.
      expect(yield* pair.since({ plans: 9, defaults: 1 })).toEqual({ documents: { plans } });
      expect(yield* pair.since({ plans: 3, defaults: 1 })).toEqual({ documents: {} });
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("admits a link's own session only", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair;
      const agent = yield* pair.b.auth.issueMcpClientSession({
        label: "ChatGPT",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      expect(yield* pair.refusal("", {})).toEqual(refused(401, "unauthorized"));
      // An outside agent's session works through `/mcp`, never here.
      expect(yield* pair.refusal("", { authorization: `Bearer ${agent.token}` })).toEqual(
        refused(403, "not_a_link_session"),
      );
      // A browser page never holds a link's token, so no page's request is served.
      expect(yield* pair.refusal("", { ...pair.bearer, origin: "https://app.t3.codes" })).toEqual(
        refused(403, "origin_not_allowed"),
      );
      expect(yield* pair.refusal("?since=nope")).toEqual(refused(400, "invalid_request"));
      expect(yield* pair.refusal(`?since=${encodeURIComponent('{"../plans":1}')}`)).toEqual(
        refused(400, "invalid_request"),
      );
      expect((yield* pair.get()).status).toBe(200);

      yield* pair.b.auth.revokeSession((yield* pair.b.linkedSessions)[0]!.sessionId);
      expect(yield* pair.refusal()).toEqual(refused(401, "unauthorized"));
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("refuses a link while a managed policy turns linked environments off", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePairWith(
        CentralHttp.layer.pipe(
          HttpRouter.provideRequest(
            ServerSettings.layerTest(
              {},
              {
                organization: "Example Corp",
                lockedSettings: [],
                limits: { linkedEnvironments: false },
              },
            ).pipe(Layer.orDie),
          ),
        ),
      );
      expect(yield* pair.refusal()).toEqual(refused(403, "linked_environments_off"));
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("hands out nothing unless it is the central server", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair;
      yield* Ref.set(pair.state, EMPTY_CENTRAL_STATE);
      expect(yield* pair.refusal()).toEqual(refused(409, "not_central"));
      // A follower's copy is its own: whoever wants the data follows the central server itself.
      yield* Ref.set(pair.state, { ...central, role: "follower" as const });
      expect(yield* pair.refusal()).toEqual(refused(409, "not_central"));
    }),
  ).pipe(Effect.provide(layerTest)),
);
