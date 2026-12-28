import { ForwardCompatibleArray, ForwardCompatibleOptional } from "@t3tools/contracts/baseSchemas";
import type {
  ServerProviderUsageCredit,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import * as Arr from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { clampPercent, makeUnavailableUsageLimits, makeUsageLimits } from "./usageLimits.ts";

const DEFAULT_GITHUB_HOST = "github.com";
const CREDIT_USD = 0.01;
const ENTERPRISE_CREDITS_PER_SEAT = 3900;
const BUSINESS_CREDITS_PER_SEAT = 1900;
const MAX_BUDGET_PAGES = 5;

const HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const optionalNumber = ForwardCompatibleOptional(Schema.Finite);
const optionalString = ForwardCompatibleOptional(Schema.String);
const optionalBoolean = ForwardCompatibleOptional(Schema.Boolean);

const QuotaSnapshot = Schema.Struct({
  unlimited: optionalBoolean,
  entitlement: optionalNumber,
  remaining: optionalNumber,
  quota_remaining: optionalNumber,
  credits_used: optionalNumber,
  percent_remaining: optionalNumber,
  overage_permitted: optionalBoolean,
  overage_count: optionalNumber,
  overage_entitlement: optionalNumber,
  token_based_billing: optionalBoolean,
});
type QuotaSnapshot = typeof QuotaSnapshot.Type;

const OrganizationRef = Schema.Struct({
  login: optionalString,
  name: optionalString,
});

const EnterpriseRef = Schema.Struct({
  id: optionalNumber,
  slug: optionalString,
  name: optionalString,
});

const CopilotUserResponse = Schema.Struct({
  id: optionalNumber,
  login: optionalString,
  copilot_plan: optionalString,
  access_type_sku: optionalString,
  token_based_billing: optionalBoolean,
  quota_reset_date_utc: optionalString,
  quota_reset_date: optionalString,
  organization_login_list: ForwardCompatibleOptional(ForwardCompatibleArray(Schema.String)),
  organization_list: ForwardCompatibleOptional(ForwardCompatibleArray(OrganizationRef)),
  enterprise_list: ForwardCompatibleOptional(ForwardCompatibleArray(EnterpriseRef)),
  quota_snapshots: ForwardCompatibleOptional(
    Schema.Struct({
      premium_interactions: ForwardCompatibleOptional(QuotaSnapshot),
      chat: ForwardCompatibleOptional(QuotaSnapshot),
      completions: ForwardCompatibleOptional(QuotaSnapshot),
    }),
  ),
});
type CopilotUser = typeof CopilotUserResponse.Type;

const BillingBudget = Schema.Struct({
  budget_scope: optionalString,
  budget_product_sku: optionalString,
  budget_product_skus: ForwardCompatibleOptional(ForwardCompatibleArray(Schema.String)),
  budget_amount: optionalNumber,
  consumed_amount: optionalNumber,
  budget_entity_name: optionalString,
  user: optionalString,
  prevent_further_usage: optionalBoolean,
});
type BillingBudget = typeof BillingBudget.Type;

const BillingBudgetsResponse = Schema.Struct({
  budgets: ForwardCompatibleArray(BillingBudget),
  has_next_page: optionalBoolean,
});

const BillingSummaryItem = Schema.Struct({
  product: optionalString,
  sku: optionalString,
  unitType: optionalString,
  pricePerUnit: optionalNumber,
  grossQuantity: optionalNumber,
  discountQuantity: optionalNumber,
  netQuantity: optionalNumber,
  grossAmount: optionalNumber,
  discountAmount: optionalNumber,
  netAmount: optionalNumber,
});
type BillingSummaryItem = typeof BillingSummaryItem.Type;

const BillingSummaryResponse = Schema.Struct({
  enterprise: optionalString,
  organization: optionalString,
  usageItems: ForwardCompatibleArray(BillingSummaryItem),
});

const BillingUsageItem = Schema.Struct({
  product: optionalString,
  sku: optionalString,
  quantity: optionalNumber,
  unitType: optionalString,
  pricePerUnit: optionalNumber,
});

const BillingUsageResponse = Schema.Struct({
  usageItems: ForwardCompatibleArray(BillingUsageItem),
});

const OrgCopilotBillingResponse = Schema.Struct({
  plan_type: optionalString,
  seat_breakdown: ForwardCompatibleOptional(Schema.Struct({ total: optionalNumber })),
});

export class CopilotTokenRejected extends Schema.TaggedError<CopilotTokenRejected>()(
  "CopilotTokenRejected",
  {},
) {
  override get message(): string {
    return "GitHub rejected the Copilot token.";
  }
}

const isTokenRejected = Schema.is(CopilotTokenRejected);

export interface GitHubCopilotCredentialCandidate {
  readonly token: string;
  /** Bare GitHub hostname or URL (defaults to `github.com`). */
  readonly host?: string | undefined;
}

export type GitHubCopilotUsageLimits = ServerProviderUsageLimits & {
  readonly credit?: ServerProviderUsageCredit | undefined;
  readonly subscriptionLabel?: string | undefined;
  readonly planLabel?: string | undefined;
};

interface GitHubEndpoints {
  readonly host: string;
  readonly apiOrigin: string;
  readonly webOrigin: string;
}

/** Validates a GitHub host before sending a token to it; rejects arbitrary paths or userinfo. */
export function resolveGitHubEndpoints(rawHost?: string): GitHubEndpoints | undefined {
  const trimmed = rawHost?.trim();
  if (!trimmed) {
    return {
      host: DEFAULT_GITHUB_HOST,
      apiOrigin: "https://api.github.com",
      webOrigin: "https://github.com",
    };
  }
  let host = trimmed;
  if (trimmed.includes("://")) {
    const parsed = URL.parse(trimmed);
    if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return undefined;
    }
    host = parsed.host;
  } else {
    host = trimmed.replace(/\/+$/, "");
  }
  const normalized = host.toLowerCase();
  if (!HOSTNAME.test(normalized)) return undefined;
  if (normalized === DEFAULT_GITHUB_HOST || normalized === "api.github.com") {
    return {
      host: DEFAULT_GITHUB_HOST,
      apiOrigin: "https://api.github.com",
      webOrigin: "https://github.com",
    };
  }
  if (normalized.endsWith(".ghe.com")) {
    const bare = normalized.startsWith("api.") ? normalized.slice(4) : normalized;
    return {
      host: bare,
      apiOrigin: `https://api.${bare}`,
      webOrigin: `https://${bare}`,
    };
  }
  return {
    host: normalized,
    apiOrigin: `https://${normalized}/api/v3`,
    webOrigin: `https://${normalized}`,
  };
}

