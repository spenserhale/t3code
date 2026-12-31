import type { CentralView } from "@t3tools/client-runtime/state/central";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CENTRAL_DEFAULTS_NAMESPACE,
  CentralDefaults,
  type CentralRef,
  type CentralValue,
} from "@t3tools/contracts/central";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { parseUsagePriceForm, USAGE_PRICE_FIELDS, usagePriceForm } from "./usagePriceForm";
import {
  isEmptyUsagePriceDraft,
  usagePriceIssueMessage,
  usagePriceTableChanges,
  usagePriceTableErrors,
  type UsagePriceDraft,
} from "./usagePriceTable";
import type {
  UsagePriceChange,
  UsagePriceTarget,
  UsagePriceWriteResult,
} from "./usagePriceTargets";

type UsagePriceIssues = ReturnType<typeof usagePriceTableChanges>["errors"];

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
  resolve: MessageResolver = mSource,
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
      label: resolve(msg`${{ central: central.label }} defaults`),
      prices: defaults.usagePriceOverrides ?? {},
      aliases: defaults.usageModelAliases ?? {},
      unavailable:
        isUnreadable(value.usagePriceOverrides, defaults.usagePriceOverrides) ||
        isUnreadable(value.usageModelAliases, defaults.usageModelAliases)
          ? resolve(
              msg`This version cannot read some prices saved on ${{ central: central.label }}.`,
            )
          : null,
    },
  };
}

/**
 * Central's defaults as the base for the dialog's diff, decided per field the way the table's cells
 * are: a mapping or price field every readable machine shares starts from that shared value, the
 * one the table shows, so editing one field keeps the others the user saw. A field the machines
 * disagree on starts from central's own value.
 */
export function centralPlanTarget(
  central: UsagePriceTarget,
  machines: readonly UsagePriceTarget[],
): UsagePriceTarget {
  const readable = readableMachines(machines);
  if (readable.length === 0) return central;
  const prices = { ...central.prices };
  const aliases = { ...central.aliases };
  const models = new Set(
    readable.flatMap((machine) => [
      ...Object.keys(machine.prices ?? {}),
      ...Object.keys(machine.aliases ?? {}),
    ]),
  );
  for (const model of models) {
    const machineAliases = readable.map((machine) => own(machine.aliases, model));
    if (machineAliases.every((alias) => alias === machineAliases[0])) {
      if (machineAliases[0] === undefined) delete aliases[model];
      else aliases[model] = machineAliases[0];
    }
    const form = mergedPriceForm(central, readable, model);
    if (USAGE_PRICE_FIELDS.every(({ key }) => form[key] === "")) delete prices[model];
    else {
      const parsed = parseUsagePriceForm(form);
      if (parsed !== null) prices[model] = parsed.price;
    }
  }
  return { ...central, prices, aliases };
}

const readableMachines = (machines: readonly UsagePriceTarget[]) =>
  machines.filter(
    (machine) =>
      machine.prices !== null && machine.aliases !== null && machine.unavailable === null,
  );

/** The shared value of each price field, and central's own value for a field the machines dispute. */
function mergedPriceForm(
  central: UsagePriceTarget,
  readable: readonly UsagePriceTarget[],
  model: string,
) {
  const centralForm = usagePriceForm(model, own(central.prices, model));
  const forms = readable.map((machine) => {
    const price = own(machine.prices, model);
    return price === undefined ? null : usagePriceForm(model, price);
  });
  const form = usagePriceForm(model);
  for (const { key } of USAGE_PRICE_FIELDS) {
    const values = forms.map((entry) => entry?.[key] ?? null);
    const shared = values.every((value) => value === values[0]);
    form[key] = shared ? (values[0] ?? "") : centralForm[key];
  }
  return form;
}

/** The diff of drafts against central's defaults. */
export function centralPriceChanges(
  central: UsagePriceTarget,
  machines: readonly UsagePriceTarget[],
  drafts: readonly UsagePriceDraft[],
) {
  return diffCentral(central, centralPlanTarget(central, machines), machines, drafts);
}

/**
 * The diff against `base`, central's plan target. The base can't hold the fields machines share
 * when the merged price is incomplete, so an edited row gets them from the merged form instead.
 */
function diffCentral(
  central: UsagePriceTarget,
  base: UsagePriceTarget,
  machines: readonly UsagePriceTarget[],
  drafts: readonly UsagePriceDraft[],
) {
  const readable = readableMachines(machines);
  const filled = drafts.map((draft) => {
    const model = draft.model.trim();
    if (
      draft.removed ||
      Object.keys(draft.values).length === 0 ||
      !readable.some(
        (machine) =>
          own(machine.prices, model) !== undefined || own(machine.aliases, model) !== undefined,
      )
    )
      return draft;
    const form = mergedPriceForm(central, readable, model);
    const values = { ...draft.values };
    for (const { key } of USAGE_PRICE_FIELDS)
      if (values[key] === undefined && form[key] !== "") values[key] = form[key];
    return { ...draft, values };
  });
  return usagePriceTableChanges(base, filled);
}

