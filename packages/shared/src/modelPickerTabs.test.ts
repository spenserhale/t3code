import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { createModelSelection } from "./model.ts";
import {
  modelPickerTabId,
  orderModelPickerTabs,
  parseModelPickerTabId,
  withoutModelPickerInstance,
} from "./modelPickerTabs.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const opencode = ProviderInstanceId.make("opencode");
const ollama = modelPickerTabId(opencode, "ollama-cloud");
const go = modelPickerTabId(opencode, "opencode-go");
const slider = [
  createModelSelection(opencode, "opencode-go/a"),
  createModelSelection(opencode, "opencode-go/b"),
];

describe("model picker tabs", () => {
  it("names a subscription's tab by its harness, and reads the name back", () => {
    expect(parseModelPickerTabId(go)).toEqual({
      instanceId: opencode,
      subscriptionKey: "opencode-go",
    });
    expect(parseModelPickerTabId("opencode")).toEqual({
      instanceId: opencode,
      subscriptionKey: null,
    });
    expect(modelPickerTabId(opencode, null)).toBe("opencode");
  });

  it("puts tabs the saved order does not name after it, in the order they came", () => {
    const tabs = ["claude", "codex", "new-one", go, "newer-one"];
    const order = [go, "gone", "codex", "claude"];
    expect(orderModelPickerTabs(tabs, (tab) => tab, order)).toEqual([
      go,
      "codex",
      "claude",
      "new-one",
      "newer-one",
    ]);
    expect(orderModelPickerTabs(tabs, (tab) => tab, undefined)).toBe(tabs);
  });

  it("merges defaults and sliders per tab, replaces lists, and stores nothing once cleared", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelPickerTabs: {
        order: [go, ollama, go],
        hidden: ["opencode"],
        defaults: { [go]: { model: "opencode-go/a" }, [ollama]: { model: "ollama-cloud/b" } },
        sliders: { [go]: slider },
      },
    });
    expect(first.modelPickerTabs).toEqual({
      order: [go, ollama],
      hidden: ["opencode"],
      defaults: { [go]: { model: "opencode-go/a" }, [ollama]: { model: "ollama-cloud/b" } },
      sliders: { [go]: slider },
    });

    const second = applyServerSettingsPatch(first, {
      setModelPickerTabs: { hidden: [], defaults: { [ollama]: null } },
    });
    expect(second.modelPickerTabs).toEqual({
      order: [go, ollama],
      defaults: { [go]: { model: "opencode-go/a" } },
      sliders: { [go]: slider },
    });
    expect(applyServerSettingsPatch(second, { effortSlider: [] }).modelPickerTabs).toEqual(
      second.modelPickerTabs,
    );

    const cleared = applyServerSettingsPatch(second, {
      setModelPickerTabs: { order: [], defaults: { [go]: null }, sliders: { [go]: null } },
    });
    expect(cleared).not.toHaveProperty("modelPickerTabs");
  });

  it("stores the default of a provider's own tab with that provider's preferences", () => {
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelPickerTabs: {
        defaults: { opencode: { model: "zen" }, [go]: { model: "opencode-go/a" } },
      },
    });
    expect(saved.providerModelPreferences?.[opencode]?.defaultModelSelection).toEqual({
      model: "zen",
    });
    expect(saved.modelPickerTabs).toEqual({ defaults: { [go]: { model: "opencode-go/a" } } });
  });

  it("forgets every tab of a removed provider", () => {
    const tabs = {
      order: ["codex", go],
      hidden: ["opencode"],
      defaults: { [go]: { model: "opencode-go/a" } },
      sliders: { [go]: slider },
    };
    expect(withoutModelPickerInstance(tabs, opencode)).toEqual({ order: ["codex"] });
    expect(withoutModelPickerInstance({ hidden: [ollama] }, opencode)).toBeUndefined();
  });
});
