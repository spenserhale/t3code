import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { workspaceUsage } from "@t3tools/provider-core/server/usageLimits";
import type * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as HttpClient from "effect/http/HttpClient";

import { makeOpenCodeGitHubCopilotUsageLimits } from "./githubCopilotUsageLimits.ts";
import { makeOllamaCloudUsageLimits } from "./ollamaCloudUsageLimits.ts";
import { readOpenCodeOpenRouterUsageLimits } from "./openRouterUsageLimits.ts";
import { readUnlidUsageLimits } from "./unlidUsageLimits.ts";
import {
  combineUsageLimits,
  consumeZaiResetCredit,
  keepLastGoodUsageLimits,
  readZaiCodingPlanUsageLimits,
} from "./zaiUsageLimits.ts";

/**
 * Reads the subscriptions an OpenCode account can hold, OpenCode's own (`openCodeLimits`, Go or a
 * Console workspace), the Z.ai Coding Plan, Ollama Cloud and Unlid's prepaid balance, as the
 * account's usage limits. Build it once, with the provider: each subscription remembers its last
 * good read between refreshes.
 */
export const makeSubscriptionUsageLimits = Effect.fn("makeSubscriptionUsageLimits")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly enabled: boolean;
    readonly serverUrl: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly openCodeLimits: Effect.Effect<ServerProviderUsageLimits>;
    readonly trackOpenRouterFreeLimits?: Effect.Effect<boolean> | undefined;
  }) {
    const services = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | HttpClient.HttpClient | Digest.Digest
    >();
    const readOpenCodeLimits = yield* keepLastGoodUsageLimits(input.openCodeLimits);
    const readZaiLimits = yield* keepLastGoodUsageLimits(readZaiCodingPlanUsageLimits(input));
    const readOllamaLimits = yield* keepLastGoodUsageLimits(
      yield* makeOllamaCloudUsageLimits(input),
    );
    const readUnlidLimits = yield* keepLastGoodUsageLimits(readUnlidUsageLimits(input));
    const readOpenRouterLimits = yield* keepLastGoodUsageLimits(
      readOpenCodeOpenRouterUsageLimits({
        enabled: input.enabled,
        serverUrl: input.serverUrl,
        environment: input.environment,
        ...(input.trackOpenRouterFreeLimits
          ? { includeFreeDaily: input.trackOpenRouterFreeLimits }
          : {}),
      }),
    );
    const readCopilotLimits = yield* keepLastGoodUsageLimits(
      yield* makeOpenCodeGitHubCopilotUsageLimits({ ...input, integrationId: "github-copilot" }),
    );
    const readCopilotEnterpriseLimits = yield* keepLastGoodUsageLimits(
      yield* makeOpenCodeGitHubCopilotUsageLimits({
        ...input,
        integrationId: "github-copilot-enterprise",
      }),
    );
    const usageLimits = Effect.all(
      {
        openCodeLimits: readOpenCodeLimits,
        zaiLimits: readZaiLimits,
        ollamaLimits: readOllamaLimits,
        unlidLimits: readUnlidLimits,
        openRouterLimits: readOpenRouterLimits,
        copilotLimits: readCopilotLimits,
        copilotEnterpriseLimits: readCopilotEnterpriseLimits,
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.flatMap(
        ({
          openCodeLimits,
          zaiLimits,
          ollamaLimits,
          unlidLimits,
          openRouterLimits,
          copilotLimits,
          copilotEnterpriseLimits,
        }) =>
          combineUsageLimits([
            openCodeSubscription(openCodeLimits),
            { id: "zai-coding-plan", label: "Z.ai", limits: zaiLimits },
            { id: "ollama-cloud", label: "Ollama Cloud", limits: ollamaLimits },
            { id: "unlid", label: "Unlid", limits: unlidLimits },
            { id: "openrouter", label: "OpenRouter", limits: openRouterLimits },
            { id: "github-copilot", label: "GitHub Copilot", limits: copilotLimits },
            {
              id: "github-copilot-enterprise",
              label: "GitHub Copilot Enterprise",
              limits: copilotEnterpriseLimits,
            },
          ]).pipe(Effect.tap((combined) => keepWorkspaceUsage(combined, openCodeLimits))),
      ),
      Effect.provide(services),
    );

    // Z.ai is the only OpenCode subscription that banks quota resets. `refreshSnapshot` runs after
    // a reset, because the windows just changed.
    const consumeResetCredit = (refreshSnapshot: Effect.Effect<unknown>) => () =>
      consumeZaiResetCredit(input).pipe(
        Effect.provide(services),
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: input.driver,
              instanceId: input.instanceId,
              detail:
                cause._tag === "ZaiResetRejected"
                  ? cause.message
                  : "Z.ai could not redeem the quota reset.",
              cause,
            }),
        ),
        Effect.tap((outcome) => (outcome === "reset" ? refreshSnapshot : Effect.void)),
      );

    return { usageLimits, consumeResetCredit };
  },
);

/**
 * OpenCode's own subscription is the plan its windows read: Go, from a Go key or a Console
 * workspace that has it, else the workspace's spend limits alone. Only accounts on one plan
 * share a window's columns, so a workspace without Go must not be listed as Go.
 */
export function openCodeSubscription(limits: ServerProviderUsageLimits) {
  // Keep existing subscription group keys when the server reports upstream's workspace fingerprint.
  if (limits.credentialFingerprint?.startsWith("workspace:")) {
    limits = { ...limits, credentialFingerprint: `opencode-${limits.credentialFingerprint}` };
  }
  return limits.windows.some((window) => window.id.startsWith("go_"))
    ? { id: "opencode-go", label: "OpenCode Go", limits }
    : { id: "opencode-console", label: "OpenCode Console", limits };
}

/**
 * Delegate launches lift a Console budget's hold when the workspace that listed it stops doing so,
 * and know a workspace by its own fingerprint, which the combined limits do not carry.
 */
function keepWorkspaceUsage(
  combined: ServerProviderUsageLimits,
  openCodeLimits: ServerProviderUsageLimits,
) {
  return Effect.sync(() => {
    const workspace = openCodeLimits.credentialFingerprint?.startsWith("workspace:")
      ? openCodeLimits
      : workspaceUsage.get(openCodeLimits);
    if (workspace && combined !== workspace) workspaceUsage.set(combined, workspace);
  });
}
