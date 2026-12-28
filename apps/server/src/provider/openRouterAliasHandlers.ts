import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  OpenRouterAliasesInput,
  OpenRouterAliasRemoveInput,
  OpenRouterAliasSaveInput,
  OpenRouterRoutesInput,
} from "@t3tools/contracts/openRouterRoutes";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import * as Effect from "effect/Effect";

import type * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

type OpenRouterAliases = NonNullable<ProviderInstance["openRouterAliases"]>;

/** The RPCs that read OpenRouter's routes and edit the model names pinned to them. */
export const openRouterAliasHandlers = (
  providerInstances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
) => {
  /* Request instrumentation already owns the span; keep this helper in that context. */
  const withAliases = Effect.fnUntraced(function* <A>(
    instanceId: ProviderInstanceId,
    use: (aliases: OpenRouterAliases) => Effect.Effect<A, ProviderDriverError>,
  ) {
    const operation = "open-router-aliases";
    const instance = yield* providerInstances.getInstance(instanceId);
    if (instance === undefined || !instance.enabled) {
      return yield* new ProviderSetupError({
        instanceId,
        operation,
        detail: instance ? "This provider is disabled." : "Provider instance not found.",
      });
    }
    if (instance.openRouterAliases === undefined) {
      return yield* new ProviderSetupError({
        instanceId,
        operation,
        detail: "This provider cannot pin OpenRouter providers.",
      });
    }
    return yield* use(instance.openRouterAliases).pipe(
      Effect.mapError(
        (error) =>
          new ProviderSetupError({ instanceId, operation, detail: error.detail, cause: error }),
      ),
    );
  });

  return {
    [WS_METHODS.openRouterListRoutes]: (input: OpenRouterRoutesInput) =>
      withAliases(input.instanceId, (aliases) => aliases.routes(input.modelId)),
    [WS_METHODS.openRouterListAliases]: (input: OpenRouterAliasesInput) =>
      withAliases(input.instanceId, (aliases) => aliases.list),
    [WS_METHODS.openRouterSaveAlias]: (input: OpenRouterAliasSaveInput) =>
      withAliases(input.instanceId, (aliases) => aliases.save(input)),
    [WS_METHODS.openRouterRemoveAlias]: (input: OpenRouterAliasRemoveInput) =>
      withAliases(input.instanceId, (aliases) => aliases.remove(input.id)),
    [WS_METHODS.openRouterTurnOn]: (input: OpenRouterAliasesInput) =>
      withAliases(input.instanceId, (aliases) => aliases.turnOn),
  };
};