const sha256Hex = (text: string) =>
  Digest.Digest.pipe(
    Effect.flatMap((digest) => digest.digest(Digest.sha256, new TextEncoder().encode(text))),
    Effect.map(Hex.encode),
    Effect.orDie,
  );

const toPercent = (value: number) => clampPercent(Math.round(value * 100) / 100);
const roundCents = (value: number) => Math.max(0, Math.round(value * 100) / 100);

function daysInUtcMonth(year: number, month: number): number {
  const start = DateTime.makeUnsafe({ year, month, day: 1 });
  const nextMonth = DateTime.add(start, { months: 1 });
  return Math.max(
    28,
    Math.round((nextMonth.epochMilliseconds - start.epochMilliseconds) / 86_400_000),
  );
}

interface BillingPeriod {
  readonly startIso: string;
  readonly endIso: string;
  readonly windowDurationMins: number;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly daysInMonth: number;
}

function resolveBillingPeriod(user: CopilotUser, now: DateTime.Utc): BillingPeriod {
  const nowParts = DateTime.toPartsUtc(now);
  const rawReset = user.quota_reset_date_utc?.trim() || user.quota_reset_date?.trim();
  const parsedReset =
    rawReset === undefined
      ? Option.none<DateTime.Utc>()
      : DateTime.make(
          /^\d{4}-\d{2}-\d{2}$/.test(rawReset) ? `${rawReset}T00:00:00.000Z` : rawReset,
        );
  const monthStart = DateTime.makeUnsafe({
    year: nowParts.year,
    month: nowParts.month,
    day: 1,
  });
  const end = Option.getOrElse(parsedReset, () => DateTime.add(monthStart, { months: 1 }));
  const start = DateTime.subtract(end, { months: 1 });
  const windowDurationMins = Math.max(
    1,
    Math.round((end.epochMilliseconds - start.epochMilliseconds) / 60_000),
  );
  return {
    startIso: DateTime.formatIso(start),
    endIso: DateTime.formatIso(end),
    windowDurationMins,
    year: nowParts.year,
    month: nowParts.month,
    day: nowParts.day,
    daysInMonth: daysInUtcMonth(nowParts.year, nowParts.month),
  };
}

function formatPlanLabel(plan: string | undefined): string | undefined {
  switch (plan?.trim().toLowerCase()) {
    case "enterprise":
      return "Enterprise";
    case "business":
      return "Business";
    case "individual_pro":
    case "pro_plus":
    case "pro+":
      return "Pro+";
    case "individual":
    case "pro":
      return "Pro";
    case "free":
    case "free_limited_copilot":
      return "Free";
    default:
      return undefined;
  }
}

function isAiCreditSku(budget: BillingBudget): boolean {
  const skus = [
    ...(budget.budget_product_sku ? [budget.budget_product_sku] : []),
    ...(budget.budget_product_skus ?? []),
  ];
  return skus.some((sku) => {
    const normalized = sku
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return (
      normalized === "ai_credits" ||
      normalized === "copilot_ai_credit" ||
      normalized === "copilot_ai_credits" ||
      normalized === "copilot_ai_unit"
    );
  });
}

