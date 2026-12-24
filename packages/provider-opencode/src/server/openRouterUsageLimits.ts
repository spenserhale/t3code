import {
  OpenRouterKeyRejected,
  readOpenRouterUsageLimits,
  type OpenRouterUsageLimits,
} from "@t3tools/provider-core/server/openRouterUsageLimits";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  readLimitsWithKeys,
  readSubscriptionKeys,
  SubscriptionKeyRejected,
} from "./subscriptionKeys.ts";

const INTEGRATION_ID = "openrouter";
const isOpenRouterKeyRejected = Schema.is(OpenRouterKeyRejected);

interface OpenCodeOpenRouterAccountInput {
  readonly enabled: boolean;
  readonly serverUrl: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly includeFreeDaily?: Effect.Effect<boolean> | undefined;
}

/**
 * OpenRouter key budgets, free-model daily request quotas, and account balance for the key
 * OpenCode uses. External OpenCode servers own their credentials; never read the host's key.
 */
export const readOpenCodeOpenRouterUsageLimits = Effect.fn("readOpenCodeOpenRouterUsageLimits")(
  function* (input: OpenCodeOpenRouterAccountInput) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const unsupported: OpenRouterUsageLimits = makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
    });
    if (!input.enabled || input.serverUrl.trim()) return unsupported;

    const failed = "OpenRouter could not read usage.";

    return yield* Effect.gen(function* () {
      const keys = yield* readSubscriptionKeys(
        input.environment,
        INTEGRATION_ID,
        input.environment.OPENROUTER_API_KEY,
      ).pipe(Effect.timeout("5 seconds"));
      if (Option.isNone(keys)) return unsupported;

      const includeFreeDaily = yield* input.includeFreeDaily ?? Effect.succeed(false);

      const limits: OpenRouterUsageLimits = yield* readLimitsWithKeys({
        integrationId: INTEGRATION_ID,
        keys: keys.value,
        checkedAt,
        failed,
        rejected: "OpenRouter rejected the API key OpenCode uses.",
        read: Effect.fn("readOpenCodeOpenRouterLimits")(function* (apiKey, credentialFingerprint) {
          return yield* readOpenRouterUsageLimits({
            apiKey,
            credentialFingerprint,
            checkedAt,
            providerIds: [INTEGRATION_ID],
            includeFreeDaily,
          }).pipe(Effect.catchIf(isOpenRouterKeyRejected, () => new SubscriptionKeyRejected()));
        }, Effect.timeout("5 seconds")),
      });
      return limits;
    }).pipe(
      Effect.orElseSucceed((): OpenRouterUsageLimits =>
        makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: failed }),
      ),
    );
  },
);
