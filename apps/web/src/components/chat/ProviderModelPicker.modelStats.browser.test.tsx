import type { ModelStatRow, ModelStatsSnapshot } from "@t3tools/contracts/modelStats";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS, type ModelFavorite } from "@t3tools/contracts/settings";
import { createModelCapabilities } from "@t3tools/shared/model";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ComposerEffortColumn } from "./ComposerModelEffort";
import type { EffortSliderStop } from "./EffortSlider";
import { ProviderModelPicker } from "./ProviderModelPicker";

const state = vi.hoisted(() => ({
  favorites: [] as ModelFavorite[],
  snapshot: null as ModelStatsSnapshot | null,
  enabledCalls: [] as boolean[],
}));

vi.mock("~/hooks/useModelShortcuts", () => ({
  useEnvironmentModelShortcuts: () => ({
    settings: null,
    favorites: state.favorites,
    effortSliderSupported: true,
    providerEffortSlidersSupported: false,
    effortSlider: [],
    effortSliderSource: "environment",
    favoritesSource: "environment",
  }),
  useToggleModelFavorite: () => vi.fn(),
}));

// Answers whatever is asked, so only the picker's own gate can keep scores off screen.
vi.mock("~/hooks/useModelStats", () => ({
  useModelStatsAvailable: () => true,
  useModelStats: (options: { enabled: boolean }) => {
    state.enabledCalls.push(options.enabled);
    return { snapshot: state.snapshot, status: "ready" };
  },
}));

const row = (
  agent: string,
  model: string,
  effort: string,
  score: number,
  isDefault?: boolean,
): ModelStatRow => ({ agent, model, effort, score, ...(isDefault ? { isDefault } : {}) });

const CODING_AGENT_ROWS = [
  row("Codex", "GPT-6.2 Sol", "low", 37.2),
  row("Codex", "GPT-6.2 Sol", "medium", 45.4),
  row("Codex", "GPT-6.2 Sol", "high", 47.5),
  row("Codex", "GPT-6.2 Sol", "xhigh", 49.8, true),
  row("Codex", "GPT-6.2 Sol", "max", 48.6),
  row("Codex", "GPT-6.2 Astra", "low", 35.6),
  row("Codex", "GPT-6.2 Astra", "medium", 49.1),
  row("Codex", "GPT-6.2 Astra", "high", 52.3),
  row("Codex", "GPT-6.2 Astra", "xhigh", 53.1),
  row("Codex", "GPT-6.2 Astra", "max", 53.5, true),
  row("Claude Code", "Claude Fable 5.2", "low", 48.0),
  row("Claude Code", "Claude Fable 5.2", "medium", 53.0),
  row("Claude Code", "Claude Fable 5.2", "high", 58.2),
  row("Claude Code", "Claude Fable 5.2", "xhigh", 58.5, true),
  row("Claude Code", "Claude Fable 5.2", "max", 55.7),
  row("Claude Code", "Claude Opus 5.5", "max", 58.2, true),
  row("Claude Code", "Claude Haiku 5.5", "max", 29.6, true),
  row("Opencode", "GLM-5.3", "max", 40.1, true),
];

function setup(showStats: boolean) {
  state.favorites = [
    {
      provider: codexId,
      model: "gpt-6.2-sol",
      options: [{ id: "reasoningEffort", value: "high" }],
    },
    { provider: claudeId, model: "claude-opus-5-5" },
    { provider: openCodeId, model: "zai/glm-5.3" },
  ];
  state.snapshot = {
    codingAgent: { status: "ok", rows: CODING_AGENT_ROWS },
    intelligence: { status: "ok", rows: [] },
  };
  state.enabledCalls = [];
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, modelStatsInPicker: showStats });
}

const LEVEL_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};
const model = (slug: string, name: string, defaultEffort?: string): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  capabilities: defaultEffort
    ? createModelCapabilities({
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning effort",
            type: "select",
            options: Object.entries(LEVEL_LABELS).map(([id, label]) => ({
              id,
              label,
              ...(id === defaultEffort ? { isDefault: true } : {}),
            })),
          },
        ],
      })
    : null,
});

