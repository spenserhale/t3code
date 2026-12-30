import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import { modelPickerSubProviderTabKey } from "./modelPickerKeys";
import {
  arrangeModelPickerTabs,
  modelPickerTabIdOfKey,
  moveTabId,
  narrowToSubscription,
  openingSubscriptionTabKey,
  splitSummary,
  stockModelPickerTabs,
} from "./modelPickerTabs";

const model = (slug: string, subProvider?: string): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: {},
  ...(subProvider ? { subProvider } : {}),
});
const entry = (id: string, models: ReadonlyArray<ServerProviderModel>) =>
  deriveProviderInstanceEntries([
    {
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(id),
      displayName: id,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
    },
  ])[0]!;

const codex = entry("codex", [model("sol")]);
const muse = entry("muse", [model("ember")]);
const opencode = entry("opencode", [
  model("ollama-cloud/a", "Ollama Cloud"),
  model("opencode-go/b", "OpenCode Go"),
  model("openai/c", "OpenAI"),
]);
const split = (item: ProviderInstanceEntry) => {
  const summary = splitSummary(item, item.models);
  return summary.isMultiSubProvider ? summary : undefined;
};
const idsOf = (tabs: ReturnType<typeof stockModelPickerTabs>) =>
  tabs.map((tab) => modelPickerTabIdOfKey(tab.key));
const tabs = stockModelPickerTabs([codex, opencode, muse], split);

describe("arrangeModelPickerTabs", () => {
  it("mixes one provider's subscriptions with other providers and leaves out hidden tabs", () => {
    expect(
      idsOf(
        arrangeModelPickerTabs(
          tabs,
          {
            order: ["opencode/opencode-go", "codex", "opencode/ollama-cloud"],
            hidden: ["opencode", "opencode/openai"],
          },
          undefined,
        ),
      ),
    ).toEqual(["opencode/opencode-go", "codex", "opencode/ollama-cloud", "muse"]);
  });

  it("keeps a provider reachable when its subscriptions have no tabs, but hides one without any", () => {
    const unsplit = stockModelPickerTabs([codex, opencode, muse], () => undefined);
    const arrangement = { hidden: ["opencode", "muse"] };
    expect(idsOf(arrangeModelPickerTabs(unsplit, arrangement, undefined))).toEqual([
      "codex",
      "opencode",
    ]);
  });

  it("puts the tabs a started thread cannot use after the ones it can", () => {
    const arrangement = { order: ["codex", "opencode/opencode-go"] };
    const lockedOut = new Set([codex.instanceId, muse.instanceId]);
    expect(idsOf(arrangeModelPickerTabs(tabs, arrangement, lockedOut)).slice(-2)).toEqual([
      "codex",
      "muse",
    ]);
  });
});

describe("openingSubscriptionTabKey", () => {
  const open = (hidden: ReadonlyArray<string>, slug = "ollama-cloud/a") =>
    openingSubscriptionTabKey({ entry: opencode, options: opencode.models, model: slug, hidden });

  it("opens on the model's subscription only where the provider's own tab is hidden", () => {
    expect(open([])).toBeNull();
    expect(open(["opencode"])).toBe(
      modelPickerSubProviderTabKey(opencode.instanceId, "ollama-cloud"),
    );
    // Both hidden: the provider's whole list still shows the model in use.
    expect(open(["opencode", "opencode/ollama-cloud"])).toBeNull();
    expect(open(["opencode"], "gone")).toBeNull();
  });
});

it("offers one subscription's models without tabs for the others", () => {
  const narrowed = narrowToSubscription(opencode, opencode.models, "opencode-go");
  expect(narrowed.options.map((option) => option.slug)).toEqual(["opencode-go/b"]);
  expect(split({ ...narrowed.entry, models: opencode.models.slice(1, 2) })).toBeUndefined();
});

it("keeps the place of saved tabs that have no row right now", () => {
  const saved = ["codex", "opencode/signed-out", "muse"];
  expect(moveTabId(["codex", "muse", "opencode"], saved, 2, 0)).toEqual([
    "opencode",
    "codex",
    "muse",
    "opencode/signed-out",
  ]);
});
