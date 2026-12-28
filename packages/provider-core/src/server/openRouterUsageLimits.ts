import { ForwardCompatibleArray, ForwardCompatibleOptional } from "@t3tools/contracts/baseSchemas";
import type {
  ServerProviderUsageBalance,
  ServerProviderUsageCredit,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { clampPercent, makeUnavailableUsageLimits, makeUsageLimits } from "./usageLimits.ts";

const API_ORIGIN = "https://openrouter.ai";
const MASKED_KEY_LABEL = /^sk-or-/i;

const optionalNumber = ForwardCompatibleOptional(Schema.Finite);
const optionalString = ForwardCompatibleOptional(Schema.String);
const optionalBoolean = ForwardCompatibleOptional(Schema.Boolean);
const optionalNullOrNumber = ForwardCompatibleOptional(Schema.NullOr(Schema.Finite));
const optionalNullOrString = ForwardCompatibleOptional(Schema.NullOr(Schema.String));

const OpenRouterBudget = Schema.Struct({
  scope: optionalString,
  guardrail_id: optionalNullOrString,
  budget_id: optionalNullOrString,
  limit_usd: optionalNumber,
  spend_usd: optionalNumber,
  remaining_usd: optionalNumber,
  reset_interval: optionalNullOrString,
  resets_at: optionalNullOrString,
  include_byok: optionalBoolean,
});
type OpenRouterBudget = typeof OpenRouterBudget.Type;

const FreeModelDailyRequests = Schema.Struct({
  used: optionalNumber,
  limit: optionalNumber,
  remaining: optionalNumber,
});

const OpenRouterKeyResponse = Schema.Struct({
  data: Schema.Struct({
    label: optionalString,
    limit: optionalNullOrNumber,
    limit_remaining: optionalNullOrNumber,
    limit_reset: optionalNullOrString,
    usage: optionalNumber,
    usage_daily: optionalNumber,
    usage_weekly: optionalNumber,
    usage_monthly: optionalNumber,
    is_free_tier: optionalBoolean,
    budgets: ForwardCompatibleOptional(ForwardCompatibleArray(OpenRouterBudget)),
    effective_budget: ForwardCompatibleOptional(Schema.NullOr(OpenRouterBudget)),
    free_model_daily_requests: ForwardCompatibleOptional(Schema.NullOr(FreeModelDailyRequests)),
  }),
});
type OpenRouterKeyData = typeof OpenRouterKeyResponse.Type.data;

const OpenRouterCreditsResponse = Schema.Struct({
  data: Schema.Struct({
    total_credits: Schema.Finite,
    total_usage: Schema.Finite,
  }),
});

export class OpenRouterKeyRejected extends Schema.TaggedError<OpenRouterKeyRejected>()(
  "OpenRouterKeyRejected",
  {},
) {
  override get message(): string {
    return "OpenRouter rejected the API key.";
  }
}

export type OpenRouterUsageLimits = ServerProviderUsageLimits & {
  readonly credit?: ServerProviderUsageCredit | undefined;
  readonly balance?: ServerProviderUsageBalance | undefined;
  readonly windowNotes?: Readonly<Record<string, string>> | undefined;
  readonly subscriptionLabel?: string | undefined;
};

const toPercent = (value: number) => clampPercent(Math.round(value * 100) / 100);
const roundCents = (value: number) => Math.max(0, Math.round(value * 100) / 100);

function nextUtcMidnight(now: DateTime.Utc): DateTime.Utc {
  const parts = DateTime.toPartsUtc(now);
  return DateTime.add(
    DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: parts.day }),
    { days: 1 },
  );
}

function nextUtcMonday(now: DateTime.Utc): DateTime.Utc {
  const parts = DateTime.toPartsUtc(now);
  const daysUntilMonday = (8 - parts.weekDay) % 7 || 7;
  return DateTime.add(
    DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: parts.day }),
    { days: daysUntilMonday },
  );
}

function nextUtcMonthStart(now: DateTime.Utc): DateTime.Utc {
  const parts = DateTime.toPartsUtc(now);
  return DateTime.add(DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: 1 }), {
    months: 1,
  });
}

type ResetInterval = "daily" | "weekly" | "monthly" | null;

function parseResetInterval(value: string | null | undefined): ResetInterval {
  switch (value?.trim().toLowerCase()) {
    case "daily":
      return "daily";
    case "weekly":
      return "weekly";
    case "monthly":
      return "monthly";
    default:
      return null;
  }
}

interface ResolvedBudget {
  readonly limitUsd: number;
  readonly spendUsd: number;
  readonly remainingUsd: number;
  readonly resetInterval: ResetInterval;
  readonly resetsAt: Option.Option<DateTime.Utc>;
}