function isAiCreditSummaryItem(item: BillingSummaryItem): boolean {
  const sku = item.sku?.trim().toLowerCase() ?? "";
  const unit = item.unitType?.trim().toLowerCase() ?? "";
  return (
    sku === "copilot_ai_unit" ||
    sku === "copilot_ai_credit" ||
    sku === "copilot ai credits" ||
    (item.product?.trim().toLowerCase() === "copilot" && unit.includes("ai"))
  );
}

function creditsPerSeatForSku(sku: string | undefined, pricePerUnit: number | undefined): number {
  const normalized = sku?.trim().toLowerCase() ?? "";
  if (normalized.includes("enterprise")) return ENTERPRISE_CREDITS_PER_SEAT;
  if (normalized.includes("business")) return BUSINESS_CREDITS_PER_SEAT;
  if (pricePerUnit !== undefined && pricePerUnit > 0) return Math.round(pricePerUnit * 100);
  return 0;
}

const authorize = (url: string, token: string) =>
  HttpClientRequest.get(url).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
    HttpClientRequest.setHeader("X-GitHub-Api-Version", "2022-11-28"),
    HttpClientRequest.setHeader("User-Agent", "t3code"),
  );

const fetchOptionalJson = Effect.fn("copilot.fetchOptionalJson")(function* <S extends Schema.Top>(
  url: string,
  token: string,
  schema: S,
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(authorize(url, token));
  if (response.status < 200 || response.status >= 300) return Option.none<S["Type"]>();
  return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(Effect.option);
});

const fetchAllBudgets = Effect.fn("copilot.fetchAllBudgets")(function* (
  baseUrl: string,
  token: string,
) {
  const all: BillingBudget[] = [];
  for (let page = 1; page <= MAX_BUDGET_PAGES; page += 1) {
    const url = page === 1 ? `${baseUrl}/budgets` : `${baseUrl}/budgets?page=${page}`;
    const result = yield* fetchOptionalJson(url, token, BillingBudgetsResponse);
    if (Option.isNone(result))
      return page === 1 ? Option.none<readonly BillingBudget[]>() : Option.some(all);
    all.push(...result.value.budgets);
    if (result.value.has_next_page !== true) break;
  }
  return Option.some<readonly BillingBudget[]>(all);
});

const fetchUserAiCreditSpentUsd = Effect.fn("copilot.fetchUserAiCreditSpentUsd")(function* (
  baseUrl: string,
  token: string,
  period: BillingPeriod,
  login: string,
) {
  const url = `${baseUrl}/ai_credit/usage?year=${period.year}&month=${period.month}&user=${encodeURIComponent(login)}`;
  const usage = yield* fetchOptionalJson(url, token, BillingSummaryResponse);
  if (Option.isNone(usage)) return Option.none<number>();
  const spentUsd = usage.value.usageItems.reduce((sum, item) => {
    const amount =
      item.grossAmount !== undefined && item.grossAmount >= 0
        ? item.grossAmount
        : item.grossQuantity !== undefined && item.grossQuantity >= 0
          ? item.grossQuantity * (item.pricePerUnit ?? CREDIT_USD)
          : 0;
    return sum + amount;
  }, 0);
  return Option.some(spentUsd);
});

const resolveIncludedPoolCredits = Effect.fn("copilot.resolveIncludedPoolCredits")(
  function* (input: {
    readonly endpoints: GitHubEndpoints;
    readonly baseUrl: string;
    readonly orgLogins: readonly string[];
    readonly token: string;
    readonly period: BillingPeriod;
    readonly summaryItems: readonly BillingSummaryItem[];
  }) {
    // Prefer direct Copilot seat totals when the token carries org Copilot billing scope.
    let seatsFromBilling = 0;
    for (const org of input.orgLogins) {
      const billing = yield* fetchOptionalJson(
        `${input.endpoints.apiOrigin}/orgs/${encodeURIComponent(org)}/copilot/billing`,
        input.token,
        OrgCopilotBillingResponse,
      );
      if (Option.isNone(billing)) continue;
      const total = billing.value.seat_breakdown?.total;
      if (total === undefined || total <= 0) continue;
      const perSeat =
        billing.value.plan_type?.trim().toLowerCase() === "enterprise"
          ? ENTERPRISE_CREDITS_PER_SEAT
          : BUSINESS_CREDITS_PER_SEAT;
      seatsFromBilling += Math.round(total) * perSeat;
    }
    if (seatsFromBilling > 0) return seatsFromBilling;

    // Enterprise billing owners with read:user can read daily UserMonths (seats / daysInMonth).
    const candidateDays = input.period.day > 1 ? [input.period.day, input.period.day - 1] : [1];
    for (const day of candidateDays) {
      const daily = yield* fetchOptionalJson(
        `${input.baseUrl}/usage?year=${input.period.year}&month=${input.period.month}&day=${day}`,
        input.token,
        BillingUsageResponse,
      );
      if (Option.isNone(daily)) continue;
      let credits = 0;
      for (const item of daily.value.usageItems) {
        if (
          item.product?.trim().toLowerCase() !== "copilot" ||
          item.unitType?.trim().toLowerCase() !== "usermonths" ||
          item.quantity === undefined ||
          item.quantity <= 0
        ) {
          continue;
        }
        const perSeat = creditsPerSeatForSku(item.sku, item.pricePerUnit);
        const seats = Math.round(item.quantity * input.period.daysInMonth);
        if (perSeat > 0 && seats > 0) credits += seats * perSeat;
      }
      if (credits > 0) return credits;
    }

    // Fallback on the first day of a month before daily line items appear.
    let estimated = 0;
    for (const item of input.summaryItems) {
      if (
        item.product?.trim().toLowerCase() !== "copilot" ||
        item.unitType?.trim().toLowerCase() !== "user-months" ||
        item.grossQuantity === undefined ||
        item.grossQuantity <= 0
      ) {
        continue;
      }
      const perSeat = creditsPerSeatForSku(item.sku, item.pricePerUnit);
      const seats = Math.max(
        1,
        Math.round((item.grossQuantity * input.period.daysInMonth) / input.period.day),
      );
      if (perSeat > 0) estimated += seats * perSeat;
    }
    return estimated;
  },
);

