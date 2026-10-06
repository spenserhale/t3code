import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { workspaceUsage } from "@t3tools/provider-core/server/usageLimits";
import type * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as HttpClient from "effect/http/HttpClient";

import { readOllamaCloudUsageLimits } from "./ollamaCloudUsageLimits.ts";
import {
  combineUsageLimits,
  consumeZaiResetCredit,
  keepLastGoodUsageLimits,
  readZaiCodingPlanUsageLimits,
} from "./zaiUsageLimits.ts";

/**
 * Reads the subscriptions an OpenCode account can hold, OpenCode's own (`openCodeLimits`, Go or a
 * Console workspace), the Z.ai Coding Plan and Ollama Cloud, as the account's usage limits. Build
 * it once, with the provider: each subscription remembers its last good read between refreshes.
 */
export const makeSubscriptionUsageLimits = Effect.fn("makeSubscriptionUsageLimits")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly enabled: boolean;
    readonly serverUrl: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly openCodeLimits: Effect.Effect<ServerProviderUsageLimits>;
  }) {
    const services = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | HttpClient.HttpClient | Digest.Digest
    >();
    const readOpenCodeLimits = yield* keepLastGoodUsageLimits(input.openCodeLimits);
    const readZaiLimits = yield* keepLastGoodUsageLimits(readZaiCodingPlanUsageLimits(input));
    const readOllamaLimits = yield* keepLastGoodUsageLimits(readOllamaCloudUsageLimits(input));
    const usageLimits = Effect.all(
      {
        openCodeLimits: readOpenCodeLimits,
        zaiLimits: readZaiLimits,
        ollamaLimits: readOllamaLimits,
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.flatMap(({ openCodeLimits, zaiLimits, ollamaLimits }) =>
        combineUsageLimits([
          // Only the Go key reader names its credential, so a listed OpenCode subscription is Go.
          { id: "opencode-go", label: "OpenCode Go", limits: openCodeLimits },
          { id: "zai-coding-plan", label: "Z.ai", limits: zaiLimits },
          { id: "ollama-cloud", label: "Ollama Cloud", limits: ollamaLimits },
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
