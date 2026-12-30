import { isProviderDriverKind, type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { parseModelPickerTabId } from "@t3tools/shared/modelPickerTabs";

/** A subscription's tab in the picker, as settings name it: `opencode/ollama-cloud`. */
export type SubscriptionTabId = `${string}/${string}`;

export function isSubscriptionTabId(value: unknown): value is SubscriptionTabId {
  if (typeof value !== "string" || !value.includes("/")) return false;
  const { instanceId, subscriptionKey } = parseModelPickerTabId(value);
  return isProviderDriverKind(instanceId) && Boolean(subscriptionKey);
}

/** What `effortSliderProvider` in the address may name: a provider, or one of its subscriptions. */
export function isEffortSliderTarget(
  value: unknown,
): value is ProviderDriverKind | SubscriptionTabId {
  return isProviderDriverKind(value) || isSubscriptionTabId(value);
}