function resolveEffectiveBudget(data: OpenRouterKeyData): ResolvedBudget | undefined {
  const structured =
    data.effective_budget &&
    data.effective_budget.limit_usd !== undefined &&
    data.effective_budget.limit_usd > 0
      ? data.effective_budget
      : data.budgets?.find((budget) => budget.limit_usd !== undefined && budget.limit_usd > 0);
  if (structured && structured.limit_usd !== undefined && structured.limit_usd > 0) {
    const limitUsd = structured.limit_usd;
    const remainingUsd = Math.max(
      0,
      Math.min(
        limitUsd,
        structured.remaining_usd ??
          (structured.spend_usd !== undefined ? limitUsd - structured.spend_usd : limitUsd),
      ),
    );
    const spendUsd =
      structured.spend_usd !== undefined && structured.spend_usd >= 0
        ? Math.max(structured.spend_usd, limitUsd - remainingUsd)
        : Math.max(0, limitUsd - remainingUsd);
    return {
      limitUsd,
      spendUsd,
      remainingUsd,
      resetInterval: parseResetInterval(structured.reset_interval),
      resetsAt: structured.resets_at ? DateTime.make(structured.resets_at) : Option.none(),
    };
  }

  if (data.limit !== undefined && data.limit !== null && data.limit > 0) {
    const limitUsd = data.limit;
    const resetInterval = parseResetInterval(data.limit_reset);
    const periodUsage =
      resetInterval === "daily"
        ? data.usage_daily
        : resetInterval === "weekly"
          ? data.usage_weekly
          : resetInterval === "monthly"
            ? data.usage_monthly
            : data.usage;
    const remainingUsd = Math.max(
      0,
      Math.min(
        limitUsd,
        data.limit_remaining !== undefined && data.limit_remaining !== null
          ? data.limit_remaining
          : periodUsage !== undefined
            ? limitUsd - periodUsage
            : limitUsd,
      ),
    );
    const spendUsd = Math.max(0, limitUsd - remainingUsd);
    return {
      limitUsd,
      spendUsd,
      remainingUsd,
      resetInterval,
      resetsAt: Option.none(),
    };
  }

  return undefined;
}

function buildBudgetWindow(input: {
  readonly budget: ResolvedBudget;
  readonly now: DateTime.Utc;
  readonly providerIds?: readonly string[] | undefined;
}): {
  readonly window: ServerProviderUsageWindow;
  readonly credit: ServerProviderUsageCredit;
} {
  const { budget, now, providerIds } = input;
  const usedPercent = toPercent(Math.min(100, (budget.spendUsd / budget.limitUsd) * 100));

  let id: string;
  let kind: ServerProviderUsageWindow["kind"];
  let label: string;
  let periodStart: DateTime.Utc | undefined;
  let periodEnd: DateTime.Utc | undefined;
  let windowDurationMins: number | undefined;

  switch (budget.resetInterval) {
    case "daily": {
      id = "openrouter_budget_daily";
      kind = "other";
      label = "OpenRouter · Daily budget";
      periodEnd = Option.getOrElse(budget.resetsAt, () => nextUtcMidnight(now));
      periodStart = DateTime.subtract(periodEnd, { days: 1 });
      windowDurationMins = 24 * 60;
      break;
    }
    case "weekly": {
      id = "openrouter_budget_weekly";
      kind = "weekly";
      label = "OpenRouter · Weekly budget";
      periodEnd = Option.getOrElse(budget.resetsAt, () => nextUtcMonday(now));
      periodStart = DateTime.subtract(periodEnd, { weeks: 1 });
      windowDurationMins = 7 * 24 * 60;
      break;
    }
    case "monthly": {
      id = "openrouter_budget_monthly";
      kind = "monthly";
      label = "OpenRouter · Monthly budget";
      periodEnd = Option.getOrElse(budget.resetsAt, () => nextUtcMonthStart(now));
      periodStart = DateTime.subtract(periodEnd, { months: 1 });
      windowDurationMins = Math.max(
        1,
        Math.round((periodEnd.epochMilliseconds - periodStart.epochMilliseconds) / 60_000),
      );
      break;
    }
    case null: {
      id = "openrouter_budget";
      kind = "other";
      label = "OpenRouter · Key budget";
      break;
    }
  }

  const window: ServerProviderUsageWindow = {
    id,
    kind,
    label,
    ...(providerIds ? { providerIds: [...providerIds] } : {}),
    usedPercent,
    ...(periodEnd ? { resetsAt: DateTime.formatIso(periodEnd) } : {}),
    ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
  };
  const credit: ServerProviderUsageCredit = {
    windowId: id,
    allowanceUsd: roundCents(budget.limitUsd),
    balanceUsd: roundCents(budget.remainingUsd),
    ...(periodStart ? { periodStart: DateTime.formatIso(periodStart) } : {}),
    ...(periodEnd ? { periodEnd: DateTime.formatIso(periodEnd) } : {}),
  };
  return { window, credit };
}

