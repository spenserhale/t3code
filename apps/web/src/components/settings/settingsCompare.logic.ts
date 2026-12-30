import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES, type ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderDriverKind, type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  MAX_EFFORT_SLIDER_STEPS,
  type ModelFavorite,
  type ProviderDefaultModelSelection,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { modelPickerTabSlider } from "@t3tools/shared/modelPickerTabs";
import * as Equal from "effect/Equal";

import type { EnvironmentGroup } from "./environmentGroups.logic";
import { planFavoritesWrite } from "./modelShortcutsSettings.logic";

/** A connected environment's own lists, as stored on it, with what it can store. */
export interface CompareEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverVersion?: string | undefined;
  readonly settings: ServerSettings;
  readonly capabilities: {
    readonly effortSlider?: boolean | undefined;
    readonly providerEffortSliders?: boolean | undefined;
    readonly modelPickerTabs?: boolean | undefined;
  };
  /** What this environment calls each subscription tab, by tab id. */
  readonly tabLabels?: ReadonlyMap<string, string> | undefined;
}

export type CompareItem =
  | { readonly kind: "favorites" }
  | { readonly kind: "effortSlider" }
  | { readonly kind: "providerSlider"; readonly driver: ProviderDriverKind }
  | { readonly kind: "subscriptionSlider"; readonly tabId: string; readonly label: string }
  /** The model picker's tab order, hidden tabs, and what each tab opens with. */
  | { readonly kind: "pickerTabs" };

export interface CompareSummary {
  readonly text: string;
  /** Each entry's model and saved effort, for a tooltip. */
  readonly detail: string;
}

export interface CompareRow {
  readonly environment: CompareEnvironment;
  readonly summary: CompareSummary;
  readonly blockedReason: string | null;
}

export interface ItemComparison {
  readonly item: CompareItem;
  readonly label: string;
  readonly source: CompareSummary;
  readonly differing: readonly CompareRow[];
  readonly same: readonly CompareEnvironment[];
}

type Entry = ModelFavorite | ModelSelection;

export function compareItemKey(item: CompareItem): string {
  switch (item.kind) {
    case "providerSlider":
      return `provider:${item.driver}`;
    case "subscriptionSlider":
      return `subscription:${item.tabId}`;
    default:
      return item.kind;
  }
}

export function compareItemLabel(item: CompareItem): string {
  switch (item.kind) {
    case "favorites":
      return "Favorite models";
    case "effortSlider":
      return "Favorites slider";
    case "providerSlider":
      return `${PROVIDER_DISPLAY_NAMES[item.driver] ?? item.driver} slider`;
    case "subscriptionSlider":
      return `${item.label} slider`;
    case "pickerTabs":
      return "Model picker tabs";
  }
}

