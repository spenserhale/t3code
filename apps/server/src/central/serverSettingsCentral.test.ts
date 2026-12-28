import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CentralDefaults } from "@t3tools/contracts/central";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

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

interface Machine {
  readonly policy?: ManagedPolicyDocument;
  /** Stands for what the operating system tells of the settings file. */
  readonly watch?: FileSystem.FileSystem["watch"];
}

const layerMachine = <E, R>(
  store: Layer.Layer<CentralStore.CentralStore, E, R>,
  { policy, watch }: Machine = {},
) =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(
      Layer.effect(
        FileSystem.FileSystem,
        Effect.map(FileSystem.FileSystem, (fs) =>
          FileSystem.FileSystem.of({ ...fs, watch: watch ?? fs.watch }),
        ),
      ),
    ),
    Layer.provideMerge(store),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3-central-settings-" })),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

/** A central server whose defaults the test sets. With `onceRead`, they change as they are read. */
const central = (
  initial: CentralDefaults,
  options: Machine & { readonly onceRead?: CentralDefaults } = {},
) =>
  Effect.gen(function* () {
    const defaults = yield* SubscriptionRef.make<CentralDefaults>(initial);
    const store = Layer.mock(CentralStore.CentralStore)({
      defaults:
        options.onceRead === undefined
          ? SubscriptionRef.get(defaults)
          : SubscriptionRef.getAndSet(defaults, options.onceRead),
      changes: SubscriptionRef.changes(defaults).pipe(Stream.map(() => undefined as never)),
    });
    return { defaults, layer: layerMachine(store, options) };
  });

const onDisk = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  return JSON.parse(yield* fs.readFileString(settingsPath)) as Partial<ServerSettings>;
});

/** Writes the file as a person, or another version, would. */
const editFile = (contents: unknown) =>
  Effect.gen(function* () {
    const { settingsPath } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(settingsPath, JSON.stringify(contents));
  });