function own<T>(record: Readonly<Record<string, T>> | null, key: string): T | undefined {
  return record !== null && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * What one save writes. Through central, central's defaults are planned first, and each machine
 * that inherits from central is written central's planned entries, which its server then drops as
 * equal to central's default. Every other target takes the drafts merged into its own value.
 * `errors` holds each row's error to show before Save.
 */
export function planUsagePriceSave(
  input: {
    /** Only a `central` save writes central's defaults. */
    readonly save: AllEnvironmentsSave | null;
    /** The machines in the dialog, which central's base starts from. */
    readonly machines: readonly UsagePriceTarget[];
    /** The machines this save writes, when not all of `machines`. */
    readonly targets?: readonly UsagePriceTarget[];
    readonly inheritors: ReadonlySet<EnvironmentId>;
    /** What inheritors take on a save that does not write central, from the save that did. */
    readonly inherited: readonly UsagePriceChange[] | null;
    readonly drafts: readonly UsagePriceDraft[];
  },
  locale: string,
  resolve: MessageResolver = mSource,
) {
  const { save, machines, targets = machines, inheritors, drafts } = input;
  const planned =
    save?.kind === "central" ? planCentral(save, machines, drafts, locale, resolve) : null;
  const central = planned?.central ?? null;
  const inherited = planned?.inherited ?? input.inherited;
  const errors = usagePriceTableErrors(targets, drafts, locale, resolve);
  // A machine's error for the same row reads better, so central only adds the rows it alone rejects.
  for (const [id, error] of central?.errors ?? []) if (!errors.has(id)) errors.set(id, error);
  return {
    central,
    inherited,
    targets: new Map(
      targets.map((target) => [
        target.environmentId,
        inherited !== null && inheritors.has(target.environmentId)
          ? { changes: inheritedBy(target, inherited), errors: new Map() as UsagePriceIssues }
          : usagePriceTableChanges(target, drafts),
      ]),
    ),
    errors,
  };
}

/**
 * The inherited changes one inheritor is written. It shows what it stores and inherits, so a null
 * for an entry it does not show would change nothing, yet a policy that locks that field refuses
 * the whole patch over it.
 */
function inheritedBy(target: UsagePriceTarget, inherited: readonly UsagePriceChange[]) {
  return inherited.filter((change) =>
    "price" in change
      ? change.price !== null || own(target.prices, change.model) !== undefined
      : change.alias !== null || own(target.aliases, change.model) !== undefined,
  );
}

function planCentral(
  save: Extract<AllEnvironmentsSave, { readonly kind: "central" }>,
  machines: readonly UsagePriceTarget[],
  drafts: readonly UsagePriceDraft[],
  locale: string,
  resolve: MessageResolver,
) {
  const base = centralPlanTarget(save.target, machines);
  const { changes, errors: issues } = diffCentral(save.target, base, machines, drafts);
  const errors = new Map(
    [...issues].map(([id, issue]) => [
      id,
      {
        message: usagePriceIssueMessage(issue, [save.target.label], locale, resolve),
        incomplete: issue.kind === "required",
      },
    ]),
  );
  return {
    central: {
      label: save.central.label,
      changes,
      errors,
      error: save.target.unavailable ?? [...errors.values()][0]?.message ?? null,
      value: applyUsagePriceChanges(save.value, changes),
    },
    inherited: inheritedChanges(base, changes, drafts),
  };
}

/**
 * Central's changes, plus central's planned price and mapping for each edited model where the
 * changes leave that kind as it was. Otherwise an inheritor keeps its own entry there, such as a
 * price under a new mapping: it never equals the default, so it is never dropped, and it returns
 * once the mapping is cleared.
 */
function inheritedChanges(
  base: UsagePriceTarget,
  changes: readonly UsagePriceChange[],
  drafts: readonly UsagePriceDraft[],
) {
  const inherited = [...changes];
  const has = (model: string, kind: "price" | "alias") =>
    inherited.some((change) => change.model === model && kind in change);
  for (const draft of drafts) {
    if (isEmptyUsagePriceDraft(draft)) continue;
    const model = draft.model.trim();
    if (!has(model, "price")) inherited.push({ model, price: own(base.prices, model) ?? null });
    if (!has(model, "alias")) inherited.push({ model, alias: own(base.aliases, model) ?? null });
  }
  return inherited;
}

/** The footer's note on where Save writes, or on what it waits for. */
export function usagePriceFooterText(
  save: AllEnvironmentsSave,
  state: {
    /** The last attempt's save of central's defaults, when it made one. */
    readonly central: {
      readonly label: string;
      readonly result: { readonly status: UsagePriceWriteResult["status"] | "saving" };
    } | null;
    readonly retrying: boolean;
    readonly hasChanges: boolean;
    /** Where a save that skips central applies. */
    readonly destination: string;
  },
  resolve: MessageResolver = mSource,
) {
  const connect = (central: string) =>
    resolve(msg`Connect to ${{ central }} to change prices for all environments.`);
  const changes = () =>
    !state.hasChanges
      ? ""
      : save.kind === "central"
        ? resolve(
            msg`Changes apply to all environments, as defaults on ${{ central: save.central.label }}`,
          )
        : resolve(msg`Changes apply to ${{ destination: state.destination }}`);
  if (state.central?.result.status === "failed")
    return save.kind === "central" ? changes() : connect(state.central.label);
  if (state.retrying) return resolve(msg("Retry saves to the environments that failed."));
  if (save.kind === "unreachable") return connect(save.central.label);
  if (save.kind === "central" && save.target.unavailable !== null) return save.target.unavailable;
  return changes();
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