function buildUserQuotaLimits(input: {
  readonly user: CopilotUser;
  readonly premium: QuotaSnapshot;
  readonly period: BillingPeriod;
  readonly checkedAt: string;
  readonly credentialFingerprint: string;
  readonly providerIds?: readonly string[] | undefined;
  readonly endpoints: GitHubEndpoints;
}): GitHubCopilotUsageLimits {
  const entitlement = input.premium.entitlement ?? 0;
  const login = input.user.login?.trim();
  const planLabel = formatPlanLabel(input.user.copilot_plan);
  const tokenBased =
    input.user.token_based_billing === true || input.premium.token_based_billing === true;

  let usedPercent: number;
  let credit: ServerProviderUsageCredit | undefined;
  if (tokenBased) {
    const rawRemaining =
      input.premium.quota_remaining ??
      input.premium.remaining ??
      (input.premium.credits_used !== undefined
        ? entitlement - input.premium.credits_used
        : input.premium.percent_remaining !== undefined
          ? entitlement * (clampPercent(input.premium.percent_remaining) / 100)
          : entitlement);
    const remainingCredits = Math.max(0, Math.min(entitlement, rawRemaining));
    const derivedUsed = Math.max(0, entitlement - remainingCredits);
    const usedCredits =
      input.premium.credits_used !== undefined && input.premium.credits_used >= 0
        ? Math.max(input.premium.credits_used, derivedUsed)
        : derivedUsed;
    usedPercent = toPercent(((entitlement - remainingCredits) / entitlement) * 100);
    credit = {
      allowanceUsd: roundCents(entitlement * CREDIT_USD),
      balanceUsd: roundCents(remainingCredits * CREDIT_USD),
      creditsUsed: usedCredits,
      creditsAllowance: entitlement,
      periodStart: input.period.startIso,
      periodEnd: input.period.endIso,
      ...(input.premium.overage_entitlement !== undefined && input.premium.overage_entitlement > 0
        ? {
            overageCapUsd: roundCents(input.premium.overage_entitlement * CREDIT_USD),
            overageSpentUsd: roundCents(Math.max(0, usedCredits - entitlement) * CREDIT_USD),
          }
        : {}),
    };
  } else {
    usedPercent =
      input.premium.percent_remaining !== undefined
        ? toPercent(100 - clampPercent(input.premium.percent_remaining))
        : toPercent(
            ((entitlement -
              Math.max(
                0,
                Math.min(
                  entitlement,
                  input.premium.quota_remaining ?? input.premium.remaining ?? 0,
                ),
              )) /
              entitlement) *
              100,
          );
  }

  const window: ServerProviderUsageWindow = {
    id: "copilot_monthly",
    kind: "monthly",
    label: "GitHub Copilot · Monthly",
    ...(input.providerIds ? { providerIds: [...input.providerIds] } : {}),
    usedPercent,
    resetsAt: input.period.endIso,
    windowDurationMins: input.period.windowDurationMins,
  };
  return {
    ...makeUsageLimits({ checkedAt: input.checkedAt, windows: [window] }),
    credentialFingerprint: input.credentialFingerprint,
    ...(credit ? { credit } : {}),
    subscriptionLabel: login ? `GitHub Copilot · ${login}` : "GitHub Copilot",
    ...(planLabel ? { planLabel } : {}),
    externalUsage: {
      label: "GitHub Copilot usage",
      url: `${input.endpoints.webOrigin}/settings/copilot/features`,
    },
  };
}

