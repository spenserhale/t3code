import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CENTRAL_WS_METHODS,
  EMPTY_CENTRAL_STATE,
  type CentralState,
} from "@t3tools/contracts/central";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";
import * as CentralHandlers from "./CentralHandlers.ts";
import * as CentralStore from "./CentralStore.ts";
import * as CentralSync from "./CentralSync.ts";

it.effect("answers with no central when the runtime has none", () =>
  Effect.gen(function* () {
    const handlers = yield* CentralHandlers.make;
    const first = yield* handlers[CENTRAL_WS_METHODS.subscribe]({}).pipe(Stream.runHead);
    assert.deepStrictEqual(first, Option.some(EMPTY_CENTRAL_STATE));
    const failed = yield* Effect.flip(
      handlers[CENTRAL_WS_METHODS.write]({ namespace: "plans", value: {} }),
    );
    assert.strictEqual(failed._tag === "CentralError" && failed.reason, "unavailable");
  }),
);

it.effect("routes each action to the store or the sync, and answers with the state", () =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<string>>([]);
    const call = (name: string) => Ref.update(calls, (current) => [...current, name]);
    const state: CentralState = { ...EMPTY_CENTRAL_STATE, role: "central" };
    const layer = Layer.merge(
      Layer.mock(CentralStore.CentralStore)({
        state: Effect.succeed(state),
        changes: Stream.make(state),
        becomeCentral: call("become"),
        stop: call("stop"),
      }),
      Layer.mock(CentralSync.CentralSync)({
        syncNow: call("sync"),
        follow: (id) => call(`follow ${id}`),
      }),
    );
    yield* Effect.gen(function* () {
      const handlers = yield* CentralHandlers.make;
      assert.deepStrictEqual(
        yield* handlers[CENTRAL_WS_METHODS.configure]({ action: "become-central" }),
        state,
      );
      yield* handlers[CENTRAL_WS_METHODS.configure]({
        action: "follow",
        environmentId: EnvironmentId.make("environment-studio"),
      });
      yield* handlers[CENTRAL_WS_METHODS.configure]({ action: "stop" });
      yield* handlers[CENTRAL_WS_METHODS.syncNow]({});
    }).pipe(Effect.provide(layer));
    assert.deepStrictEqual(yield* Ref.get(calls), [
      "become",
      "follow environment-studio",
      "stop",
      "sync",
    ]);
  }),
);

it("takes what reading settings takes to read, and what changing them takes to change", () => {
  const scopeOf = requiredScopeForRpcMethod;
  assert.strictEqual(scopeOf(CENTRAL_WS_METHODS.subscribe), scopeOf(WS_METHODS.serverGetSettings));
  for (const method of [
    CENTRAL_WS_METHODS.write,
    CENTRAL_WS_METHODS.syncNow,
    CENTRAL_WS_METHODS.configure,
  ]) {
    assert.strictEqual(scopeOf(method), scopeOf(WS_METHODS.serverUpdateSettings), method);
  }
});