function subscriptionLabelFor(rawLabel: string | undefined): string {
  const trimmed = rawLabel?.trim();
  if (!trimmed || MASKED_KEY_LABEL.test(trimmed)) return "OpenRouter";
  return `OpenRouter · ${trimmed}`;
}

/**
 * Reads OpenRouter key budgets, optional free-model daily request quotas (`/api/v1/key`), and
 * prepaid credit balance (`/api/v1/credits`, optional when restricted) for one API key.
 *
 * Free-tier daily quotas are opt-in (`includeFreeDaily: true`). When the key has no spend budget
 * and free-tier tracking is off, returns `unsupported` without fetching `/api/v1/credits`.
 */
export const readOpenRouterUsageLimits = Effect.fn("readOpenRouterUsageLimits")(function* (input: {
  readonly apiKey: string;
  readonly credentialFingerprint: string;
  readonly checkedAt: string;
  readonly providerIds?: readonly string[] | undefined;
  readonly includeFreeDaily?: boolean | undefined;
}) {
  const now = yield* DateTime.now;
  const client = yield* HttpClient.HttpClient;
  const keyResponse = yield* client.execute(
    HttpClientRequest.get(`${API_ORIGIN}/api/v1/key`).pipe(
      HttpClientRequest.bearerToken(input.apiKey),
    ),
  );
  if (keyResponse.status === 401 || keyResponse.status === 403) {
    return yield* new OpenRouterKeyRejected();
  }
  const { data } = yield* HttpClientResponse.filterStatusOk(keyResponse).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(OpenRouterKeyResponse)),
  );

  const windows: ServerProviderUsageWindow[] = [];
  const windowNotes: Record<string, string> = {};
  let credit: ServerProviderUsageCredit | undefined;

  const budget = resolveEffectiveBudget(data);
  if (budget) {
    const built = buildBudgetWindow({ budget, now, providerIds: input.providerIds });
    windows.push(built.window);
    credit = built.credit;
  }

  const freeDaily = input.includeFreeDaily === true ? data.free_model_daily_requests : undefined;
  if (freeDaily && freeDaily.limit !== undefined && freeDaily.limit > 0) {
    const limit = freeDaily.limit;
    const remaining = Math.max(
      0,
      Math.min(
        limit,
        freeDaily.remaining ?? (freeDaily.used !== undefined ? limit - freeDaily.used : limit),
      ),
    );
    const used =
      freeDaily.used !== undefined && freeDaily.used >= 0
        ? Math.min(limit, freeDaily.used)
        : Math.max(0, limit - remaining);
    const resetsAt = DateTime.formatIso(nextUtcMidnight(now));
    windows.push({
      id: "openrouter_free_daily",
      kind: "other",
      label: "OpenRouter · Free daily",
      // Exhausting free-tier requests blocks `:free` models only, not paid OpenRouter models.
      modelIds: [],
      usedPercent: toPercent((used / limit) * 100),
      resetsAt,
      windowDurationMins: 24 * 60,
    });
    windowNotes.openrouter_free_daily = `${Math.round(used).toLocaleString("en-US")} / ${Math.round(limit).toLocaleString("en-US")} free requests · 20/min`;
  }

  if (windows.length === 0) {
    const unavailable: OpenRouterUsageLimits = {
      ...makeUnavailableUsageLimits({ checkedAt: input.checkedAt, reason: "unsupported" }),
      credentialFingerprint: input.credentialFingerprint,
    };
    return unavailable;
  }

  // Regular API keys can read `/api/v1/credits` on standard accounts; ignore 403/outages so key limits still show.
  const credits = yield* client
    .execute(
      HttpClientRequest.get(`${API_ORIGIN}/api/v1/credits`).pipe(
        HttpClientRequest.bearerToken(input.apiKey),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(OpenRouterCreditsResponse)),
      Effect.option,
    );

  const balance: ServerProviderUsageBalance | undefined = Option.isSome(credits)
    ? {
        balanceUsd: roundCents(
          Math.max(0, credits.value.data.total_credits - credits.value.data.total_usage),
        ),
        ...(data.usage_monthly !== undefined && data.usage_monthly >= 0
          ? { monthSpendUsd: roundCents(data.usage_monthly) }
          : {}),
      }
    : undefined;

  const limits: OpenRouterUsageLimits = {
    ...makeUsageLimits({ checkedAt: input.checkedAt, windows }),
    credentialFingerprint: input.credentialFingerprint,
    ...(credit ? { credit } : {}),
    ...(balance ? { balance } : {}),
    ...(Object.keys(windowNotes).length > 0 ? { windowNotes } : {}),
    subscriptionLabel: subscriptionLabelFor(data.label),
    externalUsage: {
      label: "OpenRouter credits & keys",
      url: "https://openrouter.ai/settings/credits",
    },
  };
  return limits;
});