function buildFreePlanWindows(input: {
  readonly user: CopilotUser;
  readonly period: BillingPeriod;
  readonly checkedAt: string;
  readonly credentialFingerprint: string;
  readonly providerIds?: readonly string[] | undefined;
  readonly endpoints: GitHubEndpoints;
}): GitHubCopilotUsageLimits | undefined {
  const snapshots = input.user.quota_snapshots;
  const entries = [
    { id: "copilot_chat", label: "GitHub Copilot · Chat", quota: snapshots?.chat },
    {
      id: "copilot_completions",
      label: "GitHub Copilot · Completions",
      quota: snapshots?.completions,
    },
  ];
  const windows = entries.flatMap(({ id, label, quota }): ServerProviderUsageWindow[] => {
    if (!quota || quota.unlimited === true || !quota.entitlement || quota.entitlement <= 0) {
      return [];
    }
    const usedPercent =
      quota.percent_remaining !== undefined
        ? toPercent(100 - clampPercent(quota.percent_remaining))
        : toPercent(
            ((quota.entitlement -
              Math.max(
                0,
                Math.min(quota.entitlement, quota.quota_remaining ?? quota.remaining ?? 0),
              )) /
              quota.entitlement) *
              100,
          );
    return [
      {
        id,
        kind: "monthly",
        label,
        ...(input.providerIds ? { providerIds: [...input.providerIds] } : {}),
        usedPercent,
        resetsAt: input.period.endIso,
        windowDurationMins: input.period.windowDurationMins,
      },
    ];
  });
  if (windows.length === 0) return undefined;
  const login = input.user.login?.trim();
  const planLabel = formatPlanLabel(input.user.copilot_plan);
  return {
    ...makeUsageLimits({ checkedAt: input.checkedAt, windows }),
    credentialFingerprint: input.credentialFingerprint,
    subscriptionLabel: login ? `GitHub Copilot · ${login}` : "GitHub Copilot",
    ...(planLabel ? { planLabel } : {}),
    externalUsage: {
      label: "GitHub Copilot usage",
      url: `${input.endpoints.webOrigin}/settings/copilot/features`,
    },
  };
}

interface BillingScopeTarget {
  readonly kind: "enterprise" | "organization";
  readonly slug: string;
  readonly baseUrl: string;
  readonly usageUrl: string;
  readonly orgLogins: readonly string[];
}

function billingScopeTargets(
  user: CopilotUser,
  endpoints: GitHubEndpoints,
): readonly BillingScopeTarget[] {
  const orgLogins = [
    ...new Set(
      [
        ...(user.organization_login_list ?? []),
        ...(user.organization_list ?? []).flatMap((org) => (org.login ? [org.login] : [])),
      ]
        .map((slug) => slug.trim())
        .filter((slug) => SLUG.test(slug)),
    ),
  ];
  const enterpriseSlugs = [
    ...new Set(
      [
        ...(user.enterprise_list ?? []).flatMap((ent) => (ent.slug ? [ent.slug] : [])),
        // `enterprise_list` often carries only numeric ids; the primary org slug commonly matches.
        ...((user.enterprise_list?.length ?? 0) > 0 ||
        user.copilot_plan?.trim().toLowerCase() === "enterprise"
          ? orgLogins
          : []),
      ]
        .map((slug) => slug.trim())
        .filter((slug) => SLUG.test(slug)),
    ),
  ];
  return [
    ...enterpriseSlugs.map((slug): BillingScopeTarget => ({
      kind: "enterprise",
      slug,
      baseUrl: `${endpoints.apiOrigin}/enterprises/${encodeURIComponent(slug)}/settings/billing`,
      usageUrl: `${endpoints.webOrigin}/enterprises/${encodeURIComponent(slug)}/billing/usage`,
      orgLogins,
    })),
    ...orgLogins.map((slug): BillingScopeTarget => ({
      kind: "organization",
      slug,
      baseUrl: `${endpoints.apiOrigin}/organizations/${encodeURIComponent(slug)}/settings/billing`,
      usageUrl: `${endpoints.webOrigin}/organizations/${encodeURIComponent(slug)}/settings/billing/usage`,
      orgLogins: [slug],
    })),
  ];
}

