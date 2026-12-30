import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ModelPickerTabs,
  ProviderDefaultModelSelection,
  ProviderModelPreferences,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  modelPickerTabDefault,
  modelPickerTabId,
  orderModelPickerTabs,
  parseModelPickerTabId,
} from "@t3tools/shared/modelPickerTabs";

import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { type ModelPickerSidebarTab, subProviderTabTitle } from "./ModelPickerSidebar";
import { modelPickerSubProviderTabKey, parseModelPickerSubProviderTabKey } from "./modelPickerKeys";
import {
  analyzeInstanceSubProviders,
  type InstanceSubProviderSummary,
  normalizeSubProviderKey,
} from "./modelPickerSubProviders";
import type { ModelEsque } from "./providerIconUtils";

/** The rail's own key for a tab, as settings name it. */
export function modelPickerTabIdOfKey(tabKey: string): string {
  const subscription = parseModelPickerSubProviderTabKey(tabKey);
  return subscription
    ? modelPickerTabId(subscription.instanceId, subscription.subProviderKey)
    : tabKey;
}

/** What a tab opens with. A provider's own tab keeps it with that provider's other preferences. */
export function savedTabDefault(
  settings: Pick<ServerSettings, "modelPickerTabs"> | null | undefined,
  preferences: typeof ProviderModelPreferences.Type | null | undefined,
  tabId: string,
): ProviderDefaultModelSelection | null {
  const { instanceId, subscriptionKey } = parseModelPickerTabId(tabId);
  return subscriptionKey === null
    ? (preferences?.[instanceId]?.defaultModelSelection ?? null)
    : modelPickerTabDefault(settings, tabId);
}

export function tabDefaultPatch(
  tabId: string,
  selection: ProviderDefaultModelSelection | null,
): ServerSettingsPatch {
  const { instanceId, subscriptionKey } = parseModelPickerTabId(tabId);
  return subscriptionKey === null
    ? { setProviderDefaultModel: { provider: instanceId, selection } }
    : { setModelPickerTabs: { defaults: { [tabId]: selection } } };
}

export function splitSummary(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
): InstanceSubProviderSummary {
  return analyzeInstanceSubProviders({
    models: options,
    instanceDisplayName: entry.displayName,
    declaredSubProviders: entry.snapshot.subProviders,
  });
}

/** What each subscription tab is called, by tab id. */
export function subscriptionTabLabels(
  providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "displayName" | "models">
  >,
): ReadonlyMap<string, string> {
  return new Map(
    providers.flatMap((provider) =>
      provider.models.flatMap(({ subProvider }): [string, string][] =>
        subProvider
          ? [
              [
                modelPickerTabId(provider.instanceId, normalizeSubProviderKey(subProvider)),
                subProviderTabTitle(
                  subProvider,
                  provider.displayName ??
                    PROVIDER_DISPLAY_NAMES[provider.driver] ??
                    provider.instanceId,
                ),
              ],
            ]
          : [],
      ),
    ),
  );
}

/** Every tab the rail can show, in stock order: a provider's own, then one per subscription. */
export function stockModelPickerTabs(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  splitSummaryOf: (entry: ProviderInstanceEntry) => InstanceSubProviderSummary | undefined,
): ReadonlyArray<ModelPickerSidebarTab> {
  return entries.flatMap((entry): ModelPickerSidebarTab[] => {
    const unavailableByName = new Map(
      (entry.snapshot.subProviders ?? []).map((sp) => [sp.name, sp.unavailableReason] as const),
    );
    return [
      { kind: "instance", key: entry.instanceId, entry },
      ...(splitSummaryOf(entry)?.subProviders ?? []).map((subProvider): ModelPickerSidebarTab => {
        const unavailableReason = unavailableByName.get(subProvider.label);
        return {
          kind: "subProvider",
          key: modelPickerSubProviderTabKey(entry.instanceId, subProvider.key),
          entry,
          subProviderKey: subProvider.key,
          subProviderLabel: subProvider.label,
          ...(unavailableReason !== undefined ? { unavailableReason } : {}),
        };
      }),
    ];
  });
}

