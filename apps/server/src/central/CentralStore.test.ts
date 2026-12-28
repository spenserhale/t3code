import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CENTRAL_MAX_NAMESPACES,
  CENTRAL_MAX_VALUE_BYTES,
  EMPTY_CENTRAL_STATE,
} from "@t3tools/contracts/central";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as CentralStore from "./CentralStore.ts";

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-central-store-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const studio = { environmentId: EnvironmentId.make("environment-studio"), label: "Studio" };
const server = { environmentId: EnvironmentId.make("environment-server"), label: "Server" };
const doc = (revision: number, value: Record<string, unknown> = {}) => ({
  revision,
  updatedAt: "2026-12-01T00:00:00.000Z",
  value,
});

it.effect("starts with no central and no defaults", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    assert.strictEqual((yield* store.state).role, "none");
    assert.deepStrictEqual(yield* store.defaults, {});
  }).pipe(Effect.provide(layer)),
);

it.effect("writes on central only, counts revisions, and keeps them across restarts", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    const refused = yield* Effect.flip(store.write("plans", { a: 1 }));
    assert.strictEqual(refused.reason, "not-central");
    yield* store.becomeCentral;
    assert.strictEqual((yield* store.write("plans", { a: 1 })).revision, 1);
    assert.strictEqual((yield* store.write("plans", { a: 2 })).revision, 2);

    const restarted = yield* CentralStore.make;
    const state = yield* restarted.state;
    assert.strictEqual(state.role, "central");
    assert.deepStrictEqual(state.documents.plans?.value, { a: 2 });
    assert.strictEqual(state.documents.plans?.revision, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("never gives out a revision twice, even after a document it could not read", () =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* TestClock.adjust("1 second");
    const store = yield* CentralStore.make;
    yield* store.becomeCentral;
    assert.strictEqual((yield* store.write("plans", { a: 1 })).revision, 1000);
    assert.strictEqual((yield* store.write("plans", { a: 2 })).revision, 1001);

    // A count that starts over would reach a revision that a follower holds with another value.
    yield* fs.writeFileString(path.join(stateDir, "central", "plans.json"), "not json");
    yield* TestClock.adjust("1 second");
    const restarted = yield* CentralStore.make;
    assert.strictEqual((yield* restarted.write("plans", { a: 3 })).revision, 2000);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a value over the size limit and a namespace over the count limit", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    yield* store.becomeCentral;
    const big = yield* Effect.flip(
      store.write("plans", { text: "x".repeat(CENTRAL_MAX_VALUE_BYTES) }),
    );
    assert.strictEqual(big.reason, "too-large");
    yield* Effect.forEach(
      Array.from({ length: 32 }, (_, index) => index),
      (index) => store.write(`ns${index}`, {}),
    );
    const many = yield* Effect.flip(store.write("oneMore", {}));
    assert.strictEqual(many.reason, "too-many");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a pulled copy, its defaults, and the last error", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    yield* store.follow(studio);
    yield* store.recordPull(studio.environmentId, {
      defaults: doc(4, { usageModelAliases: { x: "y" } }),
      plans: doc(1),
    });
    assert.deepStrictEqual(yield* store.defaults, { usageModelAliases: { x: "y" } });

    yield* store.recordPullFailure(studio.environmentId, "Studio did not answer.");
    const restarted = yield* CentralStore.make;
    const state = yield* restarted.state;
    assert.strictEqual(state.role, "follower");
    assert.deepStrictEqual(state.central, studio);
    assert.strictEqual(state.lastError, "Studio did not answer.");
    assert.strictEqual(state.documents.plans?.revision, 1);
    // A pull brings only what changed, so it adds to what is held.
    yield* restarted.recordPull(studio.environmentId, { plans: doc(2) });
    const after = yield* restarted.state;
    assert.strictEqual(after.lastError, null);
    assert.strictEqual(after.documents.plans?.revision, 2);
    assert.strictEqual(after.documents.defaults?.revision, 4);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a pull over central's own limits and keeps the copy it held", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    yield* store.follow(studio);
    yield* store.recordPull(studio.environmentId, { plans: doc(1, { kept: true }) });
    const held = yield* store.state;
    const refusal = (documents: Record<string, ReturnType<typeof doc>>) =>
      Effect.map(
        Effect.flip(store.recordPull(studio.environmentId, documents)),
        ({ reason }) => reason,
      );

    const tooLarge = doc(2, { text: "x".repeat(CENTRAL_MAX_VALUE_BYTES) });
    assert.strictEqual(yield* refusal({ plans: tooLarge, usagePage: doc(1) }), "too-large");
    // One too many, with the one it holds.
    const more = Array.from({ length: CENTRAL_MAX_NAMESPACES }, (_, index) => `ns${index}`);
    assert.strictEqual(
      yield* refusal(Object.fromEntries(more.map((name) => [name, doc(1)]))),
      "too-many",
    );
    assert.deepStrictEqual(yield* store.state, held);
    assert.deepStrictEqual(yield* (yield* CentralStore.make).state, held);
  }).pipe(Effect.provide(layer)),
);