const resolveOrganizationLimits = Effect.fn("copilot.resolveOrganizationLimits")(function* (input: {
  readonly user: CopilotUser;
  readonly token: string;
  readonly endpoints: GitHubEndpoints;
  readonly period: BillingPeriod;
  readonly checkedAt: string;
  readonly userFingerprint: string;
  readonly providerIds?: readonly string[] | undefined;
}) {
  const login = input.user.login?.trim();
  const planLabel = formatPlanLabel(input.user.copilot_plan);
  const targets = billingScopeTargets(input.user, input.endpoints);
  for (const target of targets) {
    const budgetsOption = yield* fetchAllBudgets(target.baseUrl, input.token);
    const aiBudgets = Option.isSome(budgetsOption) ? budgetsOption.value.filter(isAiCreditSku) : [];

    // Prefer an individual user budget, then a universal per-user budget, over the shared pool.
    if (login) {
      const loginLower = login.toLowerCase();
      const userBudget = aiBudgets.find(
        (budget) =>
          budget.budget_scope?.trim().toLowerCase() === "user" &&
          (budget.user?.trim().toLowerCase() === loginLower ||
            budget.budget_entity_name?.trim().toLowerCase() === loginLower) &&
          budget.budget_amount !== undefined &&
          budget.budget_amount > 0,
      );
      if (userBudget && userBudget.budget_amount !== undefined) {
        const spentUsd =
          userBudget.consumed_amount !== undefined && userBudget.consumed_amount >= 0
            ? Option.some(userBudget.consumed_amount)
            : yield* fetchUserAiCreditSpentUsd(target.baseUrl, input.token, input.period, login);
        if (Option.isSome(spentUsd)) {
          const allowanceUsd = roundCents(userBudget.budget_amount);
          const balanceUsd = roundCents(Math.max(0, allowanceUsd - spentUsd.value));
          const usedPercent = toPercent(Math.min(100, (spentUsd.value / allowanceUsd) * 100));
          return Option.some<GitHubCopilotUsageLimits>({
            ...makeUsageLimits({
              checkedAt: input.checkedAt,
              windows: [
                {
                  id: "copilot_monthly",
                  kind: "monthly",
                  label: "GitHub Copilot · Monthly",
                  ...(input.providerIds ? { providerIds: [...input.providerIds] } : {}),
                  usedPercent,
                  resetsAt: input.period.endIso,
                  windowDurationMins: input.period.windowDurationMins,
                },
              ],
            }),
            credentialFingerprint: input.userFingerprint,
            credit: {
              allowanceUsd,
              balanceUsd,
              creditsUsed: Math.max(0, spentUsd.value / CREDIT_USD),
              creditsAllowance: allowanceUsd / CREDIT_USD,
              periodStart: input.period.startIso,
              periodEnd: input.period.endIso,
            },
            subscriptionLabel: `GitHub Copilot · ${login}`,
            ...(planLabel ? { planLabel } : {}),
            externalUsage: { label: "GitHub Copilot usage", url: target.usageUrl },
          });
        }
      }

      const universalBudget = aiBudgets.find(
        (budget) =>
          budget.budget_scope?.trim().toLowerCase() === "multi_user_customer" &&
          budget.budget_amount !== undefined &&
          budget.budget_amount > 0,
      );
      if (universalBudget && universalBudget.budget_amount !== undefined) {
        const spentUsd = yield* fetchUserAiCreditSpentUsd(
          target.baseUrl,
          input.token,
          input.period,
          login,
        );
        if (Option.isSome(spentUsd)) {
          const allowanceUsd = roundCents(universalBudget.budget_amount);
          const balanceUsd = roundCents(Math.max(0, allowanceUsd - spentUsd.value));
          const usedPercent = toPercent(Math.min(100, (spentUsd.value / allowanceUsd) * 100));
          return Option.some<GitHubCopilotUsageLimits>({
            ...makeUsageLimits({
              checkedAt: input.checkedAt,
              windows: [
                {
                  id: "copilot_monthly",
                  kind: "monthly",
                  label: "GitHub Copilot · Monthly",
                  ...(input.providerIds ? { providerIds: [...input.providerIds] } : {}),
                  usedPercent,
                  resetsAt: input.period.endIso,
                  windowDurationMins: input.period.windowDurationMins,
                },
              ],
            }),
            credentialFingerprint: input.userFingerprint,
            credit: {
              allowanceUsd,
              balanceUsd,
              creditsUsed: Math.max(0, spentUsd.value / CREDIT_USD),
              creditsAllowance: allowanceUsd / CREDIT_USD,
              periodStart: input.period.startIso,
              periodEnd: input.period.endIso,
            },
            subscriptionLabel: `GitHub Copilot · ${login}`,
            ...(planLabel ? { planLabel } : {}),
            externalUsage: { label: "GitHub Copilot usage", url: target.usageUrl },
          });
        }
      }
    }

    const summary = yield* fetchOptionalJson(
      `${target.baseUrl}/usage/summary`,
      input.token,
      BillingSummaryResponse,
    );
    if (Option.isNone(summary)) continue;

    const includedCredits = yield* resolveIncludedPoolCredits({
      endpoints: input.endpoints,
      baseUrl: target.baseUrl,
      orgLogins: target.orgLogins,
      token: input.token,
      period: input.period,
      summaryItems: summary.value.usageItems,
    });
    if (includedCredits <= 0) continue;

    const aiItems = summary.value.usageItems.filter(isAiCreditSummaryItem);
    const grossCredits = aiItems.reduce(
      (sum, item) => sum + Math.max(0, item.grossQuantity ?? 0),
      0,
    );
    const grossUsd = aiItems.reduce((sum, item) => sum + Math.max(0, item.grossAmount ?? 0), 0);
    const netUsd = aiItems.reduce((sum, item) => sum + Math.max(0, item.netAmount ?? 0), 0);

    const poolBudget = aiBudgets.find((budget) => {
      const scope = budget.budget_scope?.trim().toLowerCase();
      return (
        (scope === "enterprise" || scope === "organization") &&
        budget.budget_amount !== undefined &&
        budget.budget_amount > 0
      );
    });
    const allowanceUsd = roundCents(includedCredits * CREDIT_USD);
    const spentIncludedUsd = Math.min(allowanceUsd, grossUsd);
    const balanceUsd = roundCents(Math.max(0, allowanceUsd - spentIncludedUsd));
    const usedPercent = toPercent(Math.min(100, (grossCredits / includedCredits) * 100));
    const orgFingerprint = yield* sha256Hex(
      `github-copilot\0${input.endpoints.host}\0org\0${target.slug.toLowerCase()}`,
    );
    const displayScope =
      summary.value.enterprise?.trim() || summary.value.organization?.trim() || target.slug;

    return Option.some<GitHubCopilotUsageLimits>({
      ...makeUsageLimits({
        checkedAt: input.checkedAt,
        windows: [
          {
            id: "copilot_org_monthly",
            kind: "monthly",
            label: "GitHub Copilot · Org pool",
            ...(input.providerIds ? { providerIds: [...input.providerIds] } : {}),
            usedPercent,
            resetsAt: input.period.endIso,
            windowDurationMins: input.period.windowDurationMins,
          },
        ],
      }),
      credentialFingerprint: orgFingerprint,
      credit: {
        allowanceUsd,
        balanceUsd,
        creditsUsed: grossCredits,
        creditsAllowance: includedCredits,
        periodStart: input.period.startIso,
        periodEnd: input.period.endIso,
        ...(poolBudget?.budget_amount !== undefined
          ? {
              overageCapUsd: roundCents(poolBudget.budget_amount),
              overageSpentUsd: roundCents(netUsd),
            }
          : {}),
      },
      subscriptionLabel: `GitHub Copilot · ${displayScope}`,
      ...(planLabel ? { planLabel } : {}),
      externalUsage: { label: "GitHub Copilot usage", url: target.usageUrl },
    });
  }
  return Option.none<GitHubCopilotUsageLimits>();
});