const reportsSubscriptions = (entry: ProviderInstanceEntry) =>
  Boolean(entry.snapshot.subProviders?.length) || entry.models.some((model) => model.subProvider);

/**
 * The rail in the saved order without its hidden tabs. A provider that has subscriptions but shows
 * no tab for them keeps its own, hidden or not: hiding it means "I use the tabs beside it".
 */
export function arrangeModelPickerTabs(
  tabs: ReadonlyArray<ModelPickerSidebarTab>,
  arrangement: Pick<ModelPickerTabs, "order" | "hidden"> | undefined,
  lockedOutInstanceIds: ReadonlySet<ProviderInstanceId> | undefined,
): ReadonlyArray<ModelPickerSidebarTab> {
  if (!arrangement?.order?.length && !arrangement?.hidden?.length) return tabs;
  const hidden = new Set(arrangement.hidden);
  const splitInstanceIds = new Set(
    tabs.flatMap((tab) => (tab.kind === "subProvider" ? [tab.entry.instanceId] : [])),
  );
  const shown = tabs.filter(
    (tab) =>
      !hidden.has(modelPickerTabIdOfKey(tab.key)) ||
      (tab.kind === "instance" &&
        !splitInstanceIds.has(tab.entry.instanceId) &&
        reportsSubscriptions(tab.entry)),
  );
  const ordered = orderModelPickerTabs(
    shown,
    (tab) => modelPickerTabIdOfKey(tab.key),
    arrangement.order,
  );
  if (!lockedOutInstanceIds?.size) return ordered;
  const lockedOut = (tab: ModelPickerSidebarTab) => lockedOutInstanceIds.has(tab.entry.instanceId);
  return [...ordered.filter((tab) => !lockedOut(tab)), ...ordered.filter(lockedOut)];
}

/**
 * The subscription tab a picker opens on when the provider's own tab, where it otherwise opens, is
 * hidden. Null keeps the provider's own list.
 */
export function openingSubscriptionTabKey(input: {
  readonly entry: ProviderInstanceEntry | undefined;
  readonly options: ReadonlyArray<ModelEsque>;
  readonly model: string;
  readonly hidden: ReadonlyArray<string> | undefined;
}): string | null {
  const { entry, hidden } = input;
  if (!entry || !hidden?.includes(entry.instanceId) || !isProviderInstancePickerReady(entry)) {
    return null;
  }
  const summary = splitSummary(entry, input.options);
  const key = summary.isMultiSubProvider ? summary.bySlug.get(input.model)?.key : undefined;
  if (key === undefined || hidden.includes(modelPickerTabId(entry.instanceId, key))) return null;
  return modelPickerSubProviderTabKey(entry.instanceId, key);
}

/** One subscription's models with the provider that runs them, for a picker that offers no others. */
export function narrowToSubscription(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
  subscriptionKey: string,
): { readonly entry: ProviderInstanceEntry; readonly options: ReadonlyArray<ModelEsque> } {
  const { bySlug } = splitSummary(entry, options);
  // Declared providers would give the narrowed picker empty tabs for the rest.
  const { subProviders: _declared, ...snapshot } = entry.snapshot;
  return {
    entry: { ...entry, snapshot },
    options: options.filter((option) => bySlug.get(option.slug)?.key === subscriptionKey),
  };
}

/** Moves a tab, keeping saved tabs that have no row now, such as a signed-out subscription's. */
export function moveTabId(
  shownIds: ReadonlyArray<string>,
  savedOrder: ReadonlyArray<string> | undefined,
  from: number,
  to: number,
): ReadonlyArray<string> {
  const next = [...shownIds];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return savedOrder ?? shownIds;
  next.splice(to, 0, moved);
  return [...next, ...(savedOrder ?? []).filter((tabId) => !next.includes(tabId))];
}
