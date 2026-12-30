import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import { createEnvironmentGroupSync, resolveEnvironmentGroups } from "./environmentGroups.logic";
import type { CompareEnvironment } from "./settingsCompare.logic";

const codex = ProviderInstanceId.make("codex");
const grok = ProviderInstanceId.make("grok");
const high = [{ id: "reasoningEffort", value: "high" }];
const supported = { effortSlider: true, providerEffortSliders: true, modelPickerTabs: true };
const favorites = (...models: string[]) => ({
  favorites: models.map((model) => ({ provider: codex, model, options: high })),
});
const steps = (...models: string[]) => models.map((model) => ({ instanceId: codex, model }));
const id = (label: string) => EnvironmentId.make(`env-${label}`);

/** Servers that take a write at once but report it only when `deliver` runs, as over a network. */
function fleet(
  machines: Record<string, Partial<ServerSettings>>,
  capabilities: Record<string, CompareEnvironment["capabilities"]> = {},
) {
  const stored = new Map(
    Object.entries(machines).map(([label, settings]) => [
      label,
      { ...DEFAULT_SERVER_SETTINGS, favorites: [], ...settings } as ServerSettings,
    ]),
  );
  const reported = new Map(stored);
  const offline = new Set<string>();
  const refusing = new Set<string>();
  const sync = createEnvironmentGroupSync();
  const log: string[] = [];
  const edit = (label: string, patch: ServerSettingsPatch) => {
    stored.set(label, applyServerSettingsPatch(stored.get(label)!, patch));
  };
  const deliver = () => {
    for (const [label, settings] of stored) reported.set(label, settings);
  };
  const round = () => {
    const environments = [...reported]
      .filter(([label]) => !offline.has(label))
      .map(([label, settings]): CompareEnvironment => ({
        environmentId: id(label),
        label,
        settings,
        capabilities: capabilities[label] ?? supported,
      }));
    const writes = sync.plan(resolveEnvironmentGroups(environments), environments);
    for (const write of writes) {
      const { label } = write.destination;
      log.push(`${write.source.label} > ${label}`);
      if (refusing.has(label)) continue;
      edit(label, write.patch);
      sync.accepted(write);
    }
    return writes.length;
  };
  return {
    edit,
    deliver,
    round,
    offline,
    refusing,
    log,
    settle() {
      for (let turn = 0; turn < 6; turn += 1) {
        deliver();
        if (round() === 0) return;
      }
      throw new Error("the group never settled");
    },
    models: (label: string) => stored.get(label)!.favorites?.map(({ model }) => model),
    stored: (label: string) => stored.get(label)!,
  };
}

const personal = { environmentGroup: { name: "Personal", members: [id("Mini"), id("Torrent")] } };
const work = { environmentGroup: { name: "Work", members: [id("Pilot")] } };

describe("environment groups", () => {
  it("keeps an environment in one group, and one that leads in its own", () => {
    const named = (label: string, members: string[]) => ({
      environmentId: id(label),
      settings: { environmentGroup: { name: label, members: members.map(id) } },
    });
    expect(
      resolveEnvironmentGroups([
        named("b", ["a", "x", "y"]),
        named("a", ["x", "x"]),
        { environmentId: id("x"), settings: {} },
      ]).map(({ name, environmentIds }) => [name, ...environmentIds]),
    ).toEqual([
      ["a", id("a"), id("x")],
      ["b", id("b"), id("y")],
    ]);
  });
});