const readSingleCandidate = Effect.fn("copilot.readSingleCandidate")(function* (input: {
  readonly candidate: GitHubCopilotCredentialCandidate;
  readonly now: DateTime.Utc;
  readonly checkedAt: string;
  readonly providerIds?: readonly string[] | undefined;
}) {
  const endpoints = resolveGitHubEndpoints(input.candidate.host);
  if (!endpoints) {
    return makeUnavailableUsageLimits({
      checkedAt: input.checkedAt,
      reason: "unsupported",
      message: "GitHub Copilot host is not a valid hostname.",
    }) as GitHubCopilotUsageLimits;
  }
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    authorize(`${endpoints.apiOrigin}/copilot_internal/user`, input.candidate.token),
  );
  if (response.status === 401 || response.status === 403) {
    return yield* new CopilotTokenRejected();
  }
  if (response.status === 404) {
    return makeUnavailableUsageLimits({
      checkedAt: input.checkedAt,
      reason: "unsupported",
    }) as GitHubCopilotUsageLimits;
  }
  const user = yield* HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(CopilotUserResponse)),
  );
  const identityKey =
    user.id !== undefined
      ? `user\0${Math.trunc(user.id)}`
      : user.login?.trim()
        ? `login\0${user.login.trim().toLowerCase()}`
        : `token\0${input.candidate.token}`;
  const userFingerprint = yield* sha256Hex(`github-copilot\0${endpoints.host}\0${identityKey}`);
  const period = resolveBillingPeriod(user, input.now);
  const premium = user.quota_snapshots?.premium_interactions;

  if (
    premium &&
    premium.unlimited !== true &&
    premium.entitlement !== undefined &&
    premium.entitlement > 0
  ) {
    return buildUserQuotaLimits({
      user,
      premium,
      period,
      checkedAt: input.checkedAt,
      credentialFingerprint: userFingerprint,
      providerIds: input.providerIds,
      endpoints,
    });
  }

  const orgTargets = billingScopeTargets(user, endpoints);
  if (orgTargets.length > 0) {
    const orgLimits = yield* resolveOrganizationLimits({
      user,
      token: input.candidate.token,
      endpoints,
      period,
      checkedAt: input.checkedAt,
      userFingerprint,
      providerIds: input.providerIds,
    });
    if (Option.isSome(orgLimits)) return orgLimits.value;
    const freeFallback = buildFreePlanWindows({
      user,
      period,
      checkedAt: input.checkedAt,
      credentialFingerprint: userFingerprint,
      providerIds: input.providerIds,
      endpoints,
    });
    if (freeFallback) return freeFallback;
    return {
      ...makeUnavailableUsageLimits({
        checkedAt: input.checkedAt,
        reason: "unsupported",
        message: "GitHub Copilot uses a shared organization pool that this token cannot read.",
      }),
      credentialFingerprint: userFingerprint,
      subscriptionLabel: user.login?.trim()
        ? `GitHub Copilot · ${user.login.trim()}`
        : "GitHub Copilot",
    } satisfies GitHubCopilotUsageLimits;
  }

  const freeLimits = buildFreePlanWindows({
    user,
    period,
    checkedAt: input.checkedAt,
    credentialFingerprint: userFingerprint,
    providerIds: input.providerIds,
    endpoints,
  });
  if (freeLimits) return freeLimits;

  return {
    ...makeUnavailableUsageLimits({
      checkedAt: input.checkedAt,
      reason: "unsupported",
    }),
    credentialFingerprint: userFingerprint,
  } satisfies GitHubCopilotUsageLimits;
});

