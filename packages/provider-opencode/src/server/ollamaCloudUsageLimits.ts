import {
  ForwardCompatibleArray,
  ForwardCompatibleOptional,
} from "@t3tools/contracts/baseSchemas";
import type {
  ServerProviderUsageCredit,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import {
  OLLAMA_CLOUD_PROVIDER_ID,
  OllamaCloudValuation,
  type OllamaCloudModelUsage,
  type OllamaCloudValueInput,
} from "./ollamaCloudMarket.ts";
import { makeSingleFlight, ReadFailed, retryDelayMs } from "./ollamaCloudThrottle.ts";
import {
  readLimitsWithKeys,
  readSubscriptionKeys,
  SubscriptionKeyRejected,
} from "./subscriptionKeys.ts";
import type { SubscriptionLimits } from "./zaiUsageLimits.ts";

const API_ORIGIN = "https://ollama.com";

/** Ollama allows 10 requests a minute across every device, and usage lags anyway. */
const USAGE_CACHE_MS = 10 * 60_000;

const INTEGRATION_ID = "ollama-cloud";

// Each field decodes on its own: one that is missing or odd leaves its part out instead of
// failing the whole read.
const number = ForwardCompatibleOptional(Schema.Finite);

const LegacyLimit = Schema.Struct({
  remaining_percent: Schema.Finite,
  resets_at: ForwardCompatibleOptional(Schema.String),
});

/** Plans on a monthly credit pool report `balance_usd`; older ones report `session` and `weekly`. */
const BalanceResponse = Schema.Struct({
  included: Schema.Struct({
    balance_usd: number,
    allowance_usd: number,
    period: ForwardCompatibleOptional(Schema.Struct({ from: Schema.String, until: Schema.String })),
    session: ForwardCompatibleOptional(LegacyLimit),
    weekly: ForwardCompatibleOptional(LegacyLimit),
  }),
  purchased: ForwardCompatibleOptional(Schema.Struct({ balance_usd: number })),
});

const UsageGroup = Schema.Struct({
  model: Schema.String,
  usage_usd: number,
  input_tokens: number,
  cached_input_tokens: number,
  output_tokens: number,
});
const UsageBucket = Schema.Struct({
  from: Schema.String,
  until: Schema.String,
  groups: ForwardCompatibleOptional(ForwardCompatibleArray(UsageGroup)),
  remainder: ForwardCompatibleOptional(Schema.Struct({ usage_usd: number })),
});
const UsageResponse = Schema.Struct({ buckets: ForwardCompatibleArray(UsageBucket) });
type UsageBuckets = typeof UsageResponse.Type.buckets;

// A used-up plan holds back Ollama's own models, no other OpenCode provider's.
const providerIds = [OLLAMA_CLOUD_PROVIDER_ID] as const;

const CREDIT_WINDOW = {
  id: "ollama_monthly",
  kind: "monthly",
  label: "Ollama · Monthly credit",
  providerIds,
} as const;

const LEGACY_WINDOWS = [
  {
    key: "session",
    id: "ollama_session",
    kind: "session",
    label: "Ollama · Session",
    providerIds,
    windowDurationMins: 5 * 60,
  },
  {
    key: "weekly",
    id: "ollama_weekly",
    kind: "weekly",
    label: "Ollama · Weekly",
    providerIds,
    windowDurationMins: 7 * 24 * 60,
  },
] as const;

/**
 * The plans, by the size of the credit pool they include and what that costs for a period. The
 * balance does not say whose a pool is, so only the sizes of the personal plans are taken as one
 * person's.
 */
const PLANS: ReadonlyMap<number, { readonly priceUsd: number; readonly personal?: true }> = new Map(
  [
    [60, { priceUsd: 20, personal: true }],
    [300, { priceUsd: 100, personal: true }],
    [1000, { priceUsd: 500 }],
  ],
);

/** Two decimals keep float noise (27.500000000000004) off the wire. */
const toPercent = (value: number) => clampPercent(Math.round(value * 100) / 100);

interface Hold {
  readonly fingerprint: string;
  readonly untilMs: number;
}

const holdsOff = (hold: Hold | undefined, fingerprint: string, nowMs: number) =>
  hold?.fingerprint === fingerprint && hold.untilMs > nowMs;

interface BalanceReading {
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly pool: CreditPool | undefined;
  readonly purchasedUsd: number;
}

interface CreditPool {
  readonly allowanceUsd: number;
  readonly balanceUsd: number;
  readonly periodStart: DateTime.Utc;
  readonly periodEnd: DateTime.Utc;
}

/** The windows a balance describes, and its credit pool when the period is readable. */
function readIncluded(included: typeof BalanceResponse.Type.included): {
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly pool: CreditPool | undefined;
} {
  const { allowance_usd: allowance, balance_usd: balance } = included;
  if (allowance !== undefined && allowance > 0 && balance !== undefined) {
    const used = Math.min(allowance, Math.max(0, allowance - balance));
    const start = included.period ? DateTime.make(included.period.from) : Option.none();
    const end = included.period ? DateTime.make(included.period.until) : Option.none();
    const period =
      Option.isSome(start) &&
      Option.isSome(end) &&
      end.value.epochMilliseconds > start.value.epochMilliseconds
        ? { start: start.value, end: end.value }
        : undefined;
    return {
      windows: [
        {
          ...CREDIT_WINDOW,
          usedPercent: toPercent((used / allowance) * 100),
          ...(period
            ? {
                resetsAt: DateTime.formatIso(period.end),
                windowDurationMins: Math.round(
                  (period.end.epochMilliseconds - period.start.epochMilliseconds) / 60_000,
                ),
              }
            : {}),
        },
      ],
      pool: period
        ? {
            allowanceUsd: allowance,
            balanceUsd: Math.max(0, balance),
            periodStart: period.start,
            periodEnd: period.end,
          }
        : undefined,
    };
  }
  return {
    windows: LEGACY_WINDOWS.flatMap(({ key, ...window }): ServerProviderUsageWindow[] => {
      const limit = included[key];
      if (limit === undefined) return [];
      const resetsAt =
        limit.resets_at === undefined ? Option.none() : DateTime.make(limit.resets_at);
      return [
        {
          ...window,
          usedPercent: toPercent(100 - limit.remaining_percent),
          ...(Option.isSome(resetsAt) ? { resetsAt: DateTime.formatIso(resetsAt.value) } : {}),
        },
      ];
    }),
    pool: undefined,
  };
}

/**
 * Usage of the days the period holds whole. The day it began in also holds usage from before,
 * which a day bucket cannot split, so it is left out.
 */
function periodUsage(
  buckets: UsageBuckets,
  period: { readonly start: DateTime.Utc; readonly end: DateTime.Utc },
): Pick<OllamaCloudValueInput, "models" | "remainderUsageUsd"> {
  const models = new Map<string, OllamaCloudModelUsage>();
  let remainderUsageUsd = 0;
  for (const bucket of buckets) {
    const from = DateTime.make(bucket.from);
    if (
      Option.isNone(from) ||
      from.value.epochMilliseconds < period.start.epochMilliseconds ||
      from.value.epochMilliseconds >= period.end.epochMilliseconds
    ) {
      continue;
    }
    remainderUsageUsd += bucket.remainder?.usage_usd ?? 0;
    for (const group of bucket.groups ?? []) {
      const previous = models.get(group.model);
      models.set(group.model, {
        model: group.model,
        usageUsd: (previous?.usageUsd ?? 0) + (group.usage_usd ?? 0),
        inputTokens: (previous?.inputTokens ?? 0) + (group.input_tokens ?? 0),
        cachedInputTokens: (previous?.cachedInputTokens ?? 0) + (group.cached_input_tokens ?? 0),
        outputTokens: (previous?.outputTokens ?? 0) + (group.output_tokens ?? 0),
      });
    }
  }
  return { models: [...models.values()], remainderUsageUsd };
}

interface OllamaCloudAccountInput {
  readonly enabled: boolean;
  readonly serverUrl: string;
  readonly environment: NodeJS.ProcessEnv;
}

/**
 * Ollama Cloud usage limits for the account OpenCode is signed in to. Build it once, where the
 * provider is built: it remembers the usage history. The credit pool rides beside the limits, and
 * only `combineUsageLimits` puts it on the wire, inside the subscription.
 */
export const makeOllamaCloudUsageLimits = Effect.fn("makeOllamaCloudUsageLimits")(function* (
  input: OllamaCloudAccountInput,
) {
  const valuation = yield* Effect.serviceOption(OllamaCloudValuation);
  const usageCache = yield* Ref.make<
    | { readonly fingerprint: string; readonly readAtMs: number; readonly buckets: UsageBuckets }
    | undefined
  >(undefined);
  // Until when Ollama is left alone for a credential, after it asked for time or a read failed.
  const balanceHold = yield* Ref.make<Hold | undefined>(undefined);
  const usageHold = yield* Ref.make<Hold | undefined>(undefined);
  const balanceFlight = makeSingleFlight<BalanceReading | "rejected" | undefined>();
  const usageFlight = makeSingleFlight<UsageBuckets>();

  const holdOff = (hold: Ref.Ref<Hold | undefined>, fingerprint: string, untilMs: number) =>
    Ref.set(hold, { fingerprint, untilMs });

  /** Notes Ollama's request for time, and whether it made one. */
  const noteThrottle = Effect.fn("noteOllamaCloudThrottle")(function* (
    hold: Ref.Ref<Hold | undefined>,
    fingerprint: string,
    response: HttpClientResponse.HttpClientResponse,
    nowMs: number,
  ) {
    const retryAfter = response.headers["retry-after"];
    if (response.status !== 429 && !(response.status === 503 && retryAfter !== undefined)) return;
    yield* holdOff(hold, fingerprint, nowMs + retryDelayMs(retryAfter, nowMs));
  });

  const fetchHistory = Effect.fn("fetchOllamaCloudHistory")(function* (
    apiKey: string,
    fingerprint: string,
    nowMs: number,
  ) {
    const client = yield* HttpClient.HttpClient;
    const read = yield* Effect.gen(function* () {
      const response = yield* client.execute(
        HttpClientRequest.get(`${API_ORIGIN}/api/usage`).pipe(
          HttpClientRequest.setUrlParams({ range: "30d", group_by: "model" }),
          HttpClientRequest.bearerToken(apiKey),
        ),
      );
      yield* noteThrottle(usageHold, fingerprint, response, nowMs);
      return yield* HttpClientResponse.filterStatusOk(response).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(UsageResponse)),
      );
    }).pipe(Effect.timeout("5 seconds"), Effect.option);
    if (Option.isSome(read)) {
      yield* Ref.set(usageHold, undefined);
    } else {
      // A failure that was not a throttle still waits a minute, unless Ollama said longer.
      yield* Ref.update(usageHold, (hold) =>
        holdsOff(hold, fingerprint, nowMs)
          ? hold
          : { fingerprint, untilMs: nowMs + retryDelayMs(undefined, nowMs) },
      );
    }
    return Option.map(read, ({ buckets }) => buckets);
  });

  const readHistory = Effect.fn("readOllamaCloudHistory")(function* (
    apiKey: string,
    fingerprint: string,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(usageCache);
    const lastGood = cached?.fingerprint === fingerprint ? cached : undefined;
    if (lastGood !== undefined && nowMs - lastGood.readAtMs < USAGE_CACHE_MS) {
      return lastGood.buckets;
    }
    const held = holdsOff(yield* Ref.get(usageHold), fingerprint, nowMs);
    const read = held ? Option.none() : yield* fetchHistory(apiKey, fingerprint, nowMs);
    if (Option.isSome(read)) {
      yield* Ref.set(usageCache, { fingerprint, readAtMs: nowMs, buckets: read.value });
      return read.value;
    }
    // The history from before still says which models the period used.
    if (lastGood !== undefined) return lastGood.buckets;
    return yield* new ReadFailed({});
  });

  const readUsage = (apiKey: string, fingerprint: string) =>
    usageFlight(fingerprint, readHistory(apiKey, fingerprint));

  const fetchBalance = Effect.fn("fetchOllamaCloudBalance")(function* (
    apiKey: string,
    fingerprint: string,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    if (holdsOff(yield* Ref.get(balanceHold), fingerprint, nowMs)) return yield* new ReadFailed({});
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${API_ORIGIN}/api/balance`).pipe(
        HttpClientRequest.bearerToken(apiKey),
      ),
    );
    yield* noteThrottle(balanceHold, fingerprint, response, nowMs);
    if (response.status === 401) return "rejected" as const;
    if (response.status === 403) return undefined;
    const balance = yield* HttpClientResponse.filterStatusOk(response).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(BalanceResponse)),
    );
    yield* Ref.set(balanceHold, undefined);
    const { windows, pool } = readIncluded(balance.included);
    if (windows.length === 0) return undefined;
    const purchasedUsd = Math.max(0, balance.purchased?.balance_usd ?? 0);
    return {
      // Purchased credit keeps Ollama's models running once the plan is used up.
      windows: purchasedUsd > 0 ? windows.map((window) => ({ ...window, modelIds: [] })) : windows,
      pool,
      purchasedUsd,
    };
  });

  /**
   * The limits a balance describes, or undefined when it names none or the account is suspended.
   * A rejected key is a result, because everyone waiting on a read shares it.
   */
  const readBalance = (apiKey: string, fingerprint: string) =>
    balanceFlight(fingerprint, fetchBalance(apiKey, fingerprint));

  // Whatever goes wrong here only leaves the value out; the pool and the bar do not depend on it.
  const readCredit = Effect.fn("readOllamaCloudCredit")(function* (
    pool: CreditPool,
    purchasedUsd: number,
    apiKey: string,
    fingerprint: string,
  ) {
    const usedUsd = Math.max(0, pool.allowanceUsd - pool.balanceUsd);
    const plan = PLANS.get(pool.allowanceUsd);
    // A shared balance counts every member's use, while the history is the key owner's.
    const value =
      Option.isSome(valuation) && usedUsd > 0 && plan?.personal === true
        ? yield* readUsage(apiKey, fingerprint).pipe(
            Effect.map((buckets) =>
              periodUsage(buckets, { start: pool.periodStart, end: pool.periodEnd }),
            ),
            Effect.flatMap((usage) => valuation.value.openRouterValueUsd({ usedUsd, ...usage })),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
    return {
      allowanceUsd: pool.allowanceUsd,
      balanceUsd: pool.balanceUsd,
      ...(purchasedUsd > 0 ? { purchasedBalanceUsd: purchasedUsd } : {}),
      periodStart: DateTime.formatIso(pool.periodStart),
      periodEnd: DateTime.formatIso(pool.periodEnd),
      ...(plan === undefined ? {} : { planPriceUsd: plan.priceUsd }),
      ...(value === undefined ? {} : { openRouterValueUsd: value }),
    } satisfies ServerProviderUsageCredit;
  });

  /** External OpenCode servers own their credentials; never read the host's account for them. */
  const readLimits = Effect.fn("readOllamaCloudUsageLimits")(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const unsupported: SubscriptionLimits = makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
    });
    if (!input.enabled || input.serverUrl.trim()) return unsupported;

    const failed = "Ollama Cloud could not read usage.";

    return yield* Effect.gen(function* () {
      const keys = yield* readSubscriptionKeys(
        input.environment,
        INTEGRATION_ID,
        input.environment.OLLAMA_API_KEY,
      ).pipe(Effect.timeout("5 seconds"));
      if (Option.isNone(keys)) return unsupported;

      const limits: SubscriptionLimits = yield* readLimitsWithKeys({
        integrationId: INTEGRATION_ID,
        keys: keys.value,
        checkedAt,
        failed,
        rejected: "Ollama rejected the API key OpenCode uses.",
        read: Effect.fn("readOllamaCloudLimits")(function* (apiKey, credentialFingerprint) {
          const balance = yield* readBalance(apiKey, credentialFingerprint).pipe(
            Effect.timeout("5 seconds"),
          );
          if (balance === "rejected") return yield* new SubscriptionKeyRejected();
          if (balance === undefined) return unsupported;
          const { windows, pool, purchasedUsd } = balance;
          const credit = pool
            ? yield* readCredit(pool, purchasedUsd, apiKey, credentialFingerprint)
            : undefined;
          const limits: SubscriptionLimits = {
            ...makeUsageLimits({ checkedAt, windows }),
            credentialFingerprint,
            ...(credit ? { credit } : {}),
          };
          return limits;
        }),
      });
      return limits;
    }).pipe(
      Effect.orElseSucceed((): SubscriptionLimits =>
        makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: failed }),
      ),
    );
  });
  return readLimits();
});
