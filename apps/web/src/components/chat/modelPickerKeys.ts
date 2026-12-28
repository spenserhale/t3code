import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const MODEL_KEY_PREFIX = "model:";
const LEGACY_SECTION_KEY_PREFIX = "legacy-models:";
const SUB_PROVIDER_SECTION_KEY_PREFIX = "sub-provider:";
const SUB_PROVIDER_TAB_KEY_PREFIX = "sub-provider-tab:";

export function modelPickerModelKey(instanceId: ProviderInstanceId, slug: string): string {
  return `${MODEL_KEY_PREFIX}${instanceId.length}:${instanceId}${slug}`;
}

export function parseModelPickerModelKey(
  key: string,
): { instanceId: ProviderInstanceId; slug: string } | null {
  if (!key.startsWith(MODEL_KEY_PREFIX)) {
    return null;
  }
  const encoded = key.slice(MODEL_KEY_PREFIX.length);
  const separatorIndex = encoded.indexOf(":");
  if (separatorIndex === -1) {
    return null;
  }

  const instanceIdLengthText = encoded.slice(0, separatorIndex);
  if (!/^\d+$/.test(instanceIdLengthText)) {
    return null;
  }

  const instanceIdLength = Number(instanceIdLengthText);
  const value = encoded.slice(separatorIndex + 1);
  if (!Number.isSafeInteger(instanceIdLength) || instanceIdLength > value.length) {
    return null;
  }

  return {
    instanceId: value.slice(0, instanceIdLength) as ProviderInstanceId,
    slug: value.slice(instanceIdLength),
  };
}

export function modelPickerLegacySectionKey(tabKey: string): string {
  return `${LEGACY_SECTION_KEY_PREFIX}${tabKey}`;
}

export function parseModelPickerLegacySectionKey(key: string): string | null {
  return key.startsWith(LEGACY_SECTION_KEY_PREFIX)
    ? key.slice(LEGACY_SECTION_KEY_PREFIX.length)
    : null;
}

export function modelPickerSubProviderSectionKey(
  instanceId: ProviderInstanceId,
  subProvider: string,
): string {
  return `${SUB_PROVIDER_SECTION_KEY_PREFIX}${instanceId.length}:${instanceId}${subProvider}`;
}

export function modelPickerSubProviderTabKey(
  instanceId: ProviderInstanceId,
  subProviderKey: string,
): string {
  return `${SUB_PROVIDER_TAB_KEY_PREFIX}${instanceId.length}:${instanceId}${subProviderKey}`;
}

export function parseModelPickerSubProviderTabKey(
  key: string,
): { instanceId: ProviderInstanceId; subProviderKey: string } | null {
  if (!key.startsWith(SUB_PROVIDER_TAB_KEY_PREFIX)) {
    return null;
  }
  const encoded = key.slice(SUB_PROVIDER_TAB_KEY_PREFIX.length);
  const separatorIndex = encoded.indexOf(":");
  if (separatorIndex === -1) {
    return null;
  }

  const instanceIdLengthText = encoded.slice(0, separatorIndex);
  if (!/^\d+$/.test(instanceIdLengthText)) {
    return null;
  }

  const instanceIdLength = Number(instanceIdLengthText);
  const value = encoded.slice(separatorIndex + 1);
  if (!Number.isSafeInteger(instanceIdLength) || instanceIdLength > value.length) {
    return null;
  }

  return {
    instanceId: value.slice(0, instanceIdLength) as ProviderInstanceId,
    subProviderKey: value.slice(instanceIdLength),
  };
}

export function modelPickerTabInstanceId(tabKey: string): ProviderInstanceId | "favorites" {
  if (tabKey === "favorites") return "favorites";
  return parseModelPickerSubProviderTabKey(tabKey)?.instanceId ?? (tabKey as ProviderInstanceId);
}
