// oxlint-disable effecttsgo/node-builtin-import -- fixtures are read once at module load, outside any Effect.
import { expect, it } from "@effect/vitest";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NodeFS from "node:fs";

import * as ServerSettings from "../serverSettings.ts";
import * as ModelStats from "./ModelStats.ts";

const PAGE = NodeFS.readFileSync(`${import.meta.dirname}/fixtures/coding-agents.html`, "utf8");
const API_PAGES = [1, 2].map((page) =>
  NodeFS.readFileSync(`${import.meta.dirname}/fixtures/intelligence-page-${page}.json`, "utf8"),
);

/** Artificial Analysis as the service sees it: the page, the paged API, and what was asked. */
function fakeArtificialAnalysis(gate?: {
  readonly started: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}) {
  const state = { failing: false, pageReads: 0, apiKeys: [] as Array<string | undefined> };
  const client = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      if (gate) {
        yield* Deferred.succeed(gate.started, undefined);
        yield* Deferred.await(gate.release);
      }
      if (url.pathname === "/agents/coding-agents") {
        state.pageReads += 1;
        // A page without its data reads as a redesign, not as an empty leaderboard.
        return HttpClientResponse.fromWeb(
          request,
          new Response(state.failing ? "<html><body>Maintenance</body></html>" : PAGE),
        );
      }
      state.apiKeys.push(request.headers["x-api-key"]);
      if (state.failing) {
        return HttpClientResponse.fromWeb(request, new Response("slow down", { status: 429 }));
      }
      const page = API_PAGES[Number(url.searchParams.get("page")) - 1];
      return HttpClientResponse.fromWeb(
        request,
        new Response(page, { headers: { "content-type": "application/json" } }),
      );
    }),
  );
  return { state, client };
}

const layer = (settings: Partial<ServerSettingsValue>, client: HttpClient.HttpClient) =>
  Layer.effect(ModelStats.ModelStats, ModelStats.make).pipe(
    Layer.provideMerge(ServerSettings.layerTest(settings)),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(
      Layer.succeed(SecretResolver.SecretResolver, {
        label: (provider) => Effect.succeed(provider),
        read: (references) => Effect.succeed(references.map(() => undefined)),
        invalidate: () => Effect.void,
      }),
    ),
  );

it.effect("answers from memory for 24 hours, then reads both sources again", () => {
  const fake = fakeArtificialAnalysis();
  return Effect.gen(function* () {
    const stats = yield* ModelStats.ModelStats;
    const first = yield* stats.get;
    expect(first.codingAgent).toMatchObject({
      status: "ok",
      fetchedAt: "1970-01-01T00:00:00.000Z",
    });
    expect(first.codingAgent.rows).toHaveLength(9);
    expect(first.intelligence).toMatchObject({
      status: "ok",
      fetchedAt: "1970-01-01T00:00:00.000Z",
    });
    expect(first.intelligence.rows).toHaveLength(7);
    expect(fake.state).toMatchObject({ pageReads: 1, apiKeys: ["key-1", "key-1"] });

    yield* TestClock.adjust("23 hours");
    expect(yield* stats.get).toEqual(first);
    expect(fake.state).toMatchObject({ pageReads: 1, apiKeys: ["key-1", "key-1"] });

    yield* TestClock.adjust("1 hour");
    const next = yield* stats.get;
    expect(next.codingAgent.fetchedAt).toBe("1970-01-02T00:00:00.000Z");
    expect(fake.state).toMatchObject({
      pageReads: 2,
      apiKeys: ["key-1", "key-1", "key-1", "key-1"],
    });
  }).pipe(Effect.provide(layer({ artificialAnalysisApiKey: "key-1" }, fake.client)));
});

it.effect("keeps the last good rows when a refresh fails, and tries again after 15 minutes", () => {
  const fake = fakeArtificialAnalysis();
  return Effect.gen(function* () {
    const stats = yield* ModelStats.ModelStats;
    const good = yield* stats.get;

    fake.state.failing = true;
    yield* TestClock.adjust("24 hours");
    const failed = yield* stats.get;
    expect(failed).toEqual({
      codingAgent: { ...good.codingAgent, status: "failed" },
      intelligence: { ...good.intelligence, status: "failed" },
    });
    expect(fake.state).toMatchObject({ pageReads: 2, apiKeys: ["key-1", "key-1", "key-1"] });

    yield* TestClock.adjust("14 minutes");
    expect(yield* stats.get).toEqual(failed);
    expect(fake.state.pageReads).toBe(2);

    fake.state.failing = false;
    yield* TestClock.adjust("1 minute");
    const recovered = yield* stats.get;
    expect(recovered.codingAgent).toMatchObject({
      status: "ok",
      fetchedAt: "1970-01-02T00:15:00.000Z",
    });
    expect(recovered.intelligence.status).toBe("ok");
    expect(fake.state.pageReads).toBe(3);
  }).pipe(Effect.provide(layer({ artificialAnalysisApiKey: "key-1" }, fake.client)));
});

it.effect("asks the API nothing without a key", () => {
  const fake = fakeArtificialAnalysis();
  return Effect.gen(function* () {
    const stats = yield* ModelStats.ModelStats;
    const snapshot = yield* stats.get;
    expect(snapshot.intelligence).toEqual({ status: "missingKey", rows: [] });
    expect(snapshot.codingAgent.status).toBe("ok");
    expect(fake.state).toMatchObject({ pageReads: 1, apiKeys: [] });
  }).pipe(Effect.provide(layer({}, fake.client)));
});

it.effect("reads the API again at once when the key changes", () => {
  const fake = fakeArtificialAnalysis();
  return Effect.gen(function* () {
    const stats = yield* ModelStats.ModelStats;
    yield* stats.get;
    yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
      artificialAnalysisApiKey: "key-2",
    });
    expect((yield* stats.get).intelligence.status).toBe("ok");
    expect(fake.state).toMatchObject({
      pageReads: 1,
      apiKeys: ["key-1", "key-1", "key-2", "key-2"],
    });
  }).pipe(Effect.provide(layer({ artificialAnalysisApiKey: "key-1" }, fake.client)));
});

it.effect("shares one read between callers that arrive while it runs", () =>
  Effect.gen(function* () {
    const gate = { started: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
    const fake = fakeArtificialAnalysis(gate);
    yield* Effect.gen(function* () {
      const stats = yield* ModelStats.ModelStats;
      const callers = yield* Effect.forEach([1, 2, 3], () => Effect.forkChild(stats.get));
      yield* Deferred.await(gate.started);
      yield* Deferred.succeed(gate.release, undefined);
      const snapshots = yield* Fiber.joinAll(callers);
      expect(snapshots.map((snapshot) => snapshot.codingAgent.status)).toEqual(["ok", "ok", "ok"]);
      expect(fake.state).toMatchObject({ pageReads: 1, apiKeys: ["key-1", "key-1"] });
    }).pipe(Effect.provide(layer({ artificialAnalysisApiKey: "key-1" }, fake.client)));
  }),
);