it.effect("says why a pull failed even when it cannot save that", () =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = yield* CentralStore.make;
    yield* store.follow(studio);
    // A folder where the cache file was makes the save fail, as a full disk would.
    const cacheFile = path.join(stateDir, "central-cache.json");
    yield* fs.remove(cacheFile);
    yield* fs.makeDirectory(cacheFile);
    yield* Effect.exit(store.recordPullFailure(studio.environmentId, "Studio did not answer."));
    assert.strictEqual((yield* store.state).lastError, "Studio did not answer.");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps following when it cannot read one document of its copy", () =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(stateDir, "central-cache.json"),
      JSON.stringify({
        central: studio,
        lastPulledAt: null,
        lastError: null,
        documents: { plans: doc(1), broken: { revision: "one" }, "../elsewhere": doc(1) },
      }),
    );
    assert.deepStrictEqual(yield* (yield* CentralStore.make).state, {
      ...EMPTY_CENTRAL_STATE,
      role: "follower",
      central: studio,
      documents: { plans: doc(1) },
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("forgets the old central's copy when it follows another machine", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    yield* store.follow(studio);
    yield* store.recordPull(studio.environmentId, { plans: doc(3) });
    yield* store.follow(server);
    assert.deepStrictEqual((yield* store.state).documents, {});

    // A pull from the old central can end after the new one was chosen.
    yield* store.recordPull(studio.environmentId, { plans: doc(4) });
    yield* store.recordPullFailure(studio.environmentId, "Studio did not answer.");
    const state = yield* store.state;
    assert.deepStrictEqual(state.documents, {});
    assert.isNull(state.lastPulledAt);
    assert.isNull(state.lastError);
    assert.deepStrictEqual(yield* (yield* CentralStore.make).state, state);
  }).pipe(Effect.provide(layer)),
);

it.effect("stays central across a restart when it cannot save the machine to follow", () =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = yield* CentralStore.make;
    yield* store.becomeCentral;
    // A folder where the cache file goes makes the save fail, as a full disk would.
    yield* fs.makeDirectory(path.join(stateDir, "central-cache.json"));
    assert.strictEqual((yield* Effect.flip(store.follow(studio))).reason, "storage");
    const restarted = yield* CentralStore.make;
    assert.strictEqual((yield* restarted.state).role, "central");
  }).pipe(Effect.provide(layer)),
);

