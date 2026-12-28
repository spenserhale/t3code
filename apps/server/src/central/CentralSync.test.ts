import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CENTRAL_LINK_ROUTE,
  CENTRAL_MAX_NAMESPACES,
  CENTRAL_MAX_VALUE_BYTES,
  EMPTY_CENTRAL_STATE,
} from "@t3tools/contracts/central";
import {
  managedPolicyDeniedMessage,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CentralHttp from "./centralHttp.ts";
import * as CentralStore from "./CentralStore.ts";
import * as CentralSync from "./CentralSync.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const studio = descriptorOf("environment-studio", "Studio", { central: true });
const studioRef = { environmentId: studio.environmentId, label: "Studio" };
const serverRef = { environmentId: EnvironmentId.make("environment-server"), label: "Server" };
const document = (revision: number) => ({
  revision,
  updatedAt: "2026-12-01T00:00:00.000Z",
  value: { a: revision },
});

/** A machine's own store, on files of its own. */
const makeStore = CentralStore.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-central-sync-" })),
  Layer.provide(NodeServices.layer),
  Layer.fresh,
  Layer.build,
  Effect.map((context) => Context.get(context, CentralStore.CentralStore)),
);

/** Studio, a central server, and a laptop linked to it read-only that syncs over a real socket. */
const makePair = Effect.fnUntraced(function* (
  options: {
    readonly autoStart?: boolean;
    /** Answers the laptop's pulls instead of Studio's central server. */
    readonly route?: typeof CentralHttp.layer;
    readonly links?: (links: PeerLinks.PeerLinks["Service"]) => PeerLinks.PeerLinks["Service"];
  } = {},
) {
  const central = yield* makeStore;
  yield* central.becomeCentral;
  const b = yield* servePeer(studio, Layer.empty, options.route ?? CentralHttp.layer).pipe(
    Effect.provideService(CentralStore.CentralStore, central),
  );
  const a = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
  const links = Context.get(a, PeerLinks.PeerLinks);
  const link = yield* linkTo(links, b, "read-only");
  const store = yield* makeStore;
  const asked = yield* Ref.make<ReadonlyArray<string | null>>([]);
  const answered = yield* Queue.unbounded<number>();
  const layerHttpClient = Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      client.pipe(
        HttpClient.tapRequest(({ url }) =>
          Ref.update(asked, (all) => [...all, new URL(url).searchParams.get("since")]),
        ),
        HttpClient.tap((response) => Queue.offer(answered, response.status)),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer));
  const context = yield* Layer.effect(
    CentralSync.CentralSync,
    CentralSync.make({ autoStart: options.autoStart ?? false }),
  ).pipe(
    Layer.provide(Layer.succeed(CentralStore.CentralStore, store)),
    Layer.provide(Layer.succeed(PeerLinks.PeerLinks, options.links?.(links) ?? links)),
    Layer.provide(layerHttpClient),
    Layer.build,
  );
  return {
    b,
    link,
    links,
    /** Studio's store, where the data is written. */
    central,
    /** The laptop's store, where its copy is kept. */
    store,
    sync: Context.get(context, CentralSync.CentralSync),
    /** The revisions each pull said it holds. */
    asked,
    /** The status of each answer a pull got, once its headers arrived. */
    answered,
  };
});

/** Waits until a store holds the `plans` written as `{ a }`. */
const pulled = (store: CentralStore.CentralStore["Service"], a: number) =>
  store.changes.pipe(
    Stream.filter((state) => state.documents.plans?.value.a === a),
    Stream.runHead,
  );

