import type { CentralView } from "@t3tools/client-runtime/state/central";
import {
  CENTRAL_DEFAULTS_NAMESPACE,
  CentralDefaults,
  type CentralRef,
  type CentralValue,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import type { UsagePriceChange, UsagePriceTarget } from "./usagePriceTargets";

const decodeDefaults = Schema.decodeUnknownOption(CentralDefaults);

/** Where saving to "All environments" goes. */
export type AllEnvironmentsSave =
  | { readonly kind: "machines" }
  | { readonly kind: "unreachable"; readonly central: CentralRef }
  | {
      readonly kind: "central";
      readonly central: CentralRef;
      /** Central's defaults as a price target, so the table's own diff applies to them. */
      readonly target: UsagePriceTarget;
      /** The whole stored document, so top-level keys this build does not know survive the save. */
      readonly value: CentralValue;
    };

export function allEnvironmentsSave(
  view: CentralView,
  central: CentralRef | null,
): AllEnvironmentsSave {
  if (view.source === "none" || central === null) return { kind: "machines" };
  if (view.source === "copy") return { kind: "unreachable", central };
  const value = view.state.documents[CENTRAL_DEFAULTS_NAMESPACE]?.value ?? {};
  const defaults = Option.getOrElse(decodeDefaults(value), (): CentralDefaults => ({}));
  return {
    kind: "central",
    central,
    value,
    target: {
      environmentId: central.environmentId,
      label: central.label,
      prices: defaults.usagePriceOverrides ?? {},
      aliases: defaults.usageModelAliases ?? {},
      unavailable:
        isUnreadable(value.usagePriceOverrides, defaults.usagePriceOverrides) ||
        isUnreadable(value.usageModelAliases, defaults.usageModelAliases)
          ? m(
              msg("This version cannot read some prices saved on {central}.", {
                central: central.label,
              }),
            )
          : null,
    },
  };
}

/**
 * Decoding drops a whole field when one entry is bad, and trims keys: a save built on that view
 * would report success while nothing changed.
 */
function isUnreadable(stored: unknown, decoded: Record<string, unknown> | undefined): boolean {
  if (stored === undefined) return false;
  return (
    decoded === undefined ||
    !isRecord(stored) ||
    Object.keys(stored).some((key) => !(key in decoded))
  );
}

/** `null` removes an entry, as in a settings patch. */
export function applyUsagePriceChanges(
  value: CentralValue,
  changes: readonly UsagePriceChange[],
): CentralValue {
  const prices = { ...asRecord(value.usagePriceOverrides) };
  const aliases = { ...asRecord(value.usageModelAliases) };
  for (const change of changes) {
    if ("price" in change) {
      if (change.price === null) delete prices[change.model];
      else prices[change.model] = change.price;
    } else if (change.alias === null) delete aliases[change.model];
    else aliases[change.model] = change.alias;
  }
  const { usagePriceOverrides: _prices, usageModelAliases: _aliases, ...rest } = value;
  return {
    ...rest,
    ...(Object.keys(prices).length > 0 ? { usagePriceOverrides: prices } : {}),
    ...(Object.keys(aliases).length > 0 ? { usageModelAliases: aliases } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
