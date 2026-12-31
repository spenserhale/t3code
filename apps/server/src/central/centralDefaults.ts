import type { CentralDefaults } from "@t3tools/contracts/central";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import * as Predicate from "effect/Predicate";

/** The settings every reader sees: this machine's own, with central's where it has none. */
export function overlayCentralDefaults(
  settings: ServerSettings,
  defaults: CentralDefaults,
): ServerSettings {
  if (Object.keys(defaults).length === 0) return settings;
  return {
    ...settings,
    usagePriceOverrides: { ...defaults.usagePriceOverrides, ...settings.usagePriceOverrides },
    usageModelAliases: { ...defaults.usageModelAliases, ...settings.usageModelAliases },
  };
}

/**
 * What a settings file holds without the values it would inherit from central, or `stored` itself
 * when it holds none of those.
 */
export function withoutCentralDefaults(stored: unknown, defaults: CentralDefaults): unknown {
  if (!Predicate.isObject(stored)) return stored;
  let own = stored;
  for (const [key, central] of Object.entries(defaults)) {
    const held = stored[key];
    if (!Predicate.isObject(held)) continue;
    const entries = Object.entries(held);
    const kept = entries.filter(([name, value]) => !Equal.equals(value, central?.[name]));
    if (kept.length === entries.length) continue;
    const { [key]: _inherited, ...others } = own;
    own = kept.length === 0 ? others : { ...own, [key]: Object.fromEntries(kept) };
  }
  return own;
}