/**
 * Creates a stateful GitHub Copilot limits reader. Remembering the resolved user or org
 * fingerprint per token hash keeps transient probe failures attached to the same identity so
 * `keepLastGoodUsageLimits` does not mistake a failed read for a different account.
 */
export const makeGitHubCopilotUsageLimitsReader = Effect.fn("makeGitHubCopilotUsageLimitsReader")(
  function* () {
    const knownIdentities = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

    const read = Effect.fn("readGitHubCopilotUsageLimits")(function* (input: {
      readonly candidates: readonly GitHubCopilotCredentialCandidate[];
      readonly providerIds?: readonly string[] | undefined;
    }) {
      const now = yield* DateTime.now;
      const checkedAt = DateTime.formatIso(now);
      const unique = Arr.dedupeWith(
        input.candidates
          .map((candidate) => ({
            token: candidate.token.trim(),
            host: candidate.host?.trim() || undefined,
          }))
          .filter((candidate) => candidate.token.length > 0),
        (left, right) => left.token === right.token && (left.host ?? "") === (right.host ?? ""),
      );
      if (!Arr.isReadonlyArrayNonEmpty(unique)) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
        }) as GitHubCopilotUsageLimits;
      }

      const failed = "GitHub Copilot could not read usage.";
      const rejected = "GitHub rejected the Copilot token.";

      const tryCandidates = ([candidate, ...others]: readonly [
        GitHubCopilotCredentialCandidate,
        ...GitHubCopilotCredentialCandidate[],
      ]): Effect.Effect<GitHubCopilotUsageLimits, never, HttpClient.HttpClient | Digest.Digest> => {
        const isLast = !Arr.isReadonlyArrayNonEmpty(others);
        return Effect.gen(function* () {
          const endpoints = resolveGitHubEndpoints(candidate.host);
          const tokenHash = endpoints
            ? yield* sha256Hex(`github-copilot\0${endpoints.host}\0token\0${candidate.token}`)
            : undefined;
          const limits = yield* readSingleCandidate({
            candidate,
            now,
            checkedAt,
            providerIds: input.providerIds,
          }).pipe(Effect.timeout("8 seconds"));
          if (tokenHash && limits.credentialFingerprint) {
            yield* Ref.update(knownIdentities, (current) => {
              const next = new Map(current);
              next.set(tokenHash, limits.credentialFingerprint!);
              return next;
            });
          }
          return limits;
        }).pipe(
          Effect.catchIf(
            (error) => !isLast && isTokenRejected(error),
            () =>
              tryCandidates(
                others as [GitHubCopilotCredentialCandidate, ...GitHubCopilotCredentialCandidate[]],
              ),
          ),
          Effect.catch((error) =>
            Effect.gen(function* () {
              const endpoints = resolveGitHubEndpoints(candidate.host);
              const tokenHash = endpoints
                ? yield* sha256Hex(`github-copilot\0${endpoints.host}\0token\0${candidate.token}`)
                : undefined;
              const remembered = tokenHash
                ? (yield* Ref.get(knownIdentities)).get(tokenHash)
                : undefined;
              const fingerprint = isLast ? (remembered ?? tokenHash) : remembered;
              return {
                ...makeUnavailableUsageLimits({
                  checkedAt,
                  ...(isTokenRejected(error)
                    ? { reason: "unsupported", message: rejected }
                    : { reason: "probeFailed", message: failed }),
                }),
                ...(fingerprint ? { credentialFingerprint: fingerprint } : {}),
              } satisfies GitHubCopilotUsageLimits;
            }),
          ),
        );
      };

      return yield* tryCandidates(unique);
    });

    return { read };
  },
);
