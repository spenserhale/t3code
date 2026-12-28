import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

/** Rates and speeds move over hours; reopening the dialog soon after reads them once. */
const ROUTES_STALE_TIME_MS = 5 * 60_000;

/**
 * OpenRouter's routes for a model, and the model names pinned to some of them in an OpenCode
 * instance's config. Older servers lack the methods: use only where
 * `capabilities.openRouterAliases` is true.
 */
export function createOpenRouterEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const aliases = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:open-router:aliases",
    tag: WS_METHODS.openRouterListAliases,
  });
  // Both edits rewrite one config file, and each leaves the list out of date.
  const edit = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial" as const,
      key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
    },
    onSettled: (
      target: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly instanceId: ProviderInstanceId };
      },
      registry: { readonly refresh: (atom: ReturnType<typeof aliases>) => void },
    ) =>
      Effect.sync(() =>
        registry.refresh(
          aliases({
            environmentId: target.environmentId,
            input: { instanceId: target.input.instanceId },
          }),
        ),
      ),
  };
  return {
    routes: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-router:routes",
      tag: WS_METHODS.openRouterListRoutes,
      staleTimeMs: ROUTES_STALE_TIME_MS,
    }),
    aliases,
    saveAlias: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-router:save-alias",
      tag: WS_METHODS.openRouterSaveAlias,
      ...edit,
    }),
    turnOn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-router:turn-on",
      tag: WS_METHODS.openRouterTurnOn,
      ...edit,
    }),
    hideModels: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-router:hide-models",
      tag: WS_METHODS.openRouterHideModels,
      ...edit,
    }),
    removeAlias: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-router:remove-alias",
      tag: WS_METHODS.openRouterRemoveAlias,
      ...edit,
    }),
  };
}