it.effect("holds what its files hold through every change of role", () =>
  Effect.gen(function* () {
    const store = yield* CentralStore.make;
    /** The state, which a restart finds again. */
    const held = Effect.gen(function* () {
      const state = yield* store.state;
      assert.deepStrictEqual(yield* (yield* CentralStore.make).state, state);
      return state;
    });
    const follower = { ...EMPTY_CENTRAL_STATE, role: "follower" as const, central: studio };
    const central = { ...EMPTY_CENTRAL_STATE, role: "central" as const };

    yield* store.becomeCentral;
    const own = yield* store.write("plans", { own: true });
    assert.deepStrictEqual(yield* held, { ...central, documents: { plans: own } });
    yield* store.stop;
    assert.deepStrictEqual(yield* held, EMPTY_CENTRAL_STATE);

    const copy = { plans: doc(3), usagePage: doc(1) };
    yield* store.follow(studio);
    yield* store.recordPull(studio.environmentId, copy);
    assert.deepStrictEqual(yield* held, {
      ...follower,
      lastPulledAt: "1970-01-01T00:00:00.000Z",
      documents: copy,
    });

    // Its own data, not the copy it held.
    yield* store.becomeCentral;
    assert.deepStrictEqual(yield* held, { ...central, documents: { plans: own } });
    // A machine that followed it before knows the revision it gave out then.
    assert.isAbove((yield* store.write("plans", { own: false })).revision, own.revision);

    yield* store.follow(studio);
    assert.deepStrictEqual(yield* held, follower);
    yield* store.stop;
    assert.deepStrictEqual(yield* held, EMPTY_CENTRAL_STATE);
  }).pipe(Effect.provide(layer)),
);

it.effect("holds what its files hold when its old copy cannot be removed", () =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = yield* CentralStore.make;
    yield* store.follow(studio);
    // Non-recursive removal refuses a nonempty directory.
    const cacheFile = path.join(stateDir, "central-cache.json");
    yield* fs.remove(cacheFile);
    yield* fs.makeDirectory(cacheFile);
    yield* fs.writeFileString(path.join(cacheFile, "keep"), "occupied");
    const roles = Effect.gen(function* () {
      const restarted = yield* CentralStore.make;
      return [(yield* store.state).role, (yield* restarted.state).role];
    });

    yield* Effect.exit(store.becomeCentral);
    assert.deepStrictEqual(yield* roles, ["central", "central"]);
    assert.strictEqual((yield* Effect.flip(store.stop)).reason, "storage");
    assert.deepStrictEqual(yield* roles, ["central", "central"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("holds what its files hold when a caller is interrupted between the two", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const saved = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    let pause = Effect.void;
    const pausing = FileSystem.FileSystem.of({
      ...fs,
      rename: (from, to) => fs.rename(from, to).pipe(Effect.andThen(Effect.suspend(() => pause))),
    });
    const store = yield* CentralStore.make.pipe(
      Effect.provideService(FileSystem.FileSystem, pausing),
    );
    yield* store.becomeCentral;
    pause = Deferred.succeed(saved, undefined).pipe(Effect.andThen(Deferred.await(resume)));
    const write = yield* store.write("plans", { a: 1 }).pipe(Effect.forkChild);
    yield* Deferred.await(saved);
    // As when the client that asked disconnects: the file is written, the state is not yet.
    const interrupt = yield* Fiber.interrupt(write).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.succeed(resume, undefined);
    yield* Fiber.join(interrupt);

    const restarted = yield* CentralStore.make;
    assert.deepStrictEqual((yield* restarted.state).documents.plans?.value, { a: 1 });
    assert.deepStrictEqual(yield* store.state, yield* restarted.state);
  }).pipe(Effect.provide(layer)),
);

it.effect("ignores files it cannot read", () =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.join(stateDir, "central"), { recursive: true });
    yield* fs.writeFileString(path.join(stateDir, "central", "_role.json"), '{"role":"central"}');
    yield* fs.writeFileString(path.join(stateDir, "central", "plans.json"), "not json");
    const store = yield* CentralStore.make;
    const state = yield* store.state;
    assert.strictEqual(state.role, "central");
    assert.deepStrictEqual(state.documents, {});
  }).pipe(Effect.provide(layer)),
);
