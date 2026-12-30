import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";

import { overlayCentralDefaults, withoutCentralDefaults } from "./centralDefaults.ts";

const price = (inputCostPerMillionTokens: number) => ({
  inputCostPerMillionTokens,
  outputCostPerMillionTokens: 1,
});
const settings = (patch: Partial<ServerSettings>): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...patch,
});
const defaults = {
  usagePriceOverrides: { a: price(1), b: price(2) },
  usageModelAliases: { x: "y" },
};

it("inherits what the machine has not set, and merges records per entry", () => {
  const seen = overlayCentralDefaults(settings({ usagePriceOverrides: { b: price(9) } }), defaults);
  assert.deepStrictEqual(seen.usagePriceOverrides, { a: price(1), b: price(9) });
  assert.deepStrictEqual(seen.usageModelAliases, { x: "y" });
});

it("drops inherited values and keeps overrides when storing", () => {
  const stored = {
    defaultAutoPull: true,
    usagePriceOverrides: { a: price(1), b: price(9) },
    usageModelAliases: { x: "y" },
  };
  assert.deepStrictEqual(withoutCentralDefaults(stored, defaults), {
    defaultAutoPull: true,
    usagePriceOverrides: { b: price(9) },
  });
});

it("changes nothing that holds none of central's values", () => {
  const own = settings({ usageModelAliases: { x: "z" } });
  assert.strictEqual(overlayCentralDefaults(own, {}), own);
  assert.strictEqual(withoutCentralDefaults(own, {}), own);
  assert.strictEqual(withoutCentralDefaults(own, defaults), own);
  // Not settings at all, as a file that a person is editing can be.
  assert.strictEqual(withoutCentralDefaults(undefined, defaults), undefined);
  assert.strictEqual(withoutCentralDefaults("x", defaults), "x");
  const list = { usageModelAliases: ["y"] };
  assert.strictEqual(withoutCentralDefaults(list, { usageModelAliases: { 0: "y" } }), list);
});
