import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";

import { overlayCentralDefaults, withoutCentralDefaults } from "./centralDefaults.ts";

const favorite = (model: string) => ({ provider: ProviderInstanceId.make("codex"), model });
const price = (inputCostPerMillionTokens: number) => ({
  inputCostPerMillionTokens,
  outputCostPerMillionTokens: 1,
});
const settings = (patch: Partial<ServerSettings>): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...patch,
});
const defaults = {
  favorites: [favorite("gpt-5")],
  usagePriceOverrides: { a: price(1), b: price(2) },
  usageModelAliases: { x: "y" },
};

it("inherits what the machine has not set, and merges records per entry", () => {
  const seen = overlayCentralDefaults(settings({ usagePriceOverrides: { b: price(9) } }), defaults);
  assert.deepStrictEqual(seen.favorites, defaults.favorites);
  assert.deepStrictEqual(seen.usagePriceOverrides, { a: price(1), b: price(9) });
  assert.deepStrictEqual(seen.usageModelAliases, { x: "y" });
});

it("keeps the machine's own list, including an empty one", () => {
  const own = overlayCentralDefaults(settings({ favorites: [] }), defaults);
  assert.deepStrictEqual(own.favorites, []);
});

it("drops inherited values and keeps overrides when storing", () => {
  const stored = withoutCentralDefaults(
    settings({
      favorites: [favorite("gpt-5")],
      usagePriceOverrides: { a: price(1), b: price(9) },
      usageModelAliases: { x: "y", z: "w" },
    }),
    defaults,
  );
  assert.isNull(stored.favorites);
  assert.deepStrictEqual(stored.usagePriceOverrides, { b: price(9) });
  assert.deepStrictEqual(stored.usageModelAliases, { z: "w" });
});

it("leaves settings alone without a central", () => {
  const own = settings({ usageModelAliases: { x: "y" } });
  assert.strictEqual(overlayCentralDefaults(own, {}), own);
  assert.strictEqual(withoutCentralDefaults(own, {}), own);
});
