import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type CentralDefaults,
  type ManagedPolicyDocument,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as CentralStore from "./CentralStore.ts";

const price = (inputCostPerMillionTokens: number) => ({
  inputCostPerMillionTokens,
  outputCostPerMillionTokens: 1,
});

/** A central server whose defaults the test sets. With `onceRead`, they change as they are read. */
const central = (
  initial: CentralDefaults,
  options: {
    readonly policy?: ManagedPolicyDocument;
    readonly onceRead?: CentralDefaults;
  } = {},
) =>
  Effect.gen(function* () {
    const defaults = yield* SubscriptionRef.make<CentralDefaults>(initial);
    const layer = ServerSettingsModule.layer.pipe(
      Layer.provide(
        Layer.mock(CentralStore.CentralStore)({
          defaults:
            options.onceRead === undefined
              ? SubscriptionRef.get(defaults)
              : SubscriptionRef.getAndSet(defaults, options.onceRead),
          changes: SubscriptionRef.changes(defaults).pipe(Stream.map(() => undefined as never)),
        }),
      ),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ManagedPolicy.layerTest(options.policy)),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3-central-settings-" })),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return { defaults, layer };
  });

const onDisk = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  return JSON.parse(yield* fs.readFileString(settingsPath)) as Partial<ServerSettings>;
});

it.effect("inherits central's defaults and stores only overrides", () =>
  Effect.gen(function* () {
    const { layer } = yield* central({
      usagePriceOverrides: { a: price(1), b: price(2) },
      usageModelAliases: { x: "y" },
    });
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      assert.deepStrictEqual((yield* settings.getSettings).usageModelAliases, { x: "y" });

      // Central's own value is not an override.
      yield* settings.updateSettings({ usagePriceOverrides: { a: price(1), b: price(9) } });
      assert.deepStrictEqual((yield* onDisk).usagePriceOverrides, { b: price(9) });
      assert.deepStrictEqual((yield* settings.getSettings).usagePriceOverrides, {
        a: price(1),
        b: price(9),
      });

      // Writing central's value again drops the override, which is Reset to central.
      yield* settings.updateSettings({ usagePriceOverrides: { b: price(2) } });
      assert.isUndefined((yield* onDisk).usagePriceOverrides);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("shows central's entry as soon as its override is removed", () =>
  Effect.gen(function* () {
    const { layer } = yield* central({ usageModelAliases: { x: "y" } });
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* settings.updateSettings({ usageModelAliases: { x: "z" } });
      const pushed = yield* (yield* settings.subscribeChanges).pipe(
        Stream.runHead,
        Effect.forkChild,
      );
      const saved = yield* settings.updateSettings({ usageModelAliases: { x: null } });
      assert.isUndefined((yield* onDisk).usageModelAliases);
      assert.deepStrictEqual(saved.usageModelAliases, { x: "y" });
      assert.deepStrictEqual((yield* settings.getSettings).usageModelAliases, { x: "y" });
      const sent = Option.getOrThrow(yield* Fiber.join(pushed));
      assert.deepStrictEqual(sent.usageModelAliases, { x: "y" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("pushes new settings to clients when central's defaults change", () =>
  Effect.gen(function* () {
    const { defaults, layer } = yield* central({});
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* settings.start;
      const seen = yield* (yield* settings.subscribeChanges).pipe(
        Stream.map((value) => value.usageModelAliases),
        Stream.filter((aliases) => aliases.x === "y"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(defaults, { usageModelAliases: { x: "y" } });
      assert.isTrue((yield* Fiber.join(seen))._tag === "Some");
      assert.deepStrictEqual((yield* settings.getSettings).usageModelAliases, { x: "y" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps an override when central's value under it changes", () =>
  Effect.gen(function* () {
    const { defaults, layer } = yield* central({ usageModelAliases: { x: "y", inherited: "a" } });
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* settings.updateSettings({ usageModelAliases: { x: "z" } });
      yield* SubscriptionRef.set(defaults, { usageModelAliases: { x: "w", inherited: "b" } });
      assert.deepStrictEqual((yield* onDisk).usageModelAliases, { x: "z" });
      yield* settings.updateSettings({ usageModelAliases: { other: "o" } });
      assert.deepStrictEqual((yield* onDisk).usageModelAliases, { x: "z", other: "o" });
      assert.deepStrictEqual((yield* settings.getSettings).usageModelAliases, {
        x: "z",
        inherited: "b",
        other: "o",
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("stores nothing it only inherited when central's defaults change during a save", () =>
  Effect.gen(function* () {
    const { layer } = yield* central(
      { usageModelAliases: { x: "y" } },
      { onceRead: { usageModelAliases: { x: "w" } } },
    );
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const saved = yield* settings.updateSettings({ usageModelAliases: { other: "o" } });
      assert.deepStrictEqual(saved.usageModelAliases, { x: "y", other: "o" });
      assert.deepStrictEqual((yield* onDisk).usageModelAliases, { other: "o" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("leaves administrator locks on top of central's defaults", () =>
  Effect.gen(function* () {
    const { layer } = yield* central(
      { usageModelAliases: { x: "y" }, usagePriceOverrides: { a: price(1) } },
      {
        policy: {
          schemaVersion: 1,
          organization: "Acme",
          settings: { usageModelAliases: { value: {}, locked: true } },
        },
      },
    );
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      assert.deepStrictEqual((yield* settings.getSettings).usageModelAliases, {});
      assert.deepStrictEqual((yield* settings.getSettings).usagePriceOverrides, { a: price(1) });

      // A save keeps what this machine stored under the lock, which is not what it inherits.
      const saved = yield* settings.updateSettings({ defaultAutoPull: true });
      assert.deepStrictEqual(saved.usageModelAliases, {});
      assert.isUndefined((yield* onDisk).usageModelAliases);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("stores no empty choice when an administrator's default equals central's", () =>
  Effect.gen(function* () {
    const favorites = [{ provider: ProviderInstanceId.make("codex"), model: "gpt-5" }];
    const { defaults, layer } = yield* central(
      { favorites },
      {
        policy: {
          schemaVersion: 1,
          organization: "Acme",
          settings: { favorites: { value: favorites, locked: false } },
        },
      },
    );
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* settings.updateSettings({ defaultAutoPull: true });
      assert.notProperty(yield* onDisk, "favorites");

      // Without central, the administrator's default still applies.
      yield* SubscriptionRef.set(defaults, {});
      const saved = yield* settings.updateSettings({ defaultAutoPull: false });
      assert.deepStrictEqual(saved.favorites, favorites);
    }).pipe(Effect.provide(layer));
  }),
);
