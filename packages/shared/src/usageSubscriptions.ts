import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageBucket, UsageProviderKind } from "@t3tools/contracts/usage";

import type { LimitPresentations } from "./usageLimits.ts";
import {
  mergeUsage,
  type DailyTotals,
  type EnvironmentUsage,
  type HourlyTotals,
} from "./usageMerge.ts";

/**
 * How usage was matched to what pays for it. `account`: the one login of that provider on the
 * machine that recorded it. `plan`: a subscription an OpenCode account holds, named by the
 * provider that answered. `route`: an OpenCode provider no subscription on Limits covers.
 * `unknown`: no single login could be named.
 */
export type UsageSubscriptionKind = "account" | "plan" | "route" | "unknown";

export interface UsageSubscription {
  /** Equal for one login or one plan on every machine, as on Limits. */
  readonly key: string;
  readonly kind: UsageSubscriptionKind;
  readonly provider: UsageProviderKind;
  /** The instance's own name or the plan's; null leaves the provider's name. */
  readonly name: string | null;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  /** The OpenCode provider that answered, for `plan` and `route`. */
  readonly route: string | undefined;
  readonly accentColor: string | undefined;
}

export interface SubscriptionTotals {
  readonly subscription: UsageSubscription;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly costShare: number;
  readonly tokenShare: number;
  /** Labels of the environments whose usage counted. */
  readonly environments: readonly string[];
}

interface SeriesEntry {
  costUsd: number;
  totalTokens: number;
}

type SeriesTotals = ReadonlyMap<string, SeriesEntry>;

/** A day's totals with one entry per subscription key where `DailyTotals` has one per provider. */
export interface SubscriptionDailyTotals extends Omit<DailyTotals, "byProvider"> {
  readonly byProvider: SeriesTotals;
}

export interface SubscriptionHourlyTotals extends Omit<HourlyTotals, "byProvider"> {
  readonly byProvider: SeriesTotals;
}

export interface SubscriptionUsage {
  /** Highest cost first. */
  readonly subscriptions: readonly SubscriptionTotals[];
  readonly daily: readonly SubscriptionDailyTotals[];
  readonly hourly: readonly SubscriptionHourlyTotals[];
}

// OpenCode's own gateway answers as `opencode`; Limits lists its plan under another id.
const ROUTE_PLANS: Readonly<Record<string, string>> = { opencode: "opencode-console" };

/** Matches the account key Limits merges by, so one login is one subscription on both pages. */
function loginKey(provider: ServerProvider): string | null {
  const email = provider.auth.email?.trim().toLowerCase();
  if (email) return `${provider.driver}:${email}`;
  const fingerprint = provider.usageLimits?.credentialFingerprint;
  return fingerprint ? `${provider.driver}:credential:${fingerprint}` : null;
}

function plansHeld(providers: readonly ServerProvider[], planId: string) {
  const held = new Map<string, { readonly label: string; readonly provider: ServerProvider }>();
  for (const provider of providers) {
    if (provider.driver !== "opencode") continue;
    for (const subscription of provider.usageLimits?.subscriptions ?? []) {
      if (subscription.id !== planId || held.has(subscription.credentialFingerprint)) continue;
      held.set(subscription.credentialFingerprint, { label: subscription.label, provider });
    }
  }
  return held;
}

function resolver(
  providers: readonly ServerProvider[],
  everyProvider: readonly ServerProvider[],
  driverOf: (provider: UsageProviderKind) => string,
): (bucket: UsageBucket) => UsageSubscription {
  const resolved = new Map<string, UsageSubscription>();
  const unknown = (provider: UsageProviderKind): UsageSubscription => ({
    key: `${provider}:unknown`,
    kind: "unknown",
    provider,
    name: null,
    email: undefined,
    plan: undefined,
    route: undefined,
    accentColor: undefined,
  });

  const account = (provider: UsageProviderKind): UsageSubscription => {
    const driver = driverOf(provider);
    const instances = providers.filter((candidate) => candidate.driver === driver);
    const enabled = instances.filter((candidate) => candidate.enabled);
    const logins = new Map<string, ServerProvider>();
    for (const instance of enabled.length > 0 ? enabled : instances) {
      const key = loginKey(instance);
      if (key !== null && !logins.has(key)) logins.set(key, instance);
    }
    // Two logins write to places this cannot tell apart, so neither is credited.
    if (logins.size !== 1) return unknown(provider);
    const [[key, instance]] = [...logins] as [[string, ServerProvider]];
    return {
      key,
      kind: "account",
      provider,
      name: instance.displayName?.trim() || null,
      email: instance.auth.email?.trim() || undefined,
      plan: instance.auth.label,
      route: undefined,
      accentColor: instance.accentColor,
    };
  };

  const openCode = (route: string): UsageSubscription => {
    const planId = ROUTE_PLANS[route] ?? route;
    const here = plansHeld(providers, planId);
    // A key this machine no longer holds still paid for what it recorded.
    const held = here.size > 0 ? here : plansHeld(everyProvider, planId);
    if (held.size !== 1) {
      return { ...unknown("opencode"), key: `opencode:route:${route}`, kind: "route", route };
    }
    const [[fingerprint, { label, provider }]] = [...held] as [
      [string, { label: string; provider: ServerProvider }],
    ];
    return {
      key: `opencode:credential:${fingerprint}`,
      kind: "plan",
      provider: "opencode",
      name: label,
      email: undefined,
      plan: undefined,
      route,
      accentColor: provider.accentColor,
    };
  };

  return (bucket) => {
    const slash = bucket.provider === "opencode" ? bucket.model.indexOf("/") : -1;
    const cacheKey = slash > 0 ? `opencode/${bucket.model.slice(0, slash)}` : bucket.provider;
    let subscription = resolved.get(cacheKey);
    if (subscription === undefined) {
      subscription =
        bucket.provider !== "opencode"
          ? account(bucket.provider)
          : slash > 0
            ? openCode(bucket.model.slice(0, slash))
            : unknown("opencode");
      resolved.set(cacheKey, subscription);
    }
    return subscription;
  };
}

