import type { ServerProviderUsageBalance } from "@t3tools/contracts/providerUsageLimits";
import { ForwardCompatibleOptional } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import {
  readLimitsWithKeys,
  readSubscriptionKeys,
  SubscriptionKeyRejected,
} from "./subscriptionKeys.ts";
import type { SubscriptionLimits } from "./zaiUsageLimits.ts";

const API_ORIGIN = "https://api.unlid.ai";

const INTEGRATION_ID = "unlid";

// `balance_usd` decides support; the rest ride along when present and well-formed.
const MeResponse = Schema.Struct({
  name: ForwardCompatibleOptional(Schema.String),
  prefix: ForwardCompatibleOptional(Schema.String),
  balance_usd: Schema.Finite,
  held_usd: ForwardCompatibleOptional(Schema.Finite),
  month_spend_usd: ForwardCompatibleOptional(Schema.Finite),
});

/** What the Unlid probe adds to a subscription's limits: the prepaid balance. */
export type UnlidLimits = SubscriptionLimits & {
  readonly balance?: ServerProviderUsageBalance | undefined;
};

interface UnlidAccountInput {
  readonly enabled: boolean;
  readonly serverUrl: string;
  readonly environment: NodeJS.ProcessEnv;
}

/**
 * Unlid's prepaid balance for the account OpenCode is signed in to. It is never
 * a usage window: the balance is the whole story.
 *
 * External OpenCode servers own their credentials; never read the host's account for them.
 */
export const readUnlidUsageLimits = Effect.fn("readUnlidUsageLimits")(function* (
  input: UnlidAccountInput,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);

  const unsupported = (message?: string): UnlidLimits =>
    makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
      ...(message ? { message } : {}),
    });
  if (!input.enabled || input.serverUrl.trim()) return unsupported();

  const failed = "Unlid could not read the balance.";

  return yield* Effect.gen(function* () {
    const keys = yield* readSubscriptionKeys(
      input.environment,
      INTEGRATION_ID,
      input.environment.UNLID_API_KEY,
    ).pipe(Effect.timeout("5 seconds"));
    if (Option.isNone(keys)) return unsupported("No Unlid API key found.");

    const limits: UnlidLimits = yield* readLimitsWithKeys({
      integrationId: INTEGRATION_ID,
      keys: keys.value,
      checkedAt,
      failed,
      rejected: "Unlid rejected the key.",
      read: Effect.fn("readUnlidBalance")(function* (apiKey, credentialFingerprint) {
        const succeeded = (balance: ServerProviderUsageBalance): UnlidLimits => ({
          ...makeUsageLimits({ checkedAt, windows: [] }),
          credentialFingerprint,
          balance,
          externalUsage: { label: "Balance & billing", url: "https://unlid.ai/account/billing" },
        });
        const client = yield* HttpClient.HttpClient;
        const response = yield* client.execute(
          HttpClientRequest.get(`${API_ORIGIN}/v1/me`).pipe(HttpClientRequest.bearerToken(apiKey)),
        );
        // A valid key on an account that has not topped up yet; the body names nothing.
        if (response.status === 402) return succeeded({ balanceUsd: 0 });
        if (response.status === 401 || response.status === 403) {
          return yield* new SubscriptionKeyRejected();
        }
        const me = yield* HttpClientResponse.filterStatusOk(response).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(MeResponse)),
        );
        // The balance schema is non-negative; an overdraft clamps to empty rather than failing.
        return succeeded({
          balanceUsd: Math.max(0, me.balance_usd),
          ...(me.held_usd === undefined ? {} : { heldUsd: Math.max(0, me.held_usd) }),
          ...(me.month_spend_usd === undefined
            ? {}
            : { monthSpendUsd: Math.max(0, me.month_spend_usd) }),
        });
      }, Effect.timeout("5 seconds")),
    });
    return limits;
  }).pipe(
    Effect.orElseSucceed((): UnlidLimits =>
      makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: failed }),
    ),
  );
});
