import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenRouterAlias } from "@t3tools/contracts/openRouterRoutes";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { openRouterEnvironment } from "~/state/openRouter";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

const NO_ALIASES: ReadonlyArray<OpenRouterAlias> = [];
const noConfigAtom = Atom.make(null);

/** Whether this instance is an OpenCode whose server can pin OpenRouter providers. */
export function useOpenRouterSupport(
  environmentId: EnvironmentId | null,
  driver: ProviderDriverKind | string | undefined,
): boolean {
  const config = useAtomValue(
    environmentId === null || driver !== "opencode"
      ? noConfigAtom
      : serverEnvironment.configValueAtom(environmentId),
  );
  return config?.environment.capabilities.openRouterAliases === true;
}

/** The model names in an OpenCode instance's config that are pinned to OpenRouter providers. */
export function useOpenRouterAliases(
  target: { readonly environmentId: EnvironmentId; readonly instanceId: ProviderInstanceId } | null,
) {
  const query = useEnvironmentQuery(
    target === null
      ? null
      : openRouterEnvironment.aliases({
          environmentId: target.environmentId,
          input: { instanceId: target.instanceId },
        }),
  );
  return {
    aliases: query.data?.aliases ?? NO_ALIASES,
    configPath: query.data?.configPath ?? null,
    turnedOff: query.data?.turnedOff ?? false,
    hidesModels: query.data?.hidesModels ?? null,
    loaded: query.data !== null,
    error: query.error,
    refresh: query.refresh,
  };
}
