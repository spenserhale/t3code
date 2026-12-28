import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelStatsSnapshot } from "@t3tools/contracts/modelStats";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import { createModelStatsQueryAtomFamily, MODEL_STATS_STALE_TIME_MS } from "./modelStats.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("model-stats-environment"),
  label: "Model stats environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const snapshot = (score: number): ModelStatsSnapshot => ({
  codingAgent: { status: "ok", rows: [{ model: "GPT-6.2 Sol", score }] },
  intelligence: { status: "missingKey", rows: [] },
});

it.effect("asks again once the cached snapshot is stale or the source key changes", () =>
  Effect.gen(function* () {
    let now = 0;
    using _now = vi.spyOn(Date, "now").mockImplementation(() => now);
    let requests = 0;
    const session = {
      client: {
        [WS_METHODS.serverGetModelStats]: () => Effect.sync(() => snapshot(++requests)),
      },
    } as unknown as RpcSession.RpcSession;
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: TARGET,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
      }),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const environments = EnvironmentRegistry.EnvironmentRegistry.of({
      run: (_environmentId, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      followStream: (_environmentId, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    const runtime = Atom.runtime(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
    );
    const sourceKey = Atom.make("");
    const atom = createModelStatsQueryAtomFamily(
      runtime,
      () => sourceKey,
    )({
      environmentId: TARGET.environmentId,
      input: {},
    });
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const remount = Effect.gen(function* () {
      const unmount = registry.mount(atom);
      yield* Effect.yieldNow;
      const value = yield* AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true });
      yield* Effect.yieldNow;
      unmount();
      yield* Effect.yieldNow;
      return value.codingAgent.rows[0]?.score;
    });

    expect(yield* remount).toBe(1);
    now = MODEL_STATS_STALE_TIME_MS - 60_000;
    expect(yield* remount).toBe(1);
    expect(requests).toBe(1);

    now = MODEL_STATS_STALE_TIME_MS;
    expect(yield* remount).toBe(2);
    expect(requests).toBe(2);

    registry.set(sourceKey, "set");
    expect(yield* remount).toBe(3);
  }),
);
