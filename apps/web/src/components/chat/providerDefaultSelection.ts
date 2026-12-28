import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderModelPreferences } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";

/**
 * The model a provider click should select. Switching onto a provider with a saved default
 * selects it. Staying on the current provider, opening Favorites, or a default that cannot be
 * picked leaves the composer alone.
 */
export function providerDefaultForSwitch(input: {
  readonly nextInstanceId: ProviderInstanceId | "favorites";
  readonly activeInstanceId: ProviderInstanceId;
  readonly preferences: typeof ProviderModelPreferences.Type | null | undefined;
  readonly isSelectable: (instanceId: ProviderInstanceId, model: string) => boolean;
}): ModelSelection | null {
  if (input.nextInstanceId === "favorites" || input.nextInstanceId === input.activeInstanceId) {
    return null;
  }
  const saved = input.preferences?.[input.nextInstanceId]?.defaultModelSelection;
  if (!saved || !input.isSelectable(input.nextInstanceId, saved.model)) return null;
  return createModelSelection(input.nextInstanceId, saved.model, saved.options);
}