describe("keeping a group in step", () => {
  it("starts from the leader's lists and leaves the other group alone", () => {
    const machines = fleet({
      LinkPro: {
        ...favorites("sol"),
        effortSlider: steps("luna", "sol"),
        providerEffortSliders: { [ProviderDriverKind.make("codex")]: steps("sol", "luna") },
        modelPickerTabs: {
          order: ["grok", "codex"],
          hidden: ["opencode"],
          defaults: { "opencode/go": { model: "subq" } },
          sliders: { "opencode/go": steps("subq", "glm") },
        },
        providerModelPreferences: {
          [grok]: { hiddenModels: [], modelOrder: [], defaultModelSelection: { model: "4.7" } },
        },
        ...personal,
      },
      Mini: {
        ...favorites("old"),
        modelPickerTabs: { defaults: { "opencode/zen": { model: "gone" } } },
      },
      Torrent: {},
      RW: { ...favorites("work"), ...work },
      Pilot: favorites("pilot"),
    });
    machines.settle();
    for (const label of ["Mini", "Torrent"]) {
      const { favorites, effortSlider, providerEffortSliders, modelPickerTabs } =
        machines.stored("LinkPro");
      expect(machines.stored(label)).toMatchObject({
        favorites,
        effortSlider,
        providerEffortSliders,
      });
      expect(machines.stored(label).modelPickerTabs).toEqual(modelPickerTabs);
      expect(
        machines.stored(label).providerModelPreferences?.[grok]?.defaultModelSelection,
      ).toEqual({ model: "4.7" });
    }
    expect(machines.models("RW")).toEqual(["work"]);
    expect(machines.models("Pilot")).toEqual(["work"]);
  });

  it("carries a member's change to the leader and on to the rest", () => {
    const machines = fleet({
      LinkPro: { ...favorites("sol"), ...personal },
      Mini: favorites("sol"),
      Torrent: favorites("sol"),
    });
    machines.settle();
    machines.edit("Torrent", favorites("sol", "luna"));
    machines.settle();
    expect(machines.log).toEqual(["Torrent > LinkPro", "LinkPro > Mini"]);
    expect(machines.models("Mini")).toEqual(["sol", "luna"]);
  });

  it("takes a list no machine had before from the member that made it", () => {
    const machines = fleet({ LinkPro: personal, Mini: {} });
    machines.settle();
    const made = {
      setProviderEffortSliders: [
        { driver: ProviderDriverKind.make("codex"), steps: steps("luna", "sol") },
      ],
      setModelPickerTabs: {
        hidden: ["opencode"],
        defaults: { grok: { model: "4.7" } },
        sliders: { "opencode/go": steps("subq", "glm") },
      },
    };
    machines.edit("Mini", made);
    machines.settle();
    expect(machines.log).toEqual(["Mini > LinkPro"]);
    expect(applyServerSettingsPatch(machines.stored("LinkPro"), made)).toEqual(
      machines.stored("LinkPro"),
    );
    expect(machines.stored("LinkPro").modelPickerTabs?.hidden).toEqual(["opencode"]);

    machines.edit("Mini", { setModelPickerTabs: { sliders: { "opencode/go": null } } });
    machines.settle();
    expect(machines.stored("LinkPro").modelPickerTabs).not.toHaveProperty("sliders");
  });

  it("keeps a second edit made before the leader reports the first", () => {
    const machines = fleet({
      LinkPro: { ...favorites("sol"), ...personal },
      Mini: favorites("sol"),
    });
    machines.settle();
    machines.edit("Mini", favorites("first"));
    machines.deliver();
    machines.round();
    // The leader's own report of "first" is still on its way when the next round runs.
    machines.edit("Mini", favorites("second"));
    machines.settle();
    expect(machines.models("LinkPro")).toEqual(["second"]);
    expect(machines.models("Mini")).toEqual(["second"]);
  });

  it("lets the leader win when both changed, or when a member comes back", () => {
    const machines = fleet({
      LinkPro: { ...favorites("sol"), ...personal },
      Mini: favorites("sol"),
      Torrent: favorites("sol"),
    });
    machines.settle();
    machines.edit("LinkPro", favorites("leader"));
    machines.edit("Mini", favorites("member"));
    machines.settle();
    expect(machines.models("Mini")).toEqual(["leader"]);

    machines.offline.add("Torrent");
    machines.settle();
    machines.edit("Torrent", favorites("made while away"));
    machines.offline.delete("Torrent");
    machines.settle();
    expect(machines.models("Torrent")).toEqual(["leader"]);
    expect(machines.models("LinkPro")).toEqual(["leader"]);
  });

  it("sends a refused write once, and again after the list changes", () => {
    const machines = fleet({
      LinkPro: { ...favorites("sol"), ...personal },
      Mini: favorites("old"),
    });
    machines.refusing.add("Mini");
    machines.round();
    machines.round();
    expect(machines.log).toEqual(["LinkPro > Mini"]);
    machines.refusing.delete("Mini");
    machines.edit("LinkPro", favorites("new"));
    machines.settle();
    expect(machines.models("Mini")).toEqual(["new"]);
  });

  it("shares only favorites with a member that stores nothing else, without losing efforts", () => {
    const machines = fleet(
      { RW: { ...favorites("sol"), effortSlider: steps("luna", "sol"), ...work }, Pilot: {} },
      { Pilot: {} },
    );
    machines.settle();
    expect(machines.stored("Pilot").effortSlider).toEqual([]);
    machines.edit("Pilot", {
      favorites: [
        { provider: codex, model: "luna" },
        { provider: codex, model: "sol", options: [] },
      ],
    });
    machines.settle();
    expect(machines.stored("RW").favorites).toEqual([
      { provider: codex, model: "luna" },
      { provider: codex, model: "sol", options: high },
    ]);
  });
});
