import { type CentralState, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { allEnvironmentsSave, applyUsagePriceChanges } from "./usagePriceCentral";

const price = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };
const MINI = EnvironmentId.make("mini");
const central = { environmentId: MINI, label: "LinkMini" };
const state = (overrides: Partial<CentralState>): CentralState => ({
  role: "central",
  central: null,
  lastPulledAt: null,
  lastError: null,
  documents: {},
  ...overrides,
});
const defaults = (value: Record<string, unknown>) => ({
  defaults: { revision: 1, updatedAt: "2026-12-02T10:00:00.000Z", value },
});

describe("saving to All environments", () => {
  it("writes each machine when no central server is known", () => {
    expect(allEnvironmentsSave({ source: "none" }, null)).toEqual({ kind: "machines" });
  });

  it("waits for the central server while only a copy is reachable", () => {
    const copy = {
      source: "copy",
      environmentId: EnvironmentId.make("laptop"),
      central,
      state: state({ role: "follower", central }),
      asOf: null,
    } as const;
    expect(allEnvironmentsSave(copy, central)).toEqual({ kind: "unreachable", central });
  });

  it("prices central's defaults and keeps the whole stored document", () => {
    const value = {
      usagePriceOverrides: { example: price },
      usageModelAliases: { preview: "example" },
      effortSlider: ["low"],
    };
    const view = {
      source: "central",
      environmentId: MINI,
      state: state({ documents: defaults(value) }),
    } as const;
    expect(allEnvironmentsSave(view, central)).toEqual({
      kind: "central",
      central,
      value,
      target: {
        environmentId: MINI,
        label: "LinkMini",
        prices: { example: price },
        aliases: { preview: "example" },
        unavailable: null,
      },
    });
  });

  it.each([
    [
      "an entry that fails to decode",
      { usagePriceOverrides: { bad: { ...price, inputCostPerMillionTokens: -1 }, good: price } },
    ],
    ["a key with spaces", { usagePriceOverrides: { " a": price } }],
    ["a field that is not a record", { usageModelAliases: "example" }],
  ])("refuses to save over %s", (_name, value) => {
    const view = {
      source: "central",
      environmentId: MINI,
      state: state({ documents: defaults(value) }),
    } as const;
    const save = allEnvironmentsSave(view, central);
    expect(save).toMatchObject({ kind: "central" });
    expect(save.kind === "central" && save.target.unavailable).toEqual(expect.any(String));
  });

  it("reads a central server without defaults as empty", () => {
    const view = { source: "central", environmentId: MINI, state: state({}) } as const;
    expect(allEnvironmentsSave(view, central)).toMatchObject({
      kind: "central",
      value: {},
      target: { prices: {}, aliases: {} },
    });
  });
});

describe("applying price changes to central's defaults", () => {
  it("sets and removes entries and keeps keys this build does not know", () => {
    expect(
      applyUsagePriceChanges(
        {
          usagePriceOverrides: { old: price, kept: price },
          usageModelAliases: { preview: "old" },
          effortSlider: ["low"],
        },
        [
          { model: "old", price: null },
          { model: "new", price },
          { model: "preview", alias: null },
          { model: "beta", alias: "new" },
        ],
      ),
    ).toEqual({
      effortSlider: ["low"],
      usagePriceOverrides: { kept: price, new: price },
      usageModelAliases: { beta: "new" },
    });
  });

  it("drops a record that ends up empty", () => {
    expect(
      applyUsagePriceChanges({ usagePriceOverrides: { old: price } }, [
        { model: "old", price: null },
      ]),
    ).toEqual({});
  });
});
