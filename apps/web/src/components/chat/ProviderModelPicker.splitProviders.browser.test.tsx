import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ModelPickerProviderDisplay,
} from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

const openCodeId = ProviderInstanceId.make("opencode");
const piId = ProviderInstanceId.make("pi");
const claudeId = ProviderInstanceId.make("claudeAgent");

const model = (slug: string, name: string, subProvider?: string): ServerProviderModel => ({
  slug,
  name,
  ...(subProvider ? { subProvider } : {}),
  isCustom: false,
  capabilities: {},
});

const openCodeModels: ReadonlyArray<ServerProviderModel> = [
  model("ollama-cloud/deepseek-v4.1-flash", "DeepSeek V4.1 Flash Ollama", "Ollama Cloud"),
  model("unlid/deepseek-v4.1-flash-abliterated", "DeepSeek V4.1 Flash Abliterated", "Unlid"),
  model("unlid/deepseek-v4.1-flash-uncensored", "DeepSeek V4.1 Flash Uncensored", "Unlid"),
  model("openrouter/deepseek/deepseek-v4.1", "DeepSeek V4.1 OpenRouter", "OpenRouter"),
  model("opencode/deepseek-v4.1-flash-free", "DeepSeek V4.1 Free"),
  model("opencode-go/glm-5", "GLM-5", "OpenCode Go"),
];

const piModels: ReadonlyArray<ServerProviderModel> = [
  model("default", "Default"),
  model("anthropic/claude-sonnet-4-6", "Claude Sonnet 4.6", "anthropic"),
  model("deepseek/deepseek-reasoner", "DeepSeek Reasoner", "deepseek"),
];

const claudeModels: ReadonlyArray<ServerProviderModel> = [
  model("claude-opus-4-6", "Claude Opus 4.6"),
];

const entries = deriveProviderInstanceEntries([
  {
    instanceId: claudeId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: claudeModels,
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: openCodeId,
    driver: ProviderDriverKind.make("opencode"),
    displayName: "OpenCode",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: openCodeModels,
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: piId,
    driver: ProviderDriverKind.make("pi"),
    displayName: "Pi",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: piModels,
    slashCommands: [],
    skills: [],
  },
]);

const optionsByInstance = new Map([
  [claudeId, claudeModels],
  [openCodeId, openCodeModels],
  [piId, piModels],
]);

async function openPicker(options: {
  splitSubProviders: boolean;
  subProviderDisplay?: Partial<ModelPickerProviderDisplay>;
  lockedProvider?: ProviderDriverKind | null;
  activeInstanceId?: ProviderInstanceId;
  activeModel?: string;
}) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    modelPickerSplitSubProviders: options.splitSubProviders,
    modelPickerProviderDisplay: {
      ...DEFAULT_CLIENT_SETTINGS.modelPickerProviderDisplay,
      ...options.subProviderDisplay,
    },
  });
  const screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={options.activeInstanceId ?? openCodeId}
      model={options.activeModel ?? "unlid/deepseek-v4.1-flash-abliterated"}
      lockedProvider={options.lockedProvider ?? null}
      instanceEntries={entries}
      modelOptionsByInstance={optionsByInstance}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={vi.fn()}
    />,
  );
  await screen.getByRole("button", { name: /Choose model/ }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  return {
    screen,
    async [Symbol.asyncDispose]() {
      try {
        await screen[Symbol.asyncDispose]();
      } finally {
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      }
    },
  };
}

