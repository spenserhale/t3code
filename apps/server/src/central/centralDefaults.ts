import type { CentralDefaults, ServerSettings } from "@t3tools/contracts";
import * as Equal from "effect/Equal";

const hasDefaults = (defaults: CentralDefaults) => Object.keys(defaults).length > 0;

const withoutEqual = <V>(
  own: Readonly<Record<string, V>>,
  central: Readonly<Record<string, V>> | undefined,
): Record<string, V> =>
  Object.fromEntries(
    Object.entries(own).filter(
      ([key, value]) =>
        central === undefined || !Object.hasOwn(central, key) || !Equal.equals(value, central[key]),
    ),
  );

/** The settings every reader sees: this machine's own, with central's where it has none. */
export function overlayCentralDefaults(
  settings: ServerSettings,
  defaults: CentralDefaults,
): ServerSettings {
  if (!hasDefaults(defaults)) return settings;
  return {
    ...settings,
    favorites: settings.favorites ?? defaults.favorites ?? null,
    usagePriceOverrides: { ...defaults.usagePriceOverrides, ...settings.usagePriceOverrides },
    usageModelAliases: { ...defaults.usageModelAliases, ...settings.usageModelAliases },
  };
}

/** What this machine stores: its settings without the values it only inherits from central. */
export function withoutCentralDefaults(
  settings: ServerSettings,
  defaults: CentralDefaults,
): ServerSettings {
  if (!hasDefaults(defaults)) return settings;
  return {
    ...settings,
    favorites:
      defaults.favorites !== undefined && Equal.equals(settings.favorites, defaults.favorites)
        ? null
        : settings.favorites,
    usagePriceOverrides: withoutEqual(settings.usagePriceOverrides, defaults.usagePriceOverrides),
    usageModelAliases: withoutEqual(settings.usageModelAliases, defaults.usageModelAliases),
  };
}
