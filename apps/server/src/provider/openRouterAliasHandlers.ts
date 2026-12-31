import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  OpenRouterAliasesInput,
  OpenRouterAliasesResult,
  OpenRouterAliasRemoveInput,
  OpenRouterAliasSaveInput,
  OpenRouterHideModelsInput,
  OpenRouterRoutesInput,
  OpenRouterTurnOnInput,
} from "@t3tools/contracts/openRouterRoutes";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as OpenRouterModelHiding from "./OpenRouterModelHiding.ts";
import type * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

type OpenRouterAliases = NonNullable<ProviderInstance["openRouterAliases"]>;

const operation = "open-router-aliases";

/** The RPCs that read OpenRouter's routes, edit the names pinned to them, and hide its models. */
export const openRouterAliasHandlers = Effect.fnUntraced(function* (
  providerInstances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
) {
  const hiding = Option.getOrUndefined(
    yield* Effect.serviceOption(OpenRouterModelHiding.OpenRouterModelHiding),
  );

  /* Request instrumentation already owns the span; keep this helper in that context. */
  const withAliases = Effect.fnUntraced(function* <A>(
    instanceId: ProviderInstanceId,
    use: (aliases: OpenRouterAliases) => Effect.Effect<A, ProviderDriverError | ProviderSetupError>,
  ) {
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
      Effect.mapError((error) =>
        error._tag === "ProviderSetupError"
          ? error
          : new ProviderSetupError({ instanceId, operation, detail: error.detail, cause: error }),
      ),
    );
  });

  const hide = (instanceId: ProviderInstanceId, on: boolean) =>
    (hiding?.set(instanceId, on) ?? Effect.void).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderSetupError({
            instanceId,
            operation,
            detail: "Could not save which OpenRouter models are hidden.",
            cause,
          }),
      ),
    );
  const withHiding = <E>(
    instanceId: ProviderInstanceId,
    list: Effect.Effect<OpenRouterAliasesResult, E>,
  ) =>
    hiding === undefined
      ? list
      : Effect.zipWith(list, hiding.isOn(instanceId), (result, hidesModels) => ({
          ...result,
          hidesModels,
        }));

  return {
    [WS_METHODS.openRouterListRoutes]: (input: OpenRouterRoutesInput) =>
      withAliases(input.instanceId, (aliases) => aliases.routes(input.modelId)),
    [WS_METHODS.openRouterListAliases]: (input: OpenRouterAliasesInput) =>
      withAliases(input.instanceId, (aliases) => withHiding(input.instanceId, aliases.list)),
    [WS_METHODS.openRouterSaveAlias]: (input: OpenRouterAliasSaveInput) =>
      withAliases(input.instanceId, (aliases) => aliases.save(input)),
    [WS_METHODS.openRouterRemoveAlias]: (input: OpenRouterAliasRemoveInput) =>
      withAliases(input.instanceId, (aliases) =>
        withHiding(input.instanceId, aliases.remove(input.id)),
      ),
    [WS_METHODS.openRouterTurnOn]: (input: OpenRouterTurnOnInput) =>
      withAliases(input.instanceId, (aliases) =>
        // Hiding starts first, so the models never reach a picker.
        (input.hideModels === undefined
          ? Effect.void
          : hide(input.instanceId, input.hideModels)
        ).pipe(
          Effect.andThen(withHiding(input.instanceId, aliases.turnOn)),
          Effect.tap(() => hiding?.hideNew.pipe(Effect.ignore({ log: true })) ?? Effect.void),
        ),
      ),
    [WS_METHODS.openRouterHideModels]: (input: OpenRouterHideModelsInput) =>
      withAliases(input.instanceId, (aliases) =>
        hide(input.instanceId, input.hide).pipe(
          Effect.andThen(withHiding(input.instanceId, aliases.list)),
        ),
      ),
  };
});
