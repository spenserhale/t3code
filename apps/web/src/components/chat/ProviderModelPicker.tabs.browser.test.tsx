import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ComposerEffortColumn } from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { useComposerEffortSlider } from "./useComposerEffortSlider";

const state = vi.hoisted(() => ({
  settings: null as ServerSettings | null,
  save: vi.fn(),
}));

vi.mock("~/hooks/useModelShortcuts", () => ({
  useEnvironmentModelShortcuts: () => ({
    settings: state.settings,
    favorites: [],
    effortSliderSupported: true,
    providerEffortSlidersSupported: true,
    modelPickerTabsSupported: true,
    effortSlider: state.settings?.effortSlider ?? [],
    effortSliderSource: "environment",
    favoritesSource: "environment",
  }),
  useToggleModelFavorite: () => vi.fn(),
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentModelPreferences: () => state.save,
}));

const codexId = ProviderInstanceId.make("codex");
const openCodeId = ProviderInstanceId.make("opencode");
const openCode = ProviderDriverKind.make("opencode");
const model = (slug: string, name: string, subProvider?: string): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  ...(subProvider ? { subProvider } : {}),
  capabilities: {
    optionDescriptors: [
      {
        id: "effort",
        label: "Effort",
        type: "select",
        options: [
          { id: "low", label: "Low", isDefault: true },
          { id: "high", label: "High" },
        ],
      },
    ],
  },
});
const provider = (
  instanceId: ProviderInstanceId,
  displayName: string,
  models: ReadonlyArray<ServerProviderModel>,
) => ({
  instanceId,
  driver: ProviderDriverKind.make(instanceId),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready" as const,
  auth: { status: "authenticated" as const },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models,
  slashCommands: [],
  skills: [],
});
const codexModels = [model("sol", "Sol")];
const openCodeModels = [
  model("ollama-cloud/kimi", "Kimi", "Ollama Cloud"),
  model("ollama-cloud/qwen", "Qwen", "Ollama Cloud"),
  model("opencode-go/subq", "SubQ", "OpenCode Go"),
  model("opencode-go/glm", "GLM", "OpenCode Go"),
  model("openai/sol", "Sol via OpenAI", "OpenAI"),
];
const entries = deriveProviderInstanceEntries([
  provider(codexId, "Codex", codexModels),
  provider(openCodeId, "OpenCode", openCodeModels),
]);
const modelOptions = new Map([
  [codexId, codexModels],
  [openCodeId, openCodeModels],
]);
const step = (slug: string, effort: string): ModelSelection => ({
  instanceId: openCodeId,
  model: slug,
  options: [{ id: "effort", value: effort }],
});

function Picker(props: { onSelection: (selection: ModelSelection) => void }) {
  const [current, setCurrent] = useState<ModelSelection>({ instanceId: codexId, model: "sol" });
  const select = (next: ModelSelection) => {
    props.onSelection(next);
    setCurrent(next);
  };
  const effortSliderForTab = useComposerEffortSlider({
    environmentId: EnvironmentId.make("local"),
    projectId: null,
    instanceEntries: entries,
    modelOptionsByInstance: modelOptions,
    lockedProvider: null,
    lockedContinuationGroupKey: null,
    suspended: false,
    selectedModelSelection: current,
    reportedModelSelection: null,
    getModelDisabledReason: () => null,
    onProviderModelSelect: (instanceId, slug, options) =>
      select({
        instanceId,
        model: slug,
        ...(options?.modelOptions ? { options: options.modelOptions } : {}),
      }),
  });
  return (
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={current.instanceId}
      model={current.model}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={modelOptions}
      triggerAriaLabel="Choose model"
      // A new thread offers several models at once, which must not stop a tab's default.
      onToggleModel={() => {}}
      effortSliderForTab={effortSliderForTab}
      effortColumn={<ComposerEffortColumn traits={null} />}
      onInstanceModelChange={(instanceId, slug) => select({ instanceId, model: slug })}
      onApplyProviderDefault={select}
    />
  );
}

