import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import { useEnvironmentModelShortcuts } from "~/hooks/useModelShortcuts";
import {
  useEnvironmentModelPreferences,
  useUpdateEnvironmentModelPreferences,
} from "~/hooks/useSettings";
import type { ModelPickerSidebarTab } from "./ModelPickerSidebar";
import { modelPickerTabIdOfKey, savedTabDefault, tabDefaultPatch } from "./modelPickerTabs";

export interface ModelPickerTabDefaultAction {
  readonly tabLabel: string;
  /** The tab already opens with the selected model and effort. */
  readonly isDefault: boolean;
  readonly onToggle: () => void;
}

/**
 * Makes the composer's model and effort what a provider tab opens with, or stops that. Null
 * without a tab, without a single selection, or where the environment does not keep tabs.
 */
export function useModelPickerTabDefault(input: {
  readonly environmentId: EnvironmentId | null;
  readonly tab: ModelPickerSidebarTab | undefined;
  readonly selection: ModelSelection | null;
}): ModelPickerTabDefaultAction | null {
  const { environmentId, tab, selection } = input;
  const { settings, modelPickerTabsSupported } = useEnvironmentModelShortcuts(environmentId, null);
  const { providerModelPreferences } = useEnvironmentModelPreferences(environmentId);
  const save = useUpdateEnvironmentModelPreferences(environmentId);
  if (!tab || !selection || !modelPickerTabsSupported) return null;

  const tabId = modelPickerTabIdOfKey(tab.key);
  const saved = savedTabDefault(settings, providerModelPreferences, tabId);
  const options = selection.options ?? [];
  const isDefault =
    saved?.model === selection.model &&
    options.every((option) =>
      saved.options?.some((kept) => kept.id === option.id && kept.value === option.value),
    );
  return {
    tabLabel: tab.kind === "subProvider" ? tab.subProviderLabel : tab.entry.displayName,
    isDefault,
    onToggle: () =>
      void save(
        tabDefaultPatch(
          tabId,
          isDefault
            ? null
            : { model: selection.model, ...(options.length > 0 ? { options: [...options] } : {}) },
        ),
      ),
  };
}
