import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderDefaultModelSelection,
  ProviderModelPreferences,
} from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";

/**
 * The model a provider click should select. Switching onto a provider with a saved default
 * selects it, and so does switching between two subscriptions of one provider. Staying on the
 * current one, opening Favorites, or a default that cannot be picked leaves the composer alone.
 */
export function providerDefaultForSwitch(input: {
  readonly nextInstanceId: ProviderInstanceId | "favorites";
  readonly activeInstanceId: ProviderInstanceId;
  /** Set when the click was on one subscription's tab rather than the provider's own. */
  readonly subscription?: {
    readonly defaultSelection: ProviderDefaultModelSelection | null;
    readonly listsActiveModel: boolean;
  };
  readonly preferences: typeof ProviderModelPreferences.Type | null | undefined;
  readonly isSelectable: (instanceId: ProviderInstanceId, model: string) => boolean;
}): ModelSelection | null {
  const { nextInstanceId, subscription } = input;
  if (nextInstanceId === "favorites") return null;
  const stays = subscription?.listsActiveModel ?? nextInstanceId === input.activeInstanceId;
  if (stays) return null;
  const saved = [
    subscription?.defaultSelection,
    input.preferences?.[nextInstanceId]?.defaultModelSelection,
  ].find((candidate) => candidate != null && input.isSelectable(nextInstanceId, candidate.model));
  return saved ? createModelSelection(nextInstanceId, saved.model, saved.options) : null;
}
