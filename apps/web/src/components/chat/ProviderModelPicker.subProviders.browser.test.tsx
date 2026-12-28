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
const claudeId = ProviderInstanceId.make("claudeAgent");

const model = (slug: string, name: string, subProvider?: string): ServerProviderModel => ({
  slug,
  name,
  ...(subProvider ? { subProvider } : {}),
  isCustom: false,
  capabilities: {},
});

const openCodeModels: ReadonlyArray<ServerProviderModel> = [
  model("ollama-cloud/deepseek-v4.1-flash", "DeepSeek V4.1 Flash 1214 Long Name", "Ollama Cloud"),
  model("unlid/deepseek-v4.1-flash-abliterated", "DeepSeek V4.1 Flash 1214 Abliterated", "Unlid"),
  model("openrouter/deepseek/deepseek-v4.1", "DeepSeek V4.1 Flash 1214 OpenRouter", "OpenRouter"),
  model("opencode/deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash 1214 Free"),
  model("opencode-go/glm-5", "GLM-5", "OpenCode Go"),
  model(
    "ollama-cloud/even-longer",
    "Abliterated Model Large Flash (DeepSeek V4.1 Flash 1214 base)",
    "Ollama Cloud",
  ),
];

const claudeModels: ReadonlyArray<ServerProviderModel> = [
  model("claude-opus-4-6", "Claude Opus 4.6"),
  model("claude-sonnet-4-6", "Claude Sonnet 4.6"),
];

const entries = deriveProviderInstanceEntries([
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
]);

const optionsByInstance = new Map([
  [openCodeId, openCodeModels],
  [claudeId, claudeModels],
]);

async function openPicker(
  display: Partial<ModelPickerProviderDisplay>,
  activeInstanceId: ProviderInstanceId = openCodeId,
  activeModel = "unlid/deepseek-v4.1-flash-abliterated",
) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    modelPickerProviderDisplay: {
      ...DEFAULT_CLIENT_SETTINGS.modelPickerProviderDisplay,
      ...display,
    },
  });
  const screen = await render(
    <ProviderModelPicker
      environmentId={null}
      isComposerOwned
      activeInstanceId={activeInstanceId}
      model={activeModel}
      lockedProvider={null}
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

it("widens the model picker and preserves sub-provider labels in wider mode", async () => {
  await page.viewport(960, 720);
  let defaultWidth = 0;
  {
    await using _defaultScreen = await openPicker({});
    const content = document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(content).not.toBeNull();
    defaultWidth = content!.offsetWidth;
  }

  await using _widerScreen = await openPicker({ wide: true });
  const content = document.querySelector<HTMLElement>("[data-model-picker-content]");
  expect(content).not.toBeNull();
  const widerWidth = content!.offsetWidth;
  expect(widerWidth).toBeGreaterThan(defaultWidth + 120);

  const subProviders = Array.from(
    document.querySelectorAll<HTMLElement>('[data-model-row-subprovider="wider"]'),
  );
  expect(subProviders.map((node) => node.textContent)).toEqual(
    expect.arrayContaining(["Ollama Cloud", "Unlid", "OpenRouter", "OpenCode", "OpenCode Go"]),
  );
  for (const node of subProviders) {
    expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth + 1);
  }
});

