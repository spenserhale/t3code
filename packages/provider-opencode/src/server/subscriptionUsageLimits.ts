import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { workspaceUsage } from "@t3tools/provider-core/server/usageLimits";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import * as Clock from "effect/Clock";
import type * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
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

export const DEFAULT_OPENCODE_SUBSCRIPTION_REFRESH_INTERVAL = Duration.minutes(15);
// Just under 15 minutes, because a 15 minute timer can fire slightly early.
const IDLE_WORKSPACE_READ_SPACING_MS = Duration.toMillis("14.5 minutes");

/**
 * Interval for periodic OpenCode subscription usage refreshes: 15 minutes by default, or the
 * configured `providerHealthRefreshInterval` when customized in Settings.
 */
export function resolveOpenCodeSubscriptionRefreshInterval(settings: ServerSettings): {
  readonly interval: Duration.Duration;
  readonly customized: boolean;
} {
  const resolved = resolveServerBackgroundActivitySettings(settings);
  const customized =
    Duration.toMillis(resolved.providerHealthRefreshInterval) !==
      Duration.toMillis(DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL) ||
    (settings.backgroundActivity.profile === "custom" &&
      settings.backgroundActivity.overrides.providerHealthRefreshInterval !== undefined);
  return {
    interval: customized
      ? resolved.providerHealthRefreshInterval
      : DEFAULT_OPENCODE_SUBSCRIPTION_REFRESH_INTERVAL,
    customized,
  };
}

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
    /** OpenCode's own probe without starting a managed server, used on periodic refreshes while idle. */
    readonly httpOnlyOpenCodeLimits?: Effect.Effect<ServerProviderUsageLimits> | undefined;
    /** Rereads a Console workspace while idle. Starts a process, so it runs at most every 15 minutes. */
    readonly idleWorkspaceLimits?: Effect.Effect<ServerProviderUsageLimits | undefined> | undefined;
    readonly trackOpenRouterFreeLimits?: Effect.Effect<boolean> | undefined;
  }) {
    const services = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | HttpClient.HttpClient | Digest.Digest
    >();
    const lastOpenCodeRef = yield* Ref.make<ServerProviderUsageLimits | undefined>(undefined);
    const readOpenCodeLimits = (yield* keepLastGoodUsageLimits(input.openCodeLimits)).pipe(
      Effect.tap((limits) => Ref.set(lastOpenCodeRef, limits)),
    );
    const readHttpOnlyOpenCodeLimits = (yield* keepLastGoodUsageLimits(
      input.httpOnlyOpenCodeLimits ?? input.openCodeLimits,
    )).pipe(Effect.tap((limits) => Ref.set(lastOpenCodeRef, limits)));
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
    const readAllWithOpenCode = (openCodeProbe: Effect.Effect<ServerProviderUsageLimits>) =>
      Effect.all(
        {
          openCodeLimits: openCodeProbe,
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
    const usageLimits = readAllWithOpenCode(readOpenCodeLimits);
    let idleWorkspaceReadAt: number | undefined;
    const rereadIdleWorkspace = Effect.fn("rereadIdleWorkspace")(function* (
      last: ServerProviderUsageLimits,
    ) {
      if (input.idleWorkspaceLimits === undefined || last.windows.length === 0) return last;
      const now = yield* Clock.currentTimeMillis;
      if (
        idleWorkspaceReadAt !== undefined &&
        now >= idleWorkspaceReadAt &&
        now - idleWorkspaceReadAt < IDLE_WORKSPACE_READ_SPACING_MS
      )
        return last;
      idleWorkspaceReadAt = now;
      const next = yield* input.idleWorkspaceLimits;
      // A failed read, or a Console sign-out, is left for the next full check to report.
      if (!next?.windows.length || !next.credentialFingerprint?.startsWith("workspace:"))
        return last;
      yield* Ref.set(lastOpenCodeRef, next);
      return next;
    });
    // Rereads the HTTP-only subscriptions (Z.ai, Ollama, Unlid, OpenRouter, Copilot, a Go key) as
    // often as asked, and a Console workspace, which only OpenCode itself can read, less often.
    const idleUsageLimits = readAllWithOpenCode(
      Ref.get(lastOpenCodeRef).pipe(
        Effect.flatMap((last) => {
          if (last?.credentialFingerprint?.startsWith("workspace:"))
            return rereadIdleWorkspace(last);
          const fallbackWorkspace = last ? workspaceUsage.get(last) : undefined;
          return fallbackWorkspace
            ? readHttpOnlyOpenCodeLimits.pipe(
                Effect.tap((next) =>
                  Effect.sync(() => {
                    if (next !== fallbackWorkspace) workspaceUsage.set(next, fallbackWorkspace);
                  }),
                ),
              )
            : readHttpOnlyOpenCodeLimits;
        }),
      ),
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

    return { usageLimits, idleUsageLimits, consumeResetCredit };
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