/** "A", "A and B", "A, B and C", or with `max` 2: "A, B and 3 more". */
export function listLabels(labels: readonly string[], max = Number.POSITIVE_INFINITY): string {
  if (labels.length > max) {
    return `${labels.slice(0, max).join(", ")} and ${labels.length - max} more`;
  }
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

function visibleSteps(steps: readonly ModelSelection[]) {
  return steps.length > MAX_EFFORT_SLIDER_STEPS ? steps.slice(0, MAX_EFFORT_SLIDER_STEPS) : steps;
}

/** An empty options list and no options both open at what was used last. */
function withoutEmptyOptions<T extends Entry>(entries: readonly T[], keepOptions = true) {
  return entries.map((entry) => {
    const { options, ...rest } = entry;
    return keepOptions && options?.length ? entry : (rest as T);
  });
}

/** The environment's own provider slider, or null when that tab uses the Favorites slider. */
function providerSteps(settings: ServerSettings, driver: ProviderDriverKind) {
  const sliders = settings.providerEffortSliders;
  return sliders && Object.hasOwn(sliders, driver) ? visibleSteps(sliders[driver] ?? []) : null;
}

/** Order, hidden tabs, and defaults, with each provider's default model under its own tab. */
function readPickerTabs({ modelPickerTabs, providerModelPreferences }: ServerSettings) {
  const defaults: Record<string, ProviderDefaultModelSelection> = {};
  const add = (tabId: string, { model, options }: ProviderDefaultModelSelection) => {
    defaults[tabId] = options?.length ? { model, options } : { model };
  };
  for (const [instanceId, preferences] of Object.entries(providerModelPreferences ?? {})) {
    if (preferences.defaultModelSelection) add(instanceId, preferences.defaultModelSelection);
  }
  for (const [tabId, selection] of Object.entries(modelPickerTabs?.defaults ?? {})) {
    add(tabId, selection);
  }
  return {
    order: modelPickerTabs?.order ?? [],
    hidden: (modelPickerTabs?.hidden ?? []).toSorted(),
    defaults,
  };
}

type ListItem = Exclude<CompareItem, { readonly kind: "pickerTabs" }>;

function readItem(
  settings: ServerSettings,
  item: ListItem,
  keepOptions = true,
): readonly Entry[] | null {
  switch (item.kind) {
    case "favorites":
      return settings.favorites === null
        ? null
        : withoutEmptyOptions(settings.favorites, keepOptions);
    case "effortSlider":
      return withoutEmptyOptions(visibleSteps(settings.effortSlider));
    case "providerSlider": {
      const steps = providerSteps(settings, item.driver);
      return steps === null ? null : withoutEmptyOptions(steps);
    }
    case "subscriptionSlider": {
      const steps = modelPickerTabSlider(settings, item.tabId);
      return steps === null ? null : withoutEmptyOptions(steps);
    }
  }
}

/** What the environment stores for an item, in a form that compares by value. */
export function compareItemValue(
  settings: ServerSettings,
  item: CompareItem,
  keepOptions = true,
): unknown {
  return item.kind === "pickerTabs"
    ? readPickerTabs(settings)
    : readItem(settings, item, keepOptions);
}

export function sameItem(source: CompareEnvironment, other: CompareEnvironment, item: CompareItem) {
  // A server without favorite efforts drops them, so its list matches once the models do.
  const keepOptions =
    item.kind !== "favorites" ||
    (source.capabilities.effortSlider === true && other.capabilities.effortSlider === true);
  return Equal.equals(
    compareItemValue(source.settings, item, keepOptions),
    compareItemValue(other.settings, item, keepOptions),
  );
}

function effortText(options: readonly ProviderOptionSelection[] | undefined) {
  return options?.length ? ` · ${options.map((option) => String(option.value)).join(" ")}` : "";
}

function count(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function summarizePickerTabs(settings: ServerSettings): CompareSummary {
  const { order, hidden, defaults } = readPickerTabs(settings);
  const opensWith = Object.entries(defaults);
  const parts = [
    ...(order.length > 0 ? ["own order"] : []),
    ...(hidden.length > 0 ? [`${hidden.length} hidden`] : []),
    ...(opensWith.length > 0 ? [`${opensWith.length} with a model`] : []),
  ];
  return {
    text: parts.length > 0 ? parts.join(", ") : "As installed",
    detail: [
      ...(hidden.length > 0 ? [`Hidden: ${hidden.join(", ")}`] : []),
      ...opensWith.map(
        ([tabId, selection]) => `${tabId}: ${selection.model}${effortText(selection.options)}`,
      ),
    ].join(". "),
  };
}

function summarizeItem(settings: ServerSettings, item: CompareItem): CompareSummary {
  if (item.kind === "pickerTabs") return summarizePickerTabs(settings);
  const entries = readItem(settings, item);
  const detail = (entries ?? [])
    .map((entry) => `${entry.model}${effortText(entry.options)}`)
    .join(", ");
  if (entries === null) {
    return {
      text:
        item.kind === "favorites"
          ? "Not saved yet"
          : item.kind === "subscriptionSlider"
            ? "No slider of its own"
            : "Uses Favorites slider",
      detail,
    };
  }
  if (entries.length === 0) return { text: "None", detail };
  return {
    text:
      item.kind === "favorites"
        ? count(entries.length, "model", "models")
        : count(entries.length, "step", "steps"),
    detail,
  };
}

/** How a selected target's slider differs from the one shown: "uses the Favorites slider". */
function describeSliderDifference(
  theirs: { readonly steps: readonly ModelSelection[]; readonly source?: string } | null,
  shown: readonly ModelSelection[],
  withoutOwn = "uses the Favorites slider",
): string {
  if (theirs === null) return withoutOwn;
  if (theirs.steps.length === 0) return "has no steps";
  if (theirs.steps.length !== shown.length) {
    return `has ${count(theirs.steps.length, "step", "steps")}`;
  }
  if (!Equal.equals(theirs.steps, shown)) return "has different steps";
  return theirs.source === "environment" ? "uses its environment's slider" : "has its own copy";
}

interface MixedTarget {
  readonly label: string;
  readonly settings: Pick<ServerSettings, "favorites" | "effortSlider">;
}

type ResolvedSlider = { readonly steps: readonly ModelSelection[]; readonly source: string } | null;

/** "Showing LinkPro's list. RW has a different one. ...", or null when none differs from it. */
export function favoritesMixedNote(
  targets: readonly MixedTarget[],
  shown: MixedTarget | null,
): string | null {
  if (shown === null) return null;
  const labels = [
    ...new Set(
      targets
        .filter((target) => !Equal.equals(target.settings.favorites, shown.settings.favorites))
        .map((target) => target.label),
    ),
  ];
  if (labels.length === 0) return null;
  return `Showing ${shown.label}'s list. ${listLabels(labels)} ${labels.length === 1 ? "has" : "have"} a different one. Changing it here replaces theirs.`;
}

/**
 * "Showing LinkPro's OpenCode slider. Torrent uses the Favorites slider. ...", or null when none
 * differs. `provider` holds each target's resolved provider slider, in target order.
 */
export function sliderMixedNote(input: {
  readonly targets: readonly MixedTarget[];
  readonly shown: MixedTarget | null;
  readonly sliderLabel: string;
  readonly steps: readonly ModelSelection[];
  readonly provider?: {
    readonly sliders: readonly ResolvedSlider[];
    readonly shown: ResolvedSlider;
    /** Said of a target that keeps no slider for this tab. */
    readonly withoutOwn?: string;
  };
}): string | null {
  const { shown, provider } = input;
  if (shown === null) return null;
  const sentences = input.targets.flatMap((target, index) => {
    if (!provider) {
      return Equal.equals(target.settings.effortSlider, shown.settings.effortSlider)
        ? []
        : [
            `${target.label} ${describeSliderDifference({ steps: visibleSteps(target.settings.effortSlider) }, input.steps)}.`,
          ];
    }
    const slider = provider.sliders[index] ?? null;
    return slider?.source === provider.shown?.source &&
      Equal.equals(slider?.steps, provider.shown?.steps)
      ? []
      : [`${target.label} ${describeSliderDifference(slider, input.steps, provider.withoutOwn)}.`];
  });
  if (sentences.length === 0) return null;
  return `Showing ${shown.label}'s ${input.sliderLabel} slider. ${sentences.join(" ")} Saving applies this list to each selected environment.`;
}

function missingSupport(environment: CompareEnvironment, item: CompareItem): string | null {
  const { effortSlider, providerEffortSliders, modelPickerTabs } = environment.capabilities;
  if (item.kind === "favorites") return null;
  if (item.kind === "pickerTabs" || item.kind === "subscriptionSlider") {
    return modelPickerTabs === true
      ? null
      : `${environment.label} runs a version without model picker tab settings.`;
  }
  if (effortSlider !== true) return `${environment.label} runs a version without effort sliders.`;
  return item.kind === "providerSlider" && providerEffortSliders !== true
    ? `${environment.label} runs a version without provider sliders.`
    : null;
}

/** Why the source's value cannot be written to this destination, or null. */
export function copyBlockedReason(
  source: CompareEnvironment,
  destination: CompareEnvironment,
  item: CompareItem,
): string | null {
  if (item.kind === "favorites") {
    return source.settings.favorites === null
      ? `${source.label} has not saved its favorites yet.`
      : null;
  }
  // A source that never stored the list reads as an empty one, which is not what it "has".
  return missingSupport(destination, item) ?? missingSupport(source, item);
}

/** Favorites, picker tabs, the Favorites slider, then each slider one of them keeps for a tab. */
export function compareItems(environments: readonly CompareEnvironment[]): CompareItem[] {
  const drivers = new Set<ProviderDriverKind>();
  const tabIds = new Set<string>();
  for (const { settings } of environments) {
    for (const key of Object.keys(settings.providerEffortSliders ?? {})) {
      if (isProviderDriverKind(key)) drivers.add(key);
    }
    for (const tabId of Object.keys(settings.modelPickerTabs?.sliders ?? {})) tabIds.add(tabId);
  }
  const tabSliders = [
    ...[...drivers].map((driver): CompareItem => ({ kind: "providerSlider", driver })),
    ...[...tabIds].map((tabId): CompareItem => ({
      kind: "subscriptionSlider",
      tabId,
      label:
        environments.find(({ tabLabels }) => tabLabels?.has(tabId))?.tabLabels?.get(tabId) ?? tabId,
    })),
  ].toSorted((a, b) => compareItemLabel(a).localeCompare(compareItemLabel(b)));
  const arranged = environments.some(
    ({ settings }) =>
      !Equal.equals(readPickerTabs(settings), readPickerTabs(DEFAULT_SERVER_SETTINGS)),
  );
  return [
    { kind: "favorites" },
    ...(arranged ? [{ kind: "pickerTabs" } as const] : []),
    { kind: "effortSlider" },
    ...tabSliders,
  ];
}

export function compareWithSource(
  source: CompareEnvironment,
  others: readonly CompareEnvironment[],
): ItemComparison[] {
  return compareItems([source, ...others]).map((item) => {
    const differing: CompareRow[] = [];
    const same: CompareEnvironment[] = [];
    for (const other of others) {
      if (sameItem(source, other, item)) same.push(other);
      else
        differing.push({
          environment: other,
          summary: summarizeItem(other.settings, item),
          blockedReason: copyBlockedReason(source, other, item),
        });
    }
    return {
      item,
      label: compareItemLabel(item),
      source: summarizeItem(source.settings, item),
      differing,
      same,
    };
  });
}

/** "Torrent differs from LinkPro on OpenCode slider.", or null when every list matches. */
export function describeDifferences(
  source: CompareEnvironment,
  others: readonly CompareEnvironment[],
): string | null {
  const differing = compareWithSource(source, others).filter(
    (comparison) => comparison.differing.length > 0,
  );
  if (differing.length === 0) return null;
  const differingIds = new Set(
    differing.flatMap((comparison) =>
      comparison.differing.map((row) => row.environment.environmentId),
    ),
  );
  const environments = others
    .filter((other) => differingIds.has(other.environmentId))
    .map((other) => other.label);
  const items =
    differing.length <= 2
      ? listLabels(differing.map((comparison) => comparison.label))
      : `${differing.length} settings`;
  const verb = environments.length === 1 ? "differs" : "differ";
  return `${listLabels(environments, 2)} ${verb} from ${source.label} on ${items}.`;
}

interface ComparisonSet {
  readonly connected: readonly CompareEnvironment[];
  readonly offline: readonly { readonly environmentId: EnvironmentId; readonly label: string }[];
}

/**
 * Keeps a comparison to the environments Settings has selected. One environment has nothing to
 * compare with, so it is held against the one leading its group, else the default source. Groups
 * differ on purpose, so with nothing narrowed the other groups are left out.
 */
export function narrowComparison(
  all: ComparisonSet & { readonly defaultSource: CompareEnvironment | null },
  selection: {
    readonly ids: readonly EnvironmentId[];
    /** Settings has all environments selected rather than a choice of them. */
    readonly all: boolean;
  },
  groups: readonly EnvironmentGroup[] = [],
): ComparisonSet & { readonly defaultSource: CompareEnvironment | null } {
  type Named = { readonly environmentId: EnvironmentId };
  const groupOf = ({ environmentId }: Named) =>
    groups.find((group) => group.environmentIds.includes(environmentId)) ?? null;
  const sourceGroup = all.defaultSource && groupOf(all.defaultSource);
  const isSelected = (environment: Named) =>
    selection.ids.includes(environment.environmentId) &&
    (!selection.all || [null, sourceGroup].includes(groupOf(environment)));
  const selected = all.connected.filter(isSelected);
  const only = selection.ids.length === 1 ? selected[0] : undefined;
  const onlyGroup = only && groupOf(only);
  const reference = onlyGroup
    ? all.connected.find(({ environmentId }) => environmentId === onlyGroup.mainId)
    : all.defaultSource;
  const connected = only
    ? all.connected.filter((environment) => environment === only || environment === reference)
    : selected;
  return {
    connected,
    offline: all.offline.filter(isSelected),
    defaultSource:
      connected.find((environment) => environment === (only ? reference : all.defaultSource)) ??
      connected[0] ??
      null,
  };
}

/** Copies every default, and removes the ones only the destination has. */
function pickerTabsPatch(source: ServerSettings, destination: ServerSettings) {
  const { order, hidden, defaults } = readPickerTabs(source);
  const removed = Object.keys(readPickerTabs(destination).defaults)
    .filter((tabId) => !Object.hasOwn(defaults, tabId))
    .map((tabId) => [tabId, null] as const);
  return { order, hidden, defaults: { ...Object.fromEntries(removed), ...defaults } };
}

/**
 * Writes the source's lists to each destination, one write per destination, leaving out the
 * items that already match there and the ones that destination cannot store.
 */
export function planSettingsCopy(
  source: CompareEnvironment,
  destinations: readonly CompareEnvironment[],
  items: readonly CompareItem[],
) {
  const blocked: string[] = [];
  const others = destinations.filter(
    (destination) => destination.environmentId !== source.environmentId,
  );
  const serverWrites = others.flatMap((destination) => {
    const copied = items.filter((item) => {
      if (sameItem(source, destination, item)) return false;
      const reason = copyBlockedReason(source, destination, item);
      if (reason !== null) blocked.push(reason);
      return reason === null;
    });
    const providerEdits = copied.flatMap((item) => {
      if (item.kind !== "providerSlider") return [];
      const steps = providerSteps(source.settings, item.driver);
      return [{ driver: item.driver, steps: steps === null ? null : [...steps] }];
    });
    const tabSliders = copied.flatMap((item) => {
      if (item.kind !== "subscriptionSlider") return [];
      const steps = modelPickerTabSlider(source.settings, item.tabId);
      return [[item.tabId, steps === null ? null : [...steps]] as const];
    });
    const tabsPatch = {
      ...(copied.some((item) => item.kind === "pickerTabs")
        ? pickerTabsPatch(source.settings, destination.settings)
        : {}),
      ...(tabSliders.length > 0 ? { sliders: Object.fromEntries(tabSliders) } : {}),
    };
    const patch: ServerSettingsPatch = {
      ...(copied.some((item) => item.kind === "favorites")
        ? source.capabilities.effortSlider === true
          ? planFavoritesWrite({
              scope: "all",
              destination: { listOnServer: true, reorderSupported: true },
              list: source.settings.favorites ?? [],
              edit: { kind: "replace" },
            })
          : // Without options a favorite keeps the effort the destination has for it.
            { favorites: withoutEmptyOptions(source.settings.favorites ?? [], false) }
        : {}),
      ...(copied.some((item) => item.kind === "effortSlider")
        ? { effortSlider: [...visibleSteps(source.settings.effortSlider)] }
        : {}),
      ...(providerEdits.length > 0 ? { setProviderEffortSliders: providerEdits } : {}),
      ...(Object.keys(tabsPatch).length > 0 ? { setModelPickerTabs: tabsPatch } : {}),
    };
    if (copied.length === 0) return [];
    return [
      {
        environmentId: destination.environmentId,
        label: destination.label,
        serverVersion: destination.serverVersion,
        previous: destination.settings,
        patch,
      },
    ];
  });
  return {
    clientPatch: {},
    hasClientWrite: false,
    serverWrites,
    unavailableReason:
      serverWrites.length > 0 ? null : (blocked[0] ?? "These environments already match."),
  };
}

/**
 * The slider a tab shows on the source but not on the destination, which has none of its own:
 * the tab's provider slider, else the Favorites slider when neither keeps one for that tab.
 */
export function missingSliderItem(
  source: CompareEnvironment,
  destination: CompareEnvironment,
  driver: ProviderDriverKind | null,
): CompareItem | null {
  if (driver !== null && providerSteps(destination.settings, driver) !== null) return null;
  const sourceProviderSteps = driver === null ? null : providerSteps(source.settings, driver);
  const item: CompareItem =
    driver !== null && sourceProviderSteps !== null
      ? { kind: "providerSlider", driver }
      : { kind: "effortSlider" };
  const sourceSteps = sourceProviderSteps ?? visibleSteps(source.settings.effortSlider);
  if (sourceSteps.length < 2) return null;
  if (item.kind === "effortSlider" && visibleSteps(destination.settings.effortSlider).length >= 2) {
    return null;
  }
  return copyBlockedReason(source, destination, item) === null ? item : null;
}
