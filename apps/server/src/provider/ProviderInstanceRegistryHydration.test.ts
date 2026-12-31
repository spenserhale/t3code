import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderKind,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  deriveProviderInstanceConfigMap,
  layerSettingsWatcher,
} from "./ProviderInstanceRegistryHydration.ts";
import { ProviderInstanceRegistryMutator } from "./ProviderInstanceRegistryMutator.ts";

const projectId = ProjectId.make("project-a");
const instanceId = ProviderInstanceId.make("codex_work");

function settingsWith(overrides: Partial<ServerSettings>): ServerSettings {
  return { ...DEFAULT_SERVER_SETTINGS, ...overrides };
}

describe("deriveProviderInstanceConfigMap", () => {
  it("turns a machine-disabled instance on when a project enables it", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toEqual({ driver: ProviderDriverKind.make("codex"), enabled: true });
  });

  it("ignores a project override that disables an instance, leaving the machine's config in charge", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toBe(settings.providerInstances[instanceId]);
  });
});

describe("layerSettingsWatcher", () => {
  const provider = (label: string) => ({
    [SecretProviderId.make("personal")]: {
      kind: SecretProviderKind.make("one_password"),
      label,
      config: { account: "my" },
    },
  });

  const watch = (initial: ServerSettings | undefined) =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<ServerSettings>();
      const reconciled = yield* Queue.unbounded<void>();
      // Each reload, as the providers it names as having lost vaults.
      const reloads: Array<ReadonlyArray<string>> = [];
      const mutator = Layer.succeed(ProviderInstanceRegistryMutator, {
        reconcile: () => Queue.offer(reconciled, undefined),
        reloadSecrets: (_instanceId, narrowed) =>
          Effect.sync(() => void reloads.push([...(narrowed ?? [])])),
        rebuild: () => Effect.void,
        applySecret: () => Effect.succeed([]),
      });
      yield* Layer.build(
        layerSettingsWatcher(Stream.fromQueue(changes), initial).pipe(Layer.provide(mutator)),
      );
      return {
        reloads: () => reloads.length,
        narrowed: () => reloads.at(-1),
        // Changes run one at a time, so the repeat's reconcile means the first one's reload decision is done.
        change: (settings: ServerSettings) =>
          Queue.offerAll(changes, [settings, settings]).pipe(
            Effect.andThen(Queue.take(reconciled)),
            Effect.andThen(Queue.take(reconciled)),
          ),
      };
    });

  effectIt.effect(
    "retries unreadable secrets when a secret provider changes, not when it is renamed",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const { reloads, narrowed, change } = yield* watch(yield* settings.getSettings);

        yield* change(yield* settings.updateSettings({ secretProviders: provider("Personal") }));
        expect(reloads()).toBe(1);
        expect(narrowed()).toEqual([]);

        // A label is not read by any vault, so renaming a provider retries nothing.
        yield* change(yield* settings.updateSettings({ secretProviders: provider("Renamed") }));
        expect(reloads()).toBe(1);

        // The vaults the environment lets it open change what it returns; a project's do not,
        // and neither does a vault's name.
        const personal = SecretProviderId.make("personal");
        const choose = (name: string, projects = {}) =>
          settings.updateSettings({
            secretProviderVaults: { [personal]: { vaults: [{ id: "v1", name }], projects } },
          });
        yield* change(yield* choose("Secode"));
        expect(reloads()).toBe(2);
        // From every vault to one: what it read before may come from a vault it lost.
        expect(narrowed()).toEqual(["personal"]);
        yield* change(yield* choose("Renamed", { [ProjectId.make("project-1")]: [] }));
        expect(reloads()).toBe(2);
        yield* change(
          yield* settings.updateSettings({ secretProviderVaults: { [personal]: null } }),
        );
        expect(reloads()).toBe(3);
        expect(narrowed()).toEqual([]);
        yield* change(
          yield* settings.updateSettings({
            secretProviderVaults: {
              [personal]: {
                vaults: [
                  { id: "v1", name: "Secode" },
                  { id: "v2", name: "AWS" },
                ],
              },
            },
          }),
        );
        expect(narrowed()).toEqual(["personal"]);
        yield* change(yield* choose("Secode"));
        expect(narrowed()).toEqual(["personal"]);
        yield* change(
          yield* settings.updateSettings({
            secretProviderVaults: {
              [personal]: {
                vaults: [
                  { id: "v1", name: "Secode" },
                  { id: "v3", name: "Infra" },
                ],
              },
            },
          }),
        );
        // A vault added and none lost is no narrowing.
        expect(narrowed()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(ServerSettingsService.layerTest())),
  );
});