const codexId = ProviderInstanceId.make("codex");
const claudeId = ProviderInstanceId.make("claudeAgent");
const openCodeId = ProviderInstanceId.make("opencode");
const codexModels = [
  model("gpt-6.2-sol", "GPT-6.2 Sol", "xhigh"),
  model("gpt-6.2-astra", "GPT-6.2 Astra", "max"),
];
const provider = (
  instanceId: ProviderInstanceId,
  driver: string,
  models: ReadonlyArray<ServerProviderModel>,
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models,
  slashCommands: [],
  skills: [],
});
const entries = deriveProviderInstanceEntries([
  provider(codexId, "codex", codexModels),
  provider(claudeId, "claudeAgent", [
    model("claude-fable-5-2", "Claude Fable 5.2", "xhigh"),
    model("claude-opus-5-5", "Claude Opus 5.5", "high"),
  ]),
  provider(openCodeId, "opencode", [model("zai/glm-5.3", "GLM-5.3")]),
]);
const options = new Map(
  entries.map((entry) => [
    entry.instanceId,
    entry.models.map(({ slug, name }) => ({ slug, name })),
  ]),
);

const stop = (
  instanceId: ProviderInstanceId,
  slug: string,
  effort: string | null,
): EffortSliderStop => ({
  key: `${slug}-${effort}`,
  modelLabel: slug,
  effortLabel: effort === null ? null : LEVEL_LABELS[effort]!,
  unusableReason: null,
  step: { selection: { instanceId, model: slug }, effort },
});
const stops = [
  stop(codexId, "gpt-6.2-sol", "low"),
  stop(codexId, "gpt-6.2-sol", "high"),
  stop(codexId, "gpt-6.2-astra", "max"),
  stop(openCodeId, "zai/glm-5.3", null),
];

function Picker() {
  return (
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codexId}
      model="gpt-6.2-sol"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      effortSliderForTab={() => ({
        actions: null,
        slider: { stops, activeIndex: 0, valueText: "Sol, low effort", onSelect: () => {} },
      })}
      onInstanceModelChange={() => {}}
      effortColumn={
        <ComposerEffortColumn
          traits={{
            provider: ProviderDriverKind.make("codex"),
            instanceId: codexId,
            models: codexModels,
            model: "gpt-6.2-sol",
            modelOptions: [],
            onModelOptionsChange: () => {},
          }}
        />
      }
    />
  );
}

const scoreIn = (element: Element) =>
  element.querySelector("[data-model-stat]")?.firstChild?.textContent ?? null;
const option = (name: string) => page.getByRole("option", { name, exact: false });

it("shows each model's range, one score per level, and one per favorite and slider stop", async () => {
  setup(true);
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();

  // Favorites fix the effort: Sol's saved High, Opus's default (unmeasured, so its range), GLM's range.
  await expect.element(option("GPT-6.2 Sol")).toBeVisible();
  expect(scoreIn(option("GPT-6.2 Sol").element())).toBe("48");
  expect(scoreIn(option("Claude Opus 5.5").element())).toBe("58");
  expect(scoreIn(option("GLM-5.3").element())).toBe("40");

  const levels = page.getByRole("radiogroup", { name: "Reasoning effort" });
  await expect.element(levels).toBeVisible();
  expect(
    [...levels.element().querySelectorAll("[data-effort-level]")].map((level) => [
      level.getAttribute("data-effort-level"),
      scoreIn(level),
    ]),
  ).toEqual([
    ["Low", "37"],
    ["Medium", "45"],
    ["High", "48"],
    ["Extra High", "50"],
    ["Max", "49"],
  ]);

  const slider = page.getByRole("slider", { name: "Effort slider" });
  expect([...slider.element().querySelectorAll("[data-effort-slider-stop]")].map(scoreIn)).toEqual([
    "37",
    "48",
    "54",
    "40",
  ]);

  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await expect.element(option("GPT-6.2 Astra")).toBeVisible();
  expect(option("GPT-6.2 Astra").element().querySelector("[data-model-stat]")?.textContent).toBe(
    "36–54, Coding Agent Index",
  );
});

it("renders the picker as before, and asks for no scores, while the setting is off", async () => {
  setup(false);
  await using screen = await render(<Picker />);
  expect(state.enabledCalls).toEqual([]);
  await screen.getByRole("button", { name: "Choose model" }).click();

  await expect.element(option("GPT-6.2 Sol")).toBeVisible();
  await expect.element(page.getByRole("radiogroup", { name: "Reasoning effort" })).toBeVisible();
  await expect.element(page.getByRole("slider", { name: "Effort slider" })).toBeVisible();
  expect(document.querySelector("[data-model-stat]")).toBeNull();
  expect(state.enabledCalls.length).toBeGreaterThan(0);
  expect(state.enabledCalls.every((enabled) => !enabled)).toBe(true);
});
