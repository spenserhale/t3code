import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  MAX_EFFORT_SLIDER_STEPS,
  type ModelPickerTabs,
  type ModelPickerTabsPatch,
  type ProviderDefaultModelSelection,
  type ServerSettings,
} from "@t3tools/contracts/settings";

/** How settings name a tab: a harness's own by its instance id, a subscription's behind a slash. */
export function modelPickerTabId(
  instanceId: ProviderInstanceId,
  subscriptionKey: string | null,
): string {
  return subscriptionKey === null ? instanceId : `${instanceId}/${subscriptionKey}`;
}

export function parseModelPickerTabId(tabId: string): {
  readonly instanceId: ProviderInstanceId;
  readonly subscriptionKey: string | null;
} {
  const slash = tabId.indexOf("/");
  return slash === -1
    ? { instanceId: tabId as ProviderInstanceId, subscriptionKey: null }
    : {
        instanceId: tabId.slice(0, slash) as ProviderInstanceId,
        subscriptionKey: tabId.slice(slash + 1),
      };
}

/** The saved order first, then every tab it does not name in the order given. */
export function orderModelPickerTabs<Tab>(
  tabs: ReadonlyArray<Tab>,
  tabIdOf: (tab: Tab) => string,
  order: ReadonlyArray<string> | undefined,
): ReadonlyArray<Tab> {
  if (!order?.length) return tabs;
  const rank = (tab: Tab) => {
    const index = order.indexOf(tabIdOf(tab));
    return index === -1 ? order.length : index;
  };
  return [...tabs].sort((left, right) => rank(left) - rank(right));
}

export function modelPickerTabDefault(
  settings: Pick<ServerSettings, "modelPickerTabs"> | null | undefined,
  tabId: string,
): ProviderDefaultModelSelection | null {
  const defaults = settings?.modelPickerTabs?.defaults;
  return defaults && Object.hasOwn(defaults, tabId) ? defaults[tabId]! : null;
}

/** The subscription's own slider. Null when it has none, so its harness's slider applies. */
export function modelPickerTabSlider(
  settings: Pick<ServerSettings, "modelPickerTabs"> | null | undefined,
  tabId: string,
): ReadonlyArray<ModelSelection> | null {
  const sliders = settings?.modelPickerTabs?.sliders;
  return sliders && Object.hasOwn(sliders, tabId)
    ? sliders[tabId]!.slice(0, MAX_EFFORT_SLIDER_STEPS)
    : null;
}

function patchEntries<Value>(
  current: Readonly<Record<string, Value>> | undefined,
  patch: Readonly<Record<string, Value | null>> | undefined,
): Readonly<Record<string, Value>> | undefined {
  if (patch === undefined) return current;
  const next = new Map(Object.entries(current ?? {}));
  for (const [tabId, value] of Object.entries(patch)) {
    if (value === null) next.delete(tabId);
    else next.set(tabId, value);
  }
  return Object.fromEntries(next);
}

/** Leaves out whatever ends up empty, so a cleared setting is stored like one never made. */
function compactModelPickerTabs(tabs: ModelPickerTabs): ModelPickerTabs | undefined {
  const { order, hidden, defaults, sliders } = tabs;
  const next: ModelPickerTabs = {
    ...(order?.length ? { order } : {}),
    ...(hidden?.length ? { hidden } : {}),
    ...(defaults && Object.keys(defaults).length > 0 ? { defaults } : {}),
    ...(sliders && Object.keys(sliders).length > 0 ? { sliders } : {}),
  };
  return Object.keys(next).length === 0 ? undefined : next;
}

export function patchModelPickerTabs(
  current: ModelPickerTabs | undefined,
  patch: ModelPickerTabsPatch,
): ModelPickerTabs | undefined {
  const order = patch.order === undefined ? current?.order : [...new Set(patch.order)];
  const hidden = patch.hidden === undefined ? current?.hidden : [...new Set(patch.hidden)];
  const defaults = patchEntries(
    current?.defaults,
    patch.defaults &&
      Object.fromEntries(
        Object.entries(patch.defaults).filter(
          ([tabId]) => parseModelPickerTabId(tabId).subscriptionKey !== null,
        ),
      ),
  );
  const sliders = patchEntries(current?.sliders, patch.sliders);
  return compactModelPickerTabs({
    ...(order ? { order } : {}),
    ...(hidden ? { hidden } : {}),
    ...(defaults ? { defaults } : {}),
    ...(sliders ? { sliders } : {}),
  });
}

/** Without anything that names the instance, for when it is removed. */
export function withoutModelPickerInstance(
  tabs: ModelPickerTabs | undefined,
  instanceId: ProviderInstanceId,
): ModelPickerTabs | undefined {
  if (tabs === undefined) return undefined;
  const kept = (tabId: string) => parseModelPickerTabId(tabId).instanceId !== instanceId;
  const keptEntries = <Value>(entries: Readonly<Record<string, Value>> | undefined) =>
    Object.fromEntries(Object.entries(entries ?? {}).filter(([tabId]) => kept(tabId)));
  return compactModelPickerTabs({
    order: tabs.order?.filter(kept) ?? [],
    hidden: tabs.hidden?.filter(kept) ?? [],
    defaults: keptEntries(tabs.defaults),
    sliders: keptEntries(tabs.sliders),
  });
}