async function openPicker(modelPickerTabs: ServerSettings["modelPickerTabs"]) {
  await page.viewport(1100, 800);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, modelPickerSplitSubProviders: true });
  state.settings = {
    ...DEFAULT_SERVER_SETTINGS,
    effortSlider: [step("ollama-cloud/kimi", "low"), step("opencode-go/glm", "high")],
    providerEffortSliders: {
      [openCode]: [step("ollama-cloud/qwen", "low"), step("ollama-cloud/qwen", "high")],
    },
    ...(modelPickerTabs ? { modelPickerTabs } : {}),
  };
  state.save.mockReset();
  const onSelection = vi.fn();
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;bottom:16px;left:16px";
  const screen = await render(<Picker onSelection={onSelection} />, { container });
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  return {
    onSelection,
    rerender: () => screen.rerender(<Picker onSelection={onSelection} />),
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
}

const railNames = () =>
  [...document.querySelectorAll("[data-model-picker-sidebar] button")].map((button) =>
    button.getAttribute("aria-label"),
  );
const slider = () => page.getByRole("slider", { name: "Effort slider" });

it("shows the rail in the saved order without its hidden tabs", async () => {
  await using _picker = await openPicker({
    order: ["opencode/opencode-go", "codex"],
    hidden: ["opencode", "opencode/openai"],
  });
  expect(railNames()).toEqual(["Favorites", "OpenCode Go", "Codex", "Ollama Cloud · OpenCode"]);
});

it("selects each subscription's model and effort on its tab, with that subscription's slider", async () => {
  await using picker = await openPicker({
    defaults: {
      "opencode/opencode-go": {
        model: "opencode-go/subq",
        options: [{ id: "effort", value: "high" }],
      },
      "opencode/ollama-cloud": { model: "ollama-cloud/kimi" },
    },
    sliders: {
      "opencode/opencode-go": [step("opencode-go/subq", "high"), step("opencode-go/glm", "low")],
    },
  });
  await page.getByRole("button", { name: "OpenCode Go", exact: true }).click();
  expect(picker.onSelection.mock.calls).toEqual([[step("opencode-go/subq", "high")]]);
  await expect.element(slider()).toHaveAttribute("aria-valuetext", "SubQ, high effort");
  await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(slider()).toHaveAttribute("aria-valuetext", "GLM, low effort");

  // Its own tab leaves the model alone; the other subscription brings its own.
  picker.onSelection.mockClear();
  await page.getByRole("button", { name: "OpenCode Go", exact: true }).click();
  expect(picker.onSelection).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Ollama Cloud · OpenCode" }).click();
  expect(picker.onSelection.mock.calls).toEqual([
    [{ instanceId: openCodeId, model: "ollama-cloud/kimi" }],
  ]);
  // Ollama Cloud has no slider of its own, so OpenCode's applies.
  await expect.element(slider().getByText("Qwen").first()).toBeVisible();
});

it("saves and clears what a tab opens with from the effort column", async () => {
  await using picker = await openPicker(undefined);
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  await expect.element(page.getByText("Open tab with this")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "OpenCode Go", exact: true }).click();
  // The model in use is Codex's, so this tab has nothing to save yet.
  await expect.element(page.getByText("Open tab with this")).not.toBeInTheDocument();

  await page.getByRole("option", { name: /GLM/ }).click();
  await page.getByRole("button", { name: "Open tab with this" }).click();
  const selection =
    state.save.mock.calls[0]?.[0].setModelPickerTabs.defaults["opencode/opencode-go"];
  expect(selection).toEqual({
    model: "opencode-go/glm",
    options: [{ id: "effort", value: "low" }],
  });

  state.settings = {
    ...state.settings!,
    modelPickerTabs: { defaults: { "opencode/opencode-go": selection } },
  };
  await picker.rerender();
  const pressed = page.getByRole("button", { name: "Tab opens with this" });
  await expect.element(pressed).toHaveAttribute("aria-pressed", "true");
  await pressed.click();
  expect(state.save.mock.lastCall?.[0]).toEqual({
    setModelPickerTabs: { defaults: { "opencode/opencode-go": null } },
  });
});