/**
 * The same usage `mergeUsage` totals per provider, per subscription instead. A provider's usage
 * goes to the login its machine has for it, and OpenCode's to the plan of the provider that
 * answered. History is credited to the login a machine has now.
 */
export function subscriptionUsage(
  environments: readonly EnvironmentUsage[],
  presentations: LimitPresentations,
  driverOf: (provider: UsageProviderKind) => string,
  expectedContractVersion: number,
): SubscriptionUsage {
  const everyProvider = [...presentations.values()].flatMap(
    (presentation) => presentation.serverConfig?.providers ?? [],
  );
  const subscriptions = new Map<string, UsageSubscription>();
  const keyOf = new Map<UsageBucket, string>();
  for (const environment of environments) {
    const resolve = resolver(
      presentations.get(environment.environmentId)?.serverConfig?.providers ?? [],
      everyProvider,
      driverOf,
    );
    for (const bucket of environment.summary.buckets) {
      const subscription = resolve(bucket);
      if (!subscriptions.has(subscription.key)) subscriptions.set(subscription.key, subscription);
      keyOf.set(bucket, subscription.key);
    }
  }

  const labels = new Map(environments.map(({ environmentId, label }) => [environmentId, label]));
  const totals: Array<Omit<SubscriptionTotals, "costShare" | "tokenShare">> = [];
  const daily = new Map<string, { byProvider: Map<string, SeriesEntry> } & SeriesEntry>();
  const hourly = new Map<
    string,
    { day: string; byProvider: Map<string, SeriesEntry> } & SeriesEntry
  >();
  for (const [key, subscription] of subscriptions) {
    // One merge per subscription keeps mergeUsage's rules for a directory two servers both read.
    const merged = mergeUsage(
      environments.map((environment) => ({
        ...environment,
        summary: {
          ...environment.summary,
          buckets: environment.summary.buckets.filter((bucket) => keyOf.get(bucket) === key),
        },
      })),
      expectedContractVersion,
    );
    if (merged.records === 0 && merged.totalTokens === 0 && merged.costUsd === 0) continue;
    totals.push({
      subscription,
      costUsd: merged.costUsd,
      totalTokens: merged.totalTokens,
      environments: merged.contributingEnvironments.flatMap((id) => labels.get(id) ?? []),
    });
    for (const { day, costUsd, totalTokens } of merged.daily) {
      const entry = daily.get(day) ?? { costUsd: 0, totalTokens: 0, byProvider: new Map() };
      entry.costUsd += costUsd;
      entry.totalTokens += totalTokens;
      entry.byProvider.set(key, { costUsd, totalTokens });
      daily.set(day, entry);
    }
    for (const { day, hourStart, costUsd, totalTokens } of merged.hourly) {
      const entry = hourly.get(hourStart) ?? {
        day,
        costUsd: 0,
        totalTokens: 0,
        byProvider: new Map(),
      };
      entry.costUsd += costUsd;
      entry.totalTokens += totalTokens;
      entry.byProvider.set(key, { costUsd, totalTokens });
      hourly.set(hourStart, entry);
    }
  }

  const costUsd = totals.reduce((sum, entry) => sum + entry.costUsd, 0);
  const totalTokens = totals.reduce((sum, entry) => sum + entry.totalTokens, 0);
  return {
    subscriptions: totals
      .map((entry) => ({
        ...entry,
        costShare: costUsd === 0 ? 0 : entry.costUsd / costUsd,
        tokenShare: totalTokens === 0 ? 0 : entry.totalTokens / totalTokens,
      }))
      .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens),
    daily: [...daily]
      .map(([day, entry]) => ({ day, ...entry }))
      .sort((a, b) => a.day.localeCompare(b.day)),
    hourly: [...hourly]
      .map(([hourStart, entry]) => ({ hourStart, ...entry }))
      .sort((a, b) => a.hourStart.localeCompare(b.hourStart)),
  };
}
