import { type CentralState, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  allEnvironmentsSave,
  applyUsagePriceChanges,
  centralPlanTarget,
  centralPriceChanges,
} from "./usagePriceCentral";
import { usagePriceTableChanges } from "./usagePriceTable";
import type { UsagePriceTarget } from "./usagePriceTargets";

const price = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };
const STUDIO = EnvironmentId.make("studio");
const central = { environmentId: STUDIO, label: "Studio" };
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
      environmentId: STUDIO,
      state: state({ documents: defaults(value) }),
    } as const;
    expect(allEnvironmentsSave(view, central)).toEqual({
      kind: "central",
      central,
      value,
      target: {
        environmentId: STUDIO,
        label: "Studio defaults",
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
      environmentId: STUDIO,
      state: state({ documents: defaults(value) }),
    } as const;
    const save = allEnvironmentsSave(view, central);
    expect(save).toMatchObject({ kind: "central" });
    expect(save.kind === "central" && save.target.unavailable).toEqual(expect.any(String));
  });

  it("reads a central server without defaults as empty", () => {
    const view = { source: "central", environmentId: STUDIO, state: state({}) } as const;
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

describe("central's base for the dialog's diff", () => {
  const p = (input: number, output: number) => ({
    inputCostPerMillionTokens: input,
    outputCostPerMillionTokens: output,
  });
  const target = (
    id: string,
    prices: UsagePriceTarget["prices"],
    aliases: UsagePriceTarget["aliases"] = {},
  ): UsagePriceTarget => ({
    environmentId: EnvironmentId.make(id),
    label: id,
    prices,
    aliases,
    unavailable: null,
  });

  it("starts from the price every machine shows, so editing one field keeps the others", () => {
    const base = centralPlanTarget(target("studio", {}), [
      target("a", { m: p(1, 4) }),
      target("b", { m: p(1, 4) }),
    ]);
    expect(base.prices).toEqual({ m: p(1, 4) });
    const plan = usagePriceTableChanges(base, [
      {
        id: "model:m",
        model: "m",
        isNew: false,
        values: { inputCostPerMillionTokens: "2" },
      },
    ]);
    expect(plan.errors.size).toBe(0);
    expect(plan.changes).toEqual([{ model: "m", price: p(2, 4) }]);
  });

  it("takes the machines' shared price over central's own", () => {
    const base = centralPlanTarget(target("studio", { m: p(1, 4) }), [
      target("a", { m: p(1, 8) }),
      target("b", { m: p(1, 8) }),
    ]);
    expect(base.prices).toEqual({ m: p(1, 8) });
  });

  it("keeps central's own entry when the machines disagree", () => {
    const machines = [target("a", { m: p(1, 4) }), target("b", { m: p(1, 8) })];
    expect(centralPlanTarget(target("studio", { m: p(1, 4) }), machines).prices).toEqual({
      m: p(1, 4),
    });
  });

  it("leaves a disputed model out when central lacks it", () => {
    const machines = [target("a", { m: p(1, 4) }), target("b", { m: p(1, 8) })];
    expect(centralPlanTarget(target("studio", {}), machines).prices).toEqual({});
  });

  it("takes a mapping every machine shares in place of central's price", () => {
    const base = centralPlanTarget(target("studio", { m: p(1, 4) }), [
      target("a", {}, { m: "y" }),
      target("b", {}, { m: "y" }),
    ]);
    expect(base.aliases).toEqual({ m: "y" });
    expect(base.prices).toEqual({});
  });

  it("ignores a machine that has not loaded its prices", () => {
    const central = target("studio", { m: p(1, 4) });
    const base = centralPlanTarget(central, [
      target("a", { m: p(1, 8) }),
      { ...target("b", {}), prices: null },
    ]);
    expect(base.prices).toEqual({ m: p(1, 8) });
    expect(centralPlanTarget(central, [{ ...target("b", {}), prices: null }])).toBe(central);
    expect(central.prices).toEqual({ m: p(1, 4) });
  });

  const typeInput = (id = "model:m", extra: object = {}) => ({
    id,
    model: "m",
    isNew: false,
    values: { inputCostPerMillionTokens: "2" },
    ...extra,
  });
  const cached = (input: number, output: number, read: number) => ({
    ...p(input, output),
    cacheReadCostPerMillionTokens: read,
  });

  it("decides each field on its own, so a differing cache rate keeps the shared rates", () => {
    const machines = [target("a", { m: cached(1, 4, 0.1) }), target("b", { m: cached(1, 4, 0.2) })];
    const base = centralPlanTarget(target("studio", {}), machines);
    expect(base.prices).toEqual({ m: p(1, 4) });
    const plan = usagePriceTableChanges(base, [typeInput()]);
    expect(plan.errors.size).toBe(0);
    expect(plan.changes).toEqual([{ model: "m", price: p(2, 4) }]);
  });

  it("shows the shared output rather than central's own", () => {
    const machines = [target("a", { m: cached(1, 4, 0.1) }), target("b", { m: cached(1, 4, 0.2) })];
    expect(centralPlanTarget(target("studio", { m: p(1, 9) }), machines).prices).toEqual({
      m: p(1, 4),
    });
  });

  it("drops the price when a machine maps the model while the others price it", () => {
    const machines = [target("a", {}, { m: "y" }), target("b", { m: p(1, 4) })];
    const base = centralPlanTarget({ ...target("studio", {}), label: "Studio defaults" }, machines);
    expect(base.aliases).toEqual({});
    expect(base.prices).toEqual({});
    const plan = usagePriceTableChanges(base, [typeInput("model:m", { alias: "" })]);
    expect([...plan.errors.values()]).toEqual(["Output is required on Studio defaults."]);
  });

  it("reads a model named like an object member only from own keys", () => {
    const machines = [target("a", { constructor: p(1, 4) }), target("b", {})];
    expect(() => centralPlanTarget(target("studio", {}), machines)).not.toThrow();
  });

  it("fills the shared input into a draft that sets only the disputed output", () => {
    const machines = [target("a", { m: p(1, 4) }), target("b", { m: p(1, 8) })];
    const draft = {
      id: "model:m",
      model: "m",
      isNew: false,
      values: { outputCostPerMillionTokens: "6" },
    };
    const plan = centralPriceChanges(target("studio", {}), machines, [draft]);
    expect(plan.errors.size).toBe(0);
    expect(plan.changes).toEqual([{ model: "m", price: p(1, 6) }]);
  });

  it("fills the shared output into a draft that sets only the disputed input", () => {
    const machines = [target("a", { m: p(1, 4) }), target("b", { m: p(3, 4) })];
    const plan = centralPriceChanges(target("studio", {}), machines, [typeInput()]);
    expect(plan.errors.size).toBe(0);
    expect(plan.changes).toEqual([{ model: "m", price: p(2, 4) }]);
  });

  it("fills no price into a draft that only sets a mapping", () => {
    const machines = [target("a", { m: p(1, 4) }), target("b", { m: p(1, 4) })];
    const draft = { id: "model:m", model: "m", isNew: false, values: {}, alias: "y" };
    const plan = centralPriceChanges(target("studio", {}), machines, [draft]);
    expect(plan.errors.size).toBe(0);
    expect(plan.changes).toEqual(
      expect.arrayContaining([
        { model: "m", alias: "y" },
        { model: "m", price: null },
      ]),
    );
  });
});
