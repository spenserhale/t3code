import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  isNullableProjectSettingsOverride,
  MAX_EFFORT_SLIDER_STEPS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";
import { resolveSecretProviderVaults } from "./secretProviderVaults.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("ServerSettings secret provider vaults", () => {
  const secode = { id: "3qbxzelfnjhgtoqd47ipymi46m", name: "Secode" };
  const aws = { id: "awsvaultid0000000000000000", name: "AWS Servers" };
  const projectId = "project-1" as ProjectId;
  const other = "project-2" as ProjectId;

  it("resolves the project's own choice, then the environment's, then every vault", () => {
    const { secretProviderVaults } = decodeServerSettings({
      secretProviderVaults: {
        personal: { vaults: [secode], projects: { [projectId]: [aws], [other]: null } },
        work: { projects: { [projectId]: [] } },
      },
    });
    expect(resolveSecretProviderVaults(secretProviderVaults, "personal", projectId)).toEqual([aws]);
    expect(resolveSecretProviderVaults(secretProviderVaults, "personal", other)).toBeUndefined();
    expect(resolveSecretProviderVaults(secretProviderVaults, "personal", null)).toEqual([secode]);
    expect(
      resolveSecretProviderVaults(secretProviderVaults, "personal", "project-3" as ProjectId),
    ).toEqual([secode]);
    expect(resolveSecretProviderVaults(secretProviderVaults, "work", projectId)).toEqual([]);
    expect(resolveSecretProviderVaults(secretProviderVaults, "work", null)).toBeUndefined();
    expect(resolveSecretProviderVaults(secretProviderVaults, "missing", projectId)).toBeUndefined();
    expect(resolveSecretProviderVaults(secretProviderVaults, "toString", null)).toBeUndefined();
  });

  it("caps writes and takes null to remove a provider's entry", () => {
    expect(
      decodeServerSettingsPatch({
        secretProviderVaults: { personal: { vaults: [secode] }, work: null },
      }).secretProviderVaults,
    ).toEqual({ personal: { vaults: [secode] }, work: null });
    const tooMany = Array.from({ length: 101 }, (_, index) => ({ id: `v${index}`, name: "V" }));
    expect(() =>
      decodeServerSettingsPatch({ secretProviderVaults: { personal: { vaults: tooMany } } }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        secretProviderVaults: { personal: { vaults: [{ id: " ", name: "Blank" }] } },
      }),
    ).toThrow();
  });

  it("needs the provider-managing scope, like the providers themselves", () => {
    expect(
      requiredScopesForServerSettingsPatch(
        decodeServerSettingsPatch({ secretProviderVaults: { personal: { vaults: [secode] } } }),
      ),
    ).toEqual(["providers:manage"]);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);
describe("favorites with efforts and the effort slider", () => {
  const provider = ProviderInstanceId.make("codex");
  const projectId = ProjectId.make("project-a");
  const effort = [{ id: "reasoningEffort", value: "high" }];
  const steps = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      instanceId: provider,
      model: `model-${index}`,
      options: effort,
    }));

  it("keeps a favorite's effort optional, so favorites from older builds still decode", () => {
    const decoded = decodeServerSettings({
      favorites: [
        { provider, model: "sol" },
        { provider, model: "luna", options: effort },
      ],
    });
    expect(decoded.favorites).toEqual([
      { provider, model: "sol" },
      { provider, model: "luna", options: effort },
    ]);
    expect(encodeServerSettings(decoded).favorites).toEqual(decoded.favorites);
    expect(decodeClientSettings({ favorites: [{ provider, model: "sol" }] }).favorites).toEqual([
      { provider, model: "sol" },
    ]);
  });

  it("defaults the slider to off and refuses to write a longer one than it has room for", () => {
    expect(decodeServerSettings({}).effortSlider).toEqual([]);
    expect(DEFAULT_SERVER_SETTINGS.effortSlider).toEqual([]);
    expect(decodeServerSettingsPatch({ effortSlider: steps(MAX_EFFORT_SLIDER_STEPS) })).toEqual({
      effortSlider: steps(MAX_EFFORT_SLIDER_STEPS),
    });
    expect(() =>
      decodeServerSettingsPatch({ effortSlider: steps(MAX_EFFORT_SLIDER_STEPS + 1) }),
    ).toThrow();
    expect(decodeServerSettingsPatch({ effortSlider: [] })).toEqual({ effortSlider: [] });
  });

  it("reads a longer list from a hand-edited file instead of invalidating every setting", () => {
    const long = steps(MAX_EFFORT_SLIDER_STEPS + 1);
    const settings = decodeServerSettings({
      defaultAutoPull: true,
      effortSlider: long,
      projectSettingsOverrides: { [projectId]: { effortSlider: long } },
    });
    expect(settings.defaultAutoPull).toBe(true);
    expect(settings.effortSlider).toHaveLength(long.length);
    expect(settings.projectSettingsOverrides[projectId]?.effortSlider).toHaveLength(long.length);
  });

  it("keeps provider sliders optional and caps each slider edit", () => {
    const driver = ProviderDriverKind.make("codex");
    expect(decodeServerSettings({}).providerEffortSliders).toBeUndefined();
    const edit = { driver, projectId, steps: steps(MAX_EFFORT_SLIDER_STEPS) };
    expect(
      decodeServerSettingsPatch({ setProviderEffortSliders: [edit] }).setProviderEffortSliders,
    ).toEqual([edit]);
    expect(() =>
      decodeServerSettingsPatch({
        setProviderEffortSliders: [{ ...edit, steps: steps(MAX_EFFORT_SLIDER_STEPS + 1) }],
      }),
    ).toThrow();
  });

  it("carries a favorite's effort in a toggle but leaves hidden models as they were", () => {
    expect(
      decodeServerSettingsPatch({
        setModelFavorites: [{ provider, model: "sol", favorite: true, options: effort }],
      }).setModelFavorites,
    ).toEqual([{ provider, model: "sol", favorite: true, options: effort }]);
    expect(
      decodeServerSettingsPatch({
        setModelsHidden: [{ provider, model: "sol", hidden: true, options: effort }],
      }).setModelsHidden,
    ).toEqual([{ provider, model: "sol", hidden: true }]);
  });

  it("lets a project override either list, and clearing the override is removing it", () => {
    const decoded = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: {
          favorites: [{ provider, model: "sol", options: effort }],
          effortSlider: steps(2),
        },
      },
    });
    expect(decoded.projectSettingsOverrides[projectId]).toEqual({
      favorites: [{ provider, model: "sol", options: effort }],
      effortSlider: steps(2),
    });
    expect(isNullableProjectSettingsOverride("favorites")).toBe(false);
    expect(isNullableProjectSettingsOverride("effortSlider")).toBe(false);
  });

  it("writes a project's entry back whole even when its slider is longer than a write may be", () => {
    // Entries are replaced whole, so an unrelated edit carries every other list along unchanged.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, effortSlider: steps(MAX_EFFORT_SLIDER_STEPS + 1) },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toMatchObject({
      defaultAutoPull: false,
    });
  });
});

describe("model family defaults", () => {
  it("round-trips followLatest only on project and environment defaults", () => {
    const pin = {
      instanceId: "codex_work",
      model: "gpt-6.1-sol",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const followed = { ...pin, followLatest: true };
    const scopes = {
      defaultModelSelection: followed,
      projectSettingsOverrides: { project: { defaultModelSelection: followed } },
    };
    const input = { ...scopes, fallbackModelSelection: followed };
    const expected = { ...scopes, fallbackModelSelection: pin };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(expected);
    expect(encodeServerSettingsPatch(decodeServerSettingsPatch(input))).toEqual(expected);
  });

  it("continues to read legacy pinned defaults", () => {
    const model = "claude-opus-5";
    expect(
      decodeServerSettings({
        defaultModelSelection: { provider: "claudeAgent", model, options: undefined },
      }).defaultModelSelection,
    ).toEqual({ instanceId: "claudeAgent", model });
  });
});