it("keeps OpenCode and Pi unsplit when the Labs flag is off", async () => {
  await using _screen = await openPicker({ splitSubProviders: false });
  expect(document.querySelectorAll("[data-model-picker-subprovider]").length).toBe(0);
  await expect.element(page.getByRole("button", { name: "OpenCode", exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Pi", exact: true })).toBeVisible();
});

it("splits OpenCode and Pi into per-provider rail tabs with brand icons and filters models per tab", async () => {
  await page.viewport(960, 720);
  await using _screen = await openPicker({
    splitSubProviders: true,
    subProviderDisplay: { shortTag: true },
  });

  // The trigger shows the logo of the active model's provider.
  expect(
    document.querySelector(
      '[data-chat-provider-model-picker-icon] [data-sub-provider-icon="unlid"]',
    ),
  ).not.toBeNull();
  const unlidTab = page.getByRole("button", { name: "Unlid · OpenCode" });
  // The tab with every OpenCode model stays, and is where the picker opens.
  await expect
    .element(page.getByRole("button", { name: "All OpenCode models" }))
    .toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(6));
  await unlidTab.click();
  await expect.element(unlidTab).toHaveAttribute("aria-pressed", "true");
  expect(
    document.querySelector(
      '[data-model-picker-subprovider="unlid"] [data-sub-provider-icon="unlid"]',
    ),
  ).not.toBeNull();
  expect(
    document.querySelector(
      '[data-model-picker-subprovider="ollama-cloud"] [data-sub-provider-icon="ollama"]',
    ),
  ).not.toBeNull();
  expect(
    document.querySelector(
      '[data-model-picker-subprovider="openrouter"] [data-sub-provider-icon="openrouter"]',
    ),
  ).not.toBeNull();
  expect(
    document.querySelector(
      '[data-model-picker-subprovider="opencode-go"] [data-sub-provider-icon="opencode-go"]',
    ),
  ).not.toBeNull();
  expect(
    document.querySelector(
      '[data-model-picker-subprovider="deepseek"] [data-sub-provider-icon="deepseek"]',
    ),
  ).not.toBeNull();

  // Only Unlid models appear in the Unlid tab, without repeating the Unlid label on every row.
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((el) => el.textContent ?? ""),
    ).toHaveLength(2),
  );
  expect(document.querySelectorAll("[data-model-row-subprovider]").length).toBe(0);

  // Switch to Ollama Cloud · OpenCode tab.
  await page.getByRole("button", { name: "Ollama Cloud · OpenCode" }).click();
  await vi.waitFor(() => {
    const names = page
      .getByRole("option")
      .elements()
      .map((el) => el.textContent ?? "");
    expect(names).toHaveLength(1);
    expect(names[0]).toContain("DeepSeek V4.1 Flash Ollama");
  });

  // A search from a provider's tab keeps to that provider, and offers the way out when it finds nothing.
  await page.getByPlaceholder("Search models...").fill("DeepSeek");
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));
  await page.getByPlaceholder("Search models...").fill("Uncensored");
  await page.getByRole("button", { name: "Search all models" }).click();
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));

  // From the full tab it covers every provider: rows display per-provider icons alongside compact tags.
  await page.getByPlaceholder("Search models...").fill("DeepSeek");
  await vi.waitFor(() =>
    expect(
      document.querySelectorAll('[role="option"] [data-sub-provider-icon]').length,
    ).toBeGreaterThanOrEqual(4),
  );
  expect(
    document.querySelector('[role="option"] [data-sub-provider-icon="ollama"]'),
  ).not.toBeNull();
  expect(document.querySelector('[role="option"] [data-sub-provider-icon="unlid"]')).not.toBeNull();
  expect(
    document.querySelector('[role="option"] [data-sub-provider-icon="openrouter"]'),
  ).not.toBeNull();
  expect(
    document.querySelector('[role="option"] [data-sub-provider-icon="opencode"]'),
  ).not.toBeNull();
});

it("keeps all split tabs of the locked provider enabled while disabling other harnesses", async () => {
  await page.viewport(960, 720);
  await using _screen = await openPicker({
    splitSubProviders: true,
    lockedProvider: ProviderDriverKind.make("opencode"),
  });

  await expect.element(page.getByRole("button", { name: "Unlid · OpenCode" })).not.toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "Ollama Cloud · OpenCode" }))
    .not.toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "OpenRouter · OpenCode" }))
    .not.toBeDisabled();
  await expect.element(page.getByRole("button", { name: /Claude/ })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: /Pi/ }).first()).toBeDisabled();
});