it("wraps crowded multi-provider rows onto two lines while keeping short rows and single-provider harnesses on one line", async () => {
  await page.viewport(960, 720);
  await using _screen = await openPicker({ secondLine: true });

  const longRow = page.getByRole("option", { name: /DeepSeek V4\.1 Flash 1214 Abliterated/ });
  const shortRow = page.getByRole("option", { name: /GLM-5/ });
  await expect.element(longRow).toBeVisible();
  await expect.element(shortRow).toBeVisible();

  const longNameRect = longRow
    .element()
    .querySelector("[data-model-row-name]")!
    .getBoundingClientRect();
  const longProviderEl = longRow
    .element()
    .querySelector<HTMLElement>('[data-model-row-subprovider="two-line"]')!;
  const longProviderRect = longProviderEl.getBoundingClientRect();
  expect(longProviderEl.textContent).toBe("Unlid");
  expect(longProviderRect.top).toBeGreaterThan(longNameRect.top + 8);
  expect(longProviderEl.scrollWidth).toBeLessThanOrEqual(longProviderEl.clientWidth + 1);

  const shortNameRect = shortRow
    .element()
    .querySelector("[data-model-row-name]")!
    .getBoundingClientRect();
  const shortProviderEl = shortRow
    .element()
    .querySelector<HTMLElement>('[data-model-row-subprovider="two-line"]')!;
  const shortProviderRect = shortProviderEl.getBoundingClientRect();
  expect(shortProviderEl.textContent).toBe("OpenCode Go");
  expect(Math.abs(shortProviderRect.top - shortNameRect.top)).toBeLessThan(6);

  // Switch to Claude (single-provider harness): no sub-provider label or extra height.
  await page.getByRole("button", { name: "Claude" }).click();
  const claudeRow = page.getByRole("option", { name: /Claude Opus 4\.6/ });
  await expect.element(claudeRow).toBeVisible();
  expect(claudeRow.element().querySelector("[data-model-row-subprovider]")).toBeNull();
});

it("combines the wider picker, the second line, and the short tag", async () => {
  await page.viewport(960, 720);
  const layoutOf = async (row: RegExp) => {
    const option = page.getByRole("option", { name: row });
    await expect.element(option).toBeVisible();
    const name = option.element().querySelector<HTMLElement>("[data-model-row-name]")!;
    const text = name.parentElement!.parentElement!;
    const provider = option.element().querySelector<HTMLElement>("[data-model-row-subprovider]")!;
    return {
      cutOff: [name, provider, text].some((node) => node.scrollWidth > node.clientWidth + 1),
      lines: Math.round(text.offsetHeight / 19),
      label: provider.textContent,
    };
  };
  {
    await using _screen = await openPicker({ wide: true, secondLine: true });
    // The width alone is enough here; only a name longer than the row wraps.
    expect(await layoutOf(/1214 Abliterated/)).toEqual({
      cutOff: false,
      lines: 1,
      label: "Unlid",
    });
    expect(await layoutOf(/1214 base/)).toEqual({
      cutOff: false,
      lines: 2,
      label: "Ollama Cloud",
    });
  }
  await using _screen = await openPicker({ wide: true, secondLine: true, shortTag: true });
  expect(await layoutOf(/1214 base/)).toEqual({
    cutOff: false,
    lines: 2,
    label: "Ollama",
  });
});

it("pins non-truncating short provider tags in compact-provider mode without widening the picker", async () => {
  await page.viewport(960, 720);
  await using _screen = await openPicker({ shortTag: true });
  const content = document.querySelector<HTMLElement>("[data-model-picker-content]")!;
  expect(content.offsetWidth).toBeLessThanOrEqual(370);

  const tags = Array.from(
    document.querySelectorAll<HTMLElement>('[data-model-row-subprovider="compact"]'),
  );
  expect(tags.map((node) => node.textContent)).toEqual(
    expect.arrayContaining(["Ollama", "Unlid", "OpenRouter", "OpenCode", "OpenCode Go"]),
  );
  for (const tag of tags) {
    expect(tag.scrollWidth).toBeLessThanOrEqual(tag.clientWidth + 1);
  }
});

it("shows the full model name and upstream provider in the composer trigger when a display mode is enabled", async () => {
  await page.viewport(960, 720);
  await using _screen = await openPicker({ wide: true });
  const triggerLabel = document.querySelector<HTMLElement>(
    '[data-chat-provider-model-picker-label="true"]',
  )!;
  const triggerSubProvider = document.querySelector<HTMLElement>(
    "[data-chat-provider-model-picker-subprovider]",
  )!;
  expect(triggerLabel.textContent).toBe("DeepSeek V4.1 Flash 1214 Abliterated");
  expect(triggerLabel.scrollWidth).toBeLessThanOrEqual(triggerLabel.clientWidth + 1);
  expect(triggerSubProvider.textContent).toBe("Unlid");
});
