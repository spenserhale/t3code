import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { providerDefaultForSwitch } from "./providerDefaultSelection";

const muse = ProviderInstanceId.make("muse");
const codex = ProviderInstanceId.make("codex");
const preferences = {
  [muse]: {
    hiddenModels: [],
    modelOrder: [],
    defaultModelSelection: {
      model: "muse-ember-1.1",
      options: [{ id: "effort", value: "high" }],
    },
  },
};

describe("providerDefaultForSwitch", () => {
  it("selects the saved model and effort when switching to that provider", () => {
    expect(
      providerDefaultForSwitch({
        nextInstanceId: muse,
        activeInstanceId: codex,
        preferences,
        isSelectable: () => true,
      }),
    ).toEqual({
      instanceId: muse,
      model: "muse-ember-1.1",
      options: [{ id: "effort", value: "high" }],
    });
  });

  it("leaves the current provider, favorites, and an unusable default unchanged", () => {
    const base = {
      preferences,
      isSelectable: (instanceId: ProviderInstanceId) => instanceId === muse,
    };
    expect(
      providerDefaultForSwitch({ ...base, nextInstanceId: muse, activeInstanceId: muse }),
    ).toBeNull();
    expect(
      providerDefaultForSwitch({ ...base, nextInstanceId: "favorites", activeInstanceId: codex }),
    ).toBeNull();
    expect(
      providerDefaultForSwitch({
        ...base,
        nextInstanceId: codex,
        activeInstanceId: muse,
        isSelectable: () => false,
      }),
    ).toBeNull();
    expect(
      providerDefaultForSwitch({
        nextInstanceId: muse,
        activeInstanceId: codex,
        preferences: null,
        isSelectable: () => true,
      }),
    ).toBeNull();
  });
});