/** Every push to clients from here on. */
const pushes = Effect.gen(function* () {
  const settings = yield* ServerSettingsModule.ServerSettingsService;
  return yield* (yield* settings.subscribeChanges).pipe(Stream.toQueue({ capacity: "unbounded" }));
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

it.effect("pushes nothing for the defaults it started with", () =>
  Effect.gen(function* () {
    const { layer } = yield* central({ usageModelAliases: { x: "y" } });
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const pushed = yield* (yield* settings.subscribeChanges).pipe(
        Stream.map((value) => value.defaultAutoPull),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* settings.start;
      // A push for the start would wait for the first save to end, and come before the second.
      yield* settings.updateSettings({ defaultAutoPull: true });
      yield* settings.updateSettings({ defaultAutoPull: false });
      assert.deepStrictEqual(yield* Fiber.join(pushed), [true, false]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("pushes nothing for a pull that changes no default, or that fails", () =>
  Effect.gen(function* () {
    const studio = { environmentId: EnvironmentId.make("environment-studio"), label: "Studio" };
    const store = yield* CentralStore.CentralStore;
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    const pull = (namespace: string, value: Record<string, unknown>) =>
      store.recordPull(studio.environmentId, {
        [namespace]: { revision: 1, updatedAt: "2026-12-01T00:00:00.000Z", value },
      });
    yield* store.follow(studio);
    yield* settings.start;
    const pushed = yield* pushes;
    yield* pull("defaults", { usageModelAliases: { x: "y" } });
    assert.deepStrictEqual((yield* Queue.take(pushed)).usageModelAliases, { x: "y" });

    yield* pull("plans", { a: 1 });
    yield* store.recordPullFailure(studio.environmentId, "Studio did not answer.");
    // A push for either would come while this pull is still being saved.
    yield* pull("defaults", { usageModelAliases: { x: "z" } });
    assert.deepStrictEqual((yield* Queue.take(pushed)).usageModelAliases, { x: "z" });
  }).pipe(Effect.provide(layerMachine(CentralStore.layer))),
);

it.effect.each([{ first: "the edit" as const }, { first: "central" as const }])(
  "settles on the same after an edit by hand and a change of central's, $first first",
  ({ first }) =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const { defaults, layer } = yield* central(
        {},
        {
          watch: (_directory, options) =>
            Stream.suspend(() => {
              options?.onReady?.();
              return Stream.fromQueue(events);
            }),
        },
      );
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        yield* editFile({ usageModelAliases: { x: "y" } });
        yield* settings.start;
        const pushed = yield* pushes;
        const changeCentral = SubscriptionRef.set(defaults, {
          usageModelAliases: { x: "z", theirs: "t" },
        }).pipe(Effect.andThen(Queue.take(pushed)));
        if (first === "central") yield* changeCentral;
        yield* editFile({ usageModelAliases: { x: "z", mine: "m" } });
        if (first === "the edit") yield* changeCentral;
        // On the test clock, so that it passes the watcher's debounce.
        yield* Queue.offer(events, { _tag: "Update", path: "settings.json" }).pipe(
          Effect.delay(1),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual((yield* Queue.take(pushed)).usageModelAliases, {
          x: "z",
          theirs: "t",
          mine: "m",
        });
        assert.deepStrictEqual<unknown>(yield* onDisk, { usageModelAliases: { mine: "m" } });

        yield* SubscriptionRef.set(defaults, { usageModelAliases: { x: "w" } });
        assert.deepStrictEqual((yield* Queue.take(pushed)).usageModelAliases, {
          x: "w",
          mine: "m",
        });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("inherits a value of its own once central holds the same", () =>
  Effect.gen(function* () {
    const { defaults, layer } = yield* central(
      {},
      {
        policy: {
          schemaVersion: 1,
          organization: "Acme",
          settings: {
            defaultAutoPull: { value: true, locked: false },
            usageModelAliases: { value: {}, locked: false },
          },
        },
      },
    );
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const others = {
        // The administrator's default too, and still this machine's own choice.
        defaultAutoPull: true,
        // From a newer version.
        unknownHere: 1,
      };
      yield* editFile({
        ...others,
        usageModelAliases: { x: "y" },
        usagePriceOverrides: { a: price(1), b: price(9) },
      });
      yield* settings.start;
      const pushed = yield* pushes;

      yield* SubscriptionRef.set(defaults, {
        usageModelAliases: { x: "y" },
        usagePriceOverrides: { a: price(1), b: price(2) },
      });
      yield* Queue.take(pushed);
      assert.deepStrictEqual<unknown>(yield* onDisk, {
        ...others,
        usagePriceOverrides: { b: price(9) },
      });

      yield* SubscriptionRef.set(defaults, {
        usageModelAliases: { x: "z" },
        usagePriceOverrides: { a: price(3), b: price(2) },
      });
      const seen = yield* Queue.take(pushed);
      assert.deepStrictEqual(seen.usageModelAliases, { x: "z" });
      assert.deepStrictEqual(seen.usagePriceOverrides, { a: price(3), b: price(9) });

      // A save does the same, and keeps a choice that equals the administrator's default.
      yield* settings.updateSettings({ usageModelAliases: { x: "z", own: "o" } });
      const saved = yield* onDisk;
      assert.isTrue(saved.defaultAutoPull);
      assert.deepStrictEqual(saved.usageModelAliases, { own: "o" });
      assert.deepStrictEqual(saved.usagePriceOverrides, { b: price(9) });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("inherits at its start what its file already shares with central", () =>
  Effect.gen(function* () {
    const { defaults, layer } = yield* central({ usageModelAliases: { x: "y" } });
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* editFile({ usageModelAliases: { x: "y", own: "o" } });
      yield* settings.start;
      assert.deepStrictEqual<unknown>(yield* onDisk, { usageModelAliases: { own: "o" } });

      const pushed = yield* pushes;
      yield* SubscriptionRef.set(defaults, { usageModelAliases: { x: "z" } });
      assert.deepStrictEqual((yield* Queue.take(pushed)).usageModelAliases, { x: "z", own: "o" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("leaves a file that it cannot read alone", () =>
  Effect.gen(function* () {
    const { defaults, layer } = yield* central({});
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      const unreadable = { usageModelAliases: { x: "y" }, defaultAutoPull: "yes" };
      yield* editFile(unreadable);
      yield* settings.start;
      const pushed = yield* pushes;
      yield* SubscriptionRef.set(defaults, { usageModelAliases: { x: "y" } });
      assert.deepStrictEqual((yield* Queue.take(pushed)).usageModelAliases, { x: "y" });
      assert.deepStrictEqual<unknown>(yield* onDisk, unreadable);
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