it.effect("pulls what the central server changed, and renews the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair();
      yield* pair.central.write("plans", { a: 1 });
      yield* pair.central.write("usagePage", { b: 1 });
      yield* pair.sync.follow(studio.environmentId);
      expect(yield* pair.store.state).toEqual({
        role: "follower",
        central: studioRef,
        lastPulledAt: "1970-01-01T00:00:00.000Z",
        lastError: null,
        documents: (yield* pair.central.state).documents,
      });

      yield* TestClock.adjust("20 days");
      const changed = yield* pair.central.write("plans", { a: 2 });
      yield* Effect.all([pair.sync.syncNow, pair.sync.syncNow], { concurrency: "unbounded" });
      const after = yield* pair.store.state;
      expect(after.documents).toEqual((yield* pair.central.state).documents);
      expect(after.documents.plans?.value).toEqual({ a: 2 });
      expect(after.lastPulledAt).toBe("1970-01-21T00:00:00.000Z");
      // One at a time, so the last one asks with what the one before it brought.
      expect(yield* Ref.get(pair.asked)).toEqual([
        "{}",
        '{"plans":1,"usagePage":1}',
        `{"plans":${changed.revision},"usagePage":1}`,
      ]);

      const link = Option.getOrThrow(yield* pair.links.get(studio.environmentId));
      expect(DateTime.formatIso(link.expiresAt)).toBe(
        DateTime.formatIso(DateTime.add(pair.link.expiresAt, { days: 20 })),
      );
      expect(Option.map(Option.fromNullishOr(link.lastReachedAt), DateTime.formatIso)).toEqual(
        Option.some("1970-01-21T00:00:00.000Z"),
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps its copy and says why when a pull fails", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const policy: ManagedPolicySummary = {
        organization: "Example Corp",
        lockedSettings: [],
        limits: { linkedEnvironments: false },
      };
      let policyThere: ManagedPolicySummary | undefined;
      let offHere: string | undefined;
      const pair = yield* makePair({
        route: CentralHttp.layer.pipe(
          HttpRouter.provideRequest(
            Layer.effect(
              ServerSettings.ServerSettingsService,
              Effect.map(ServerSettings.ServerSettingsService, (settings) => ({
                ...settings,
                get managedPolicy() {
                  return policyThere;
                },
              })),
            ).pipe(Layer.provide(ServerSettings.layerTest()), Layer.orDie),
          ),
        ),
        links: (links) => ({
          ...links,
          get disabled() {
            return offHere;
          },
        }),
      });
      yield* pair.central.write("plans", { a: 1 });
      yield* pair.sync.follow(studio.environmentId);
      const copy = (yield* pair.store.state).documents;
      yield* pair.central.write("plans", { a: 2 });
      /** Why a pull failed, as the machine's status says it and as its link does. */
      const failure = Effect.gen(function* () {
        yield* pair.sync.syncNow;
        const { documents, lastError } = yield* pair.store.state;
        expect(documents).toEqual(copy);
        const link = yield* pair.links.get(studio.environmentId);
        return {
          status: lastError,
          link: Option.getOrNull(Option.map(link, (stored) => stored.lastError)),
        };
      });

      yield* pair.central.stop;
      // The link itself still works.
      expect(yield* failure).toEqual({
        status: "Studio is not a central server. Turn it on there, or stop following it.",
        link: null,
      });
      yield* pair.central.becomeCentral;

      policyThere = policy;
      const refusedThere =
        "Studio has linked environments turned off. If it runs an older T3 Code version, update it or turn them on in its Settings → Labs.";
      expect(yield* failure).toEqual({ status: refusedThere, link: refusedThere });
      policyThere = undefined;

      yield* Ref.set(pair.b.bearers, []);
      offHere = managedPolicyDeniedMessage(policy.organization, "linked environments");
      expect((yield* failure).status).toBe(offHere);
      offHere = undefined;
      // A version without a central server is never asked for its data.
      yield* Ref.set(pair.b.descriptor, descriptorOf("environment-studio", "Studio"));
      expect((yield* failure).status).toBe(
        "Studio runs a T3 Code version without a central server. Update it.",
      );
      expect(yield* Ref.get(pair.b.bearers)).toEqual([]);
      yield* Ref.set(pair.b.descriptor, studio);

      yield* pair.sync.syncNow;
      expect(yield* pair.store.state).toMatchObject({
        lastError: null,
        documents: { plans: { revision: 2 } },
      });
      expect(Option.getOrThrow(yield* pair.links.get(studio.environmentId)).lastError).toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("says when its link no longer works", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair();
      yield* pair.sync.follow(studio.environmentId);
      const status = pair.sync.syncNow.pipe(
        Effect.andThen(pair.store.state),
        Effect.map((state) => state.lastError),
      );
      expect(yield* status).toBeNull();

      yield* pair.b.auth.revokeSession((yield* pair.b.linkedSessions)[0]!.sessionId);
      expect(yield* status).toBe(
        "Studio refused the sync. Its link may have been revoked there; link it again.",
      );
      yield* TestClock.adjust("31 days");
      expect(yield* status).toBe(
        "The link to Studio expired. Link it again with a new pairing code from Studio.",
      );
      yield* pair.links.unlink(studio.environmentId);
      expect(yield* status).toBe(
        "This machine is no longer linked to Studio. Link it again, or stop following it.",
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("gives up on an answer that does not come, and pulls again after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const arrived = yield* Queue.unbounded<void>();
      const stalled = (status: number) =>
        HttpServerResponse.stream(
          Stream.make("{").pipe(Stream.concat(Stream.never), Stream.encodeText),
          { status, contentType: "application/json" },
        );
      const answer = yield* Ref.make<Effect.Effect<HttpServerResponse.HttpServerResponse>>(
        Effect.never,
      );
      const pair = yield* makePair({
        route: HttpRouter.add(
          "GET",
          CENTRAL_LINK_ROUTE,
          Queue.offer(arrived, undefined).pipe(Effect.andThen(Ref.get(answer)), Effect.flatten),
        ),
      });
      yield* pair.store.follow(studioRef);
      const status = Effect.map(pair.store.state, (state) => state.lastError);

      const silent = yield* pair.sync.syncNow.pipe(Effect.forkScoped);
      yield* Queue.take(arrived);
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(silent);
      expect(yield* status).toBe("Studio did not answer.");
      expect(Option.getOrThrow(yield* pair.links.get(studio.environmentId)).lastError).toBe(
        "Studio did not answer.",
      );

      yield* Ref.set(answer, Effect.succeed(stalled(403)));
      const refused = yield* pair.sync.syncNow.pipe(Effect.forkScoped);
      expect(yield* Queue.take(pair.answered)).toBe(403);
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(refused);
      // A refusal is known by its status, whatever becomes of its body.
      expect(yield* status).toBe(
        "Studio refused the sync. Its link may have been revoked there; link it again.",
      );

      yield* Ref.set(answer, Effect.succeed(stalled(200)));
      const cut = yield* pair.sync.syncNow.pipe(Effect.forkScoped);
      expect(yield* Queue.take(pair.answered)).toBe(200);
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(cut);
      expect(yield* status).toBe("Studio did not answer.");

      yield* Ref.set(answer, Effect.succeed(HttpServerResponse.text("<html></html>")));
      yield* pair.sync.syncNow;
      expect(yield* status).toBe(
        "Studio answered in a shape this version cannot read. Update both machines.",
      );
      yield* Ref.set(
        answer,
        Effect.succeed(HttpServerResponse.jsonUnsafe({ documents: { plans: document(3) } })),
      );
      yield* pair.sync.syncNow;
      expect(yield* pair.store.state).toMatchObject({
        lastError: null,
        documents: { plans: document(3) },
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("takes what it can read of an answer, and nothing of one over the limits", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const answer = yield* Ref.make(HttpServerResponse.empty());
      const pair = yield* makePair({
        route: HttpRouter.add("GET", CENTRAL_LINK_ROUTE, Ref.get(answer)),
      });
      yield* pair.store.follow(studioRef);
      /** What the laptop holds, and why its pull failed, once Studio has answered with this. */
      const after = Effect.fnUntraced(function* (response: HttpServerResponse.HttpServerResponse) {
        yield* Ref.set(answer, response);
        yield* pair.sync.syncNow;
        const { documents, lastError } = yield* pair.store.state;
        return { documents, lastError };
      });
      const answering = (documents: Record<string, unknown>) =>
        after(HttpServerResponse.jsonUnsafe({ documents }));

      // A newer central server can hold kinds of data that this version cannot.
      const held = { plans: document(1) };
      expect(
        yield* answering({ ...held, "not-a-name": document(1), broken: { revision: "one" } }),
      ).toEqual({ documents: held, lastError: null });

      const text = "x".repeat(CENTRAL_MAX_VALUE_BYTES);
      expect(yield* answering({ plans: { ...document(2), value: { text } } })).toEqual({
        documents: held,
        lastError: "The central server keeps at most 256 KB for one kind of data.",
      });

      // Cut off where a central server's data must end, not read to its own end.
      let sent = 0;
      const parts = Stream.range(1, 64).pipe(
        Stream.mapEffect(() =>
          Effect.sync(() => {
            sent += 1;
            return "x".repeat(1024 * 1024);
          }),
        ),
      );
      const tooMuch = Stream.make(
        '{"documents":{"plans":{"revision":2,"value":{},"updatedAt":"',
      ).pipe(Stream.concat(parts), Stream.concat(Stream.make('"}}}')), Stream.encodeText);
      expect(
        yield* after(HttpServerResponse.stream(tooMuch, { contentType: "application/json" })),
      ).toEqual({ documents: held, lastError: "Studio sent more than a central server keeps." });
      expect(sent).toBeLessThan(64);

      // All that a central server can hold still fits.
      const largest = { text: "x".repeat(CENTRAL_MAX_VALUE_BYTES - '{"text":""}'.length) };
      const others = Array.from({ length: CENTRAL_MAX_NAMESPACES - 1 }, (_, index) => [
        `n${String(index).padStart(40, "0")}`,
        { ...document(1), value: largest },
      ]);
      const full = { plans: { ...document(2), value: largest }, ...Object.fromEntries(others) };
      expect((yield* answering(full)).lastError).toBeNull();
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("takes no one else's answer for the central server's", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const elsewhere = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
      const pair = yield* makePair({
        route: Layer.merge(
          HttpRouter.add(
            "GET",
            CENTRAL_LINK_ROUTE,
            HttpServerResponse.empty({ status: 307, headers: { location: "/elsewhere" } }),
          ),
          HttpRouter.add("GET", "/elsewhere", (request) =>
            Ref.update(elsewhere, (all) => [...all, request.headers.authorization]).pipe(
              Effect.as(HttpServerResponse.jsonUnsafe({ documents: { plans: document(3) } })),
            ),
          ),
        ),
      });
      yield* pair.sync.follow(studio.environmentId);
      // Only the address that answered as Studio gets the link's token, and only it is believed.
      expect(yield* Ref.get(elsewhere)).toEqual([]);
      expect(yield* pair.store.state).toMatchObject({
        lastError: "Studio answered HTTP 307.",
        documents: {},
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("drops an answer from a machine it no longer follows", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const arrived = yield* Queue.unbounded<void>();
      const answers = yield* Queue.unbounded<HttpServerResponse.HttpServerResponse>();
      const pair = yield* makePair({
        route: HttpRouter.add(
          "GET",
          CENTRAL_LINK_ROUTE,
          Queue.offer(arrived, undefined).pipe(Effect.andThen(Queue.take(answers))),
        ),
      });
      /** The laptop's state when it turned to Server before Studio answered. */
      const afterTurningAway = Effect.fnUntraced(function* (
        answer: HttpServerResponse.HttpServerResponse,
      ) {
        yield* pair.store.follow(studioRef);
        const pull = yield* pair.sync.syncNow.pipe(Effect.forkScoped);
        yield* Queue.take(arrived);
        yield* pair.store.follow(serverRef);
        yield* Queue.offer(answers, answer);
        yield* Fiber.join(pull);
        return yield* pair.store.state;
      });

      const followsRw = { ...EMPTY_CENTRAL_STATE, role: "follower", central: serverRef };
      expect(
        yield* afterTurningAway(
          HttpServerResponse.jsonUnsafe({ documents: { plans: document(3) } }),
        ),
      ).toEqual(followsRw);
      expect(
        yield* afterTurningAway(
          HttpServerResponse.jsonUnsafe({ error: "not_central" }, { status: 409 }),
        ),
      ).toEqual(followsRw);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("follows only a machine it is linked to", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broken = yield* Ref.make(false);
      const storageError = new PeerLinkError({
        reason: "storage",
        message: "The log has details.",
      });
      const pair = yield* makePair({
        links: (links) => ({
          ...links,
          get: (environmentId) =>
            Effect.flatMap(Ref.get(broken), (fails) =>
              fails ? Effect.fail(storageError) : links.get(environmentId),
            ),
        }),
      });
      const refusal = yield* Effect.flip(pair.sync.follow(serverRef.environmentId));
      expect(refusal.reason).toBe("not-linked");
      yield* Ref.set(broken, true);
      // Links that cannot be read say nothing about whether the machine is linked.
      expect((yield* Effect.flip(pair.sync.follow(studio.environmentId))).reason).toBe("storage");
      expect(yield* pair.store.state).toEqual(EMPTY_CENTRAL_STATE);

      yield* Ref.set(broken, false);
      yield* pair.sync.follow(studio.environmentId);
      expect(yield* pair.store.state).toMatchObject({ central: studioRef, lastError: null });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("asks no one while it follows no one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair();
      yield* pair.sync.syncNow;
      expect(yield* pair.store.state).toEqual(EMPTY_CENTRAL_STATE);
      yield* pair.store.becomeCentral;
      yield* pair.sync.syncNow;
      expect(yield* pair.store.state).toEqual({ ...EMPTY_CENTRAL_STATE, role: "central" });
      expect(yield* Ref.get(pair.asked)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("pulls 10 seconds after it starts and once a day after that", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const pair = yield* makePair({ autoStart: true });
      yield* pair.store.follow(studioRef);
      let asked = 0;
      /** The pulls it started itself. Pulls take turns, so one that is due counts before these two. */
      const started = Effect.gen(function* () {
        yield* pair.sync.syncNow;
        yield* pair.sync.syncNow;
        asked += 2;
        return (yield* Ref.get(pair.asked)).length - asked;
      });

      yield* TestClock.adjust("9 seconds");
      expect(yield* started).toBe(0);
      yield* pair.central.write("plans", { a: 1 });
      yield* TestClock.adjust("1 second");
      yield* pulled(pair.store, 1);
      expect(yield* started).toBe(1);

      yield* TestClock.adjust("23 hours");
      expect(yield* started).toBe(1);
      yield* pair.central.write("plans", { a: 2 });
      yield* TestClock.adjust("1 hour");
      yield* pulled(pair.store, 2);
      expect(yield* started).toBe(2);

      yield* pair.central.write("plans", { a: 3 });
      yield* TestClock.adjust("24 hours");
      yield* pulled(pair.store, 3);
      expect(yield* started).toBe(3);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("pulls nothing by itself before the server is activated", () =>
  Effect.gen(function* () {
    const activation = yield* Deferred.make<void>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const pair = yield* makePair({ autoStart: true });
        yield* pair.store.follow(studioRef);
        yield* TestClock.adjust("1 hour");
        // Waits for any pull under way, so one that should not be would be counted.
        yield* pair.sync.syncNow;
        expect(yield* Ref.get(pair.asked)).toHaveLength(1);

        yield* pair.central.write("plans", { a: 1 });
        yield* Deferred.succeed(activation, undefined);
        yield* TestClock.adjust("10 seconds");
        yield* pulled(pair.store, 1);
      }),
    ).pipe(Effect.provideService(ServerActivation.ServerActivation, Deferred.await(activation)));
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps pulling every day after a pull that broke", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broke = yield* Deferred.make<void>();
      const pair = yield* makePair({
        autoStart: true,
        links: (links) => ({
          ...links,
          get: (environmentId) =>
            Effect.flatMap(Deferred.isDone(broke), (done) =>
              done
                ? links.get(environmentId)
                : Deferred.succeed(broke, undefined).pipe(
                    Effect.andThen(Effect.die("fixture failure")),
                  ),
            ),
        }),
      });
      yield* pair.store.follow(studioRef);
      yield* TestClock.adjust("10 seconds");
      yield* Deferred.await(broke);
      // Waits its turn, so the broken pull is over and the next one is a day away.
      yield* pair.sync.syncNow;
      yield* pair.central.write("plans", { a: 1 });
      yield* TestClock.adjust("24 hours");
      yield* pulled(pair.store, 1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
