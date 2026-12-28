import { openRouterModelId } from "@t3tools/client-runtime/open-router-routes";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import type { OpenRouterRoutesTarget } from "./OpenRouterRoutesDialog";
import { useOpenRouterAliases, useOpenRouterSupport } from "./useOpenRouterAliases";

/** Under the model list: which OpenRouter providers the current model may use, and a way to choose. */
export function OpenRouterPickerControl({
  environmentId,
  entry,
  model,
  onOpen,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly entry: ProviderInstanceEntry | null;
  readonly model: string;
  readonly onOpen: (target: OpenRouterRoutesTarget) => void;
}) {
  const gt = useGT();
  const supported = useOpenRouterSupport(environmentId, entry?.driverKind);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const modelId = openRouterModelId(model);
  const target =
    supported && canManage && environmentId !== null && entry !== null && modelId !== null
      ? { environmentId, instanceId: entry.instanceId }
      : null;
  const { aliases, loaded } = useOpenRouterAliases(target);
  // An OpenCode whose config cannot be edited here answers with an error, which Settings explains.
  if (target === null || modelId === null || !loaded) return null;
  const alias = aliases.find((candidate) => candidate.id === modelId) ?? null;
  return (
    <div className="flex items-center justify-between gap-4 border-t px-3 py-2">
      <span className="min-w-0 truncate text-xs text-muted-foreground">
        {alias === null
          ? gt`OpenRouter picks the provider`
          : gt`Only uses ${{ providers: alias.routes.join(", ") }}`}
      </span>
      <Button size="xs" variant="outline" onClick={() => onOpen({ modelId, alias })}>
        {alias === null ? <T>Pin providers</T> : <T>Edit providers</T>}
      </Button>
    </div>
  );
}
