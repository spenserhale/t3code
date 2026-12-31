/**
 * Current windows grouped by consumption scope for each subscription, with a
 * tightest-window summary retained for callers that need a single figure.
 *
 * @module usageLimitsGlance
 */
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";

import {
  type LimitGroup,
  type LimitGroupState,
  groupLimitAccounts,
  labelLimitAccounts,
  limitSubscriptionId,
  resolveLimitSchedule,
} from "./usageLimitGroups.ts";
import { type DailyTokens, paceDetailFor } from "./usageLimitForecast.ts";
import type { LimitHistory } from "./usageLimitHistory.ts";
import { type WindowPace, windowPace } from "./usageLimitPace.ts";
import {
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  collectLimitPools,
  displayLimitWindows,
  remainingPercent,
} from "./usageLimits.ts";
import { cursorUsageWindowDetails, formatDuration, formatResetsIn } from "./usageLimitsCopy.ts";

export interface LimitGlanceRow {
  readonly account: LimitAccount;
  /** As `nameOf` gave it, numbered when another row in the section shares it. */
  readonly name: string;
  readonly pools: readonly LimitGlanceConsumption[];
  /** True when every usable quota on this row is exhausted (0% left). */
  readonly exhausted: boolean;
  /**
   * True when every window the account reports has reset since it was read, so
   * there is no current figure to show; the other fields are then null.
   */
  readonly resetSinceChecked: boolean;
  /** The tightest window still counting down, under the label Limits gives it. */
  readonly windowLabel: string | null;
  readonly remainingPercent: number | null;
  /** `resets in 2h 13m`, or null when the window has no reset. */
  readonly resetsIn: string | null;
  /** How the window is pacing against the account's schedule; null when it cannot be judged. */
  readonly pace: WindowPace | null;
}

export interface LimitGlanceWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly remainingPercent: number;
  readonly resetsIn: string | null;
  readonly resetsAt: number | null;
  readonly pace: WindowPace | null;
}

export interface LimitGlanceConsumption {
  readonly key: string;
  readonly label: string | null;
  readonly windows: readonly LimitGlanceWindow[];
}

const KIND_ORDER = { session: 0, weekly: 1, monthly: 2, other: 3 } as const;

const PERIOD_HIERARCHY: Partial<Record<ServerProviderUsageWindow["kind"], number>> = {
  session: 0,
  weekly: 1,
  monthly: 2,
};

/** Hides shorter periodic windows (e.g. 5h) blocked by an exhausted enclosing window (e.g. weekly). */
function hideBlockedShorterWindows(
  windows: readonly LimitGlanceWindow[],
): readonly LimitGlanceWindow[] {
  let blockingPeriod = -1;
  for (const window of windows) {
    const period = PERIOD_HIERARCHY[window.kind];
    if (period !== undefined && window.remainingPercent === 0 && period > blockingPeriod) {
      blockingPeriod = period;
    }
  }
  if (blockingPeriod <= 0) return windows;
  return windows.filter((window) => {
    const period = PERIOD_HIERARCHY[window.kind];
    return period === undefined || period >= blockingPeriod;
  });
}

function isPoolExhausted(pool: LimitGlanceConsumption): boolean {
  return pool.windows.some((window) => window.remainingPercent === 0);
}

function isRowExhausted(pools: readonly LimitGlanceConsumption[]): boolean {
  return (
    pools.length > 0 &&
    (pools.every(isPoolExhausted) ||
      pools.some((pool) => pool.key === "overall" && isPoolExhausted(pool)))
  );
}

function showInQuickView(account: LimitAccount, window: ServerProviderUsageWindow): boolean {
  return (
    window.id !== "zai_tools_monthly" &&
    !(account.driver === "claudeAgent" && window.id === "monthly_spend") &&
    (account.driver !== "antigravity" || /^gemini-(5h|weekly|quota)$/.test(window.id))
  );
}

type LimitGlanceMember = Pick<LimitPoolMember, "account" | "window">;

function limitGlanceKey({ account, window }: LimitGlanceMember): string {
  return `${limitSubscriptionId(account)}#${window.id}`;
}

/** Whether the popup lists this limit: as it was set on Limits, else by default. */
export function isInLimitGlance(groups: LimitGroupState, member: LimitGlanceMember): boolean {
  return groups.glance?.[limitGlanceKey(member)] ?? showInQuickView(member.account, member.window);
}

/** Puts limits in the popup or takes them out. One set back to its default is no longer kept. */
export function setInLimitGlance(
  groups: LimitGroupState,
  members: readonly LimitGlanceMember[],
  shown: boolean,
): LimitGroupState {
  const next: Record<string, boolean> = { ...groups.glance };
  for (const member of members) {
    const key = limitGlanceKey(member);
    if (shown === showInQuickView(member.account, member.window)) delete next[key];
    else next[key] = shown;
  }
  const { glance: _previous, ...rest } = groups;
  return Object.keys(next).length > 0 ? { ...rest, glance: next } : rest;
}

/** What a label says is metered, without the period it ends in; null when it names only a period. */
function meteredName(label: string): string | null {
  // Older servers put a dot between the two.
  const dot = label.lastIndexOf(" · ");
  if (dot > 0) return label.slice(0, dot);
  return label.match(/^(.+) (?:session|weekly|monthly|quota)$/i)?.[1] ?? null;
}

function consumptionScope(
  account: LimitAccount,
  window: ServerProviderUsageWindow,
  limitPool: LimitPool | undefined,
) {
  if (account.driver === "cursor") {
    const details = limitPool ? cursorUsageWindowDetails(window.id, limitPool) : undefined;
    return { key: window.id, label: details?.label ?? window.label };
  }
  const name = meteredName(window.label);
  if (account.driver === "antigravity") {
    return {
      key: window.id.replace(/-(5h|weekly|quota)$/, ""),
      // Only the primary family, Gemini, is reported by its period alone.
      label: name ?? (window.kind === "other" ? window.label : "Gemini"),
    };
  }
  if (account.driver === "claudeAgent" && window.id.startsWith("seven_day_")) {
    return { key: window.id, label: window.label.replace(/^Weekly · /, "") };
  }
  // One the popup leaves out by default says nothing of itself by its period.
  if (window.kind === "other" || !showInQuickView(account, window)) {
    return { key: window.id, label: window.label };
  }
  // Codex's credit cap is an allowance of its own beside a plan window of the same period.
  if (
    account.driver === "codex" &&
    window.id === "individual" &&
    account.limits.windows.some((other) => other.id !== window.id && other.kind === window.kind)
  ) {
    return { key: window.id, label: window.label };
  }
  return name === null
    ? { key: "overall", label: null }
    : { key: name, label: name === account.displayName ? null : name };
}

function periodLabel(window: ServerProviderUsageWindow) {
  if (window.kind === "session") {
    if (window.windowDurationMins && window.windowDurationMins % 60 === 0) {
      return `${window.windowDurationMins / 60}-hour`;
    }
    return window.windowDurationMins
      ? `${formatDuration(window.windowDurationMins * 60_000)} window`
      : (window.label.match(/(?:^| · )(\d+)[- ]hours?$/i)?.[0].replace(/^ · /, "") ?? "Session");
  }
  if (window.kind === "weekly") return "Weekly";
  if (window.kind === "monthly") return "Monthly";
  return "Quota";
}

function consumptionPools(
  account: LimitAccount,
  limitPool: LimitPool | undefined,
  windows: readonly ServerProviderUsageWindow[],
  paceOf: (window: ServerProviderUsageWindow) => WindowPace | null,
  now: number,
): readonly LimitGlanceConsumption[] {
  const pools = new Map<
    string,
    { key: string; label: string | null; windows: LimitGlanceWindow[] }
  >();
  for (const window of windows) {
    const scope = consumptionScope(account, window, limitPool);
    // Distinct ids of the same kind are separate quotas even if their display labels coincide.
    const key = pools.get(scope.key)?.windows.some((entry) => entry.kind === window.kind)
      ? `${scope.key}:${window.id}`
      : scope.key;
    const pool = pools.get(key) ?? { ...scope, key, windows: [] };
    const at = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
    pool.windows.push({
      id: window.id,
      kind: window.kind,
      label: periodLabel(window),
      remainingPercent: remainingPercent(window),
      resetsIn: formatResetsIn(window, now),
      resetsAt: Number.isFinite(at) ? at : null,
      pace: paceOf(window),
    });
    pools.set(key, pool);
  }
  return [...pools.values()]
    .sort((left, right) => Number(right.label === null) - Number(left.label === null))
    .map((pool) => ({
      ...pool,
      label: pool.label ?? (pools.size > 1 ? "Overall" : null),
      windows: hideBlockedShorterWindows(
        pool.windows.sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind]),
      ),
    }));
}

export interface LimitGlanceSection {
  /** The group the rows belong to, or null for the one list drawn without groups. */
  readonly group: LimitGroup | null;
  readonly rows: readonly LimitGlanceRow[];
}

export interface LimitGlance {
  readonly sections: readonly LimitGlanceSection[];
  /** The oldest readable read among the rows, so the summary never claims to be fresher than it is. */
  readonly checkedAt: string | null;
}

/**
 * `checked 3m ago`, or `checked just now` for a read from the last minute or
 * one a skewed clock dates ahead of this one. Null when `checkedAt` is not a
 * date, as it is only a string on the wire.
 */
export function formatCheckedAgo(checkedAt: string, now: number): string | null {
  const readAt = Date.parse(checkedAt);
  if (!Number.isFinite(readAt)) return null;
  const age = now - readAt;
  return age >= 60_000 ? `checked ${formatDuration(age)} ago` : "checked just now";
}

/** A reset before `now` happened after the window was read, so what it reported is out of date. */
function hasReset(window: ServerProviderUsageWindow, now: number): boolean {
  if (window.resetsAt === undefined) return false;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) && at < now;
}

/**
 * Sections follow Limits' account grouping, with subscriptions ordered by
 * their soonest current non-session reset, falling back to a session reset
 * when that is the only known clock. Cursor's combined allowance is hidden by
 * the whole section, with a fallback when an account has no visible live window.
 */
export function collectLimitGlance(
  accounts: readonly LimitAccount[],
  groups: LimitGroupState,
  now: number,
  nameOf: (account: LimitAccount) => string,
  /** What pace is judged by beyond the schedule: recorded clearings, and token history for the usual pattern. */
  extras: {
    readonly history?: LimitHistory | undefined;
    readonly dailyTokens?:
      | ((account: LimitAccount) => readonly DailyTokens[] | undefined)
      | undefined;
  } = {},
): LimitGlance {
  const section = (group: LimitGroup | null, members: readonly LimitAccount[]) => {
    const pools = collectLimitPools(members, now);
    const shown = new Map<string, ServerProviderUsageWindow[]>();
    const reported = new Map<string, ServerProviderUsageWindow[]>();
    const add = (
      into: Map<string, ServerProviderUsageWindow[]>,
      members: readonly LimitPoolMember[],
    ) => {
      for (const { account, window } of members) {
        if (!isInLimitGlance(groups, { account, window })) continue;
        const list = into.get(account.key);
        if (list) list.push(window);
        else into.set(account.key, [window]);
      }
    };
    for (const pool of pools) {
      for (const { members } of pool.windows) add(reported, members);
      const listed = displayLimitWindows(pool);
      for (const { members } of listed) add(shown, members);
      // With everything Limits lists for an account turned off, a total it does not list stays out too.
      for (const { account } of listed.flatMap(({ members }) => members)) {
        if (!shown.has(account.key)) reported.delete(account.key);
      }
    }
    // Equal shares left go to the window Limits lists first: session, weekly, monthly, then the rest.
    const tightest = (windows: readonly ServerProviderUsageWindow[] = []) =>
      windows
        .filter((candidate) => !hasReset(candidate, now))
        .sort((left, right) => remainingPercent(left) - remainingPercent(right))[0];
    return {
      group,
      rows: labelLimitAccounts(
        pools.map((pool) => pool.accounts.filter((account) => reported.has(account.key))),
        nameOf,
      )
        .flatMap(({ account, label }): LimitGlanceRow[] => {
          if (!reported.has(account.key)) return [];
          const schedule = resolveLimitSchedule(groups, account);
          const live = (shown.get(account.key) ?? []).filter((entry) => !hasReset(entry, now));
          const current =
            live.length > 0
              ? live
              : (reported.get(account.key) ?? []).filter((entry) => !hasReset(entry, now));
          const pool = pools.find((candidate) => candidate.driver === account.driver);
          const nested = consumptionPools(
            account,
            pool,
            current,
            (window) =>
              windowPace(
                window,
                now,
                schedule,
                paceDetailFor({ account, window, schedule, now, ...extras }),
              ),
            now,
          );
          // A window Limits hides still counts when none it shows is left to read.
          const window = tightest(shown.get(account.key)) ?? tightest(reported.get(account.key));
          // Every window the account reports has reset since it was read.
          if (!window) {
            return [
              {
                account,
                name: label,
                pools: [],
                exhausted: false,
                resetSinceChecked: true,
                windowLabel: null,
                remainingPercent: null,
                resetsIn: null,
                pace: null,
              },
            ];
          }
          const details =
            pool?.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool) : undefined;
          return [
            {
              account,
              name: label,
              pools: nested,
              exhausted: isRowExhausted(nested),
              resetSinceChecked: false,
              windowLabel: details?.label ?? window.label,
              remainingPercent: remainingPercent(window),
              resetsIn: formatResetsIn(window, now),
              pace:
                nested.flatMap((pool) => pool.windows).find((entry) => entry.id === window.id)
                  ?.pace ?? null,
            },
          ];
        })
        .sort((left, right) => {
          // Session windows reset every few hours, so they would always outrank
          // the weekly or monthly reset that dates the subscription.
          const nextReset = (row: LimitGlanceRow) => {
            const windows = row.pools.flatMap((pool) => pool.windows);
            const known = windows.filter((window) => window.resetsAt !== null);
            const longer = known.filter((window) => window.kind !== "session");
            const candidates = longer.length > 0 ? longer : known;
            return candidates.length > 0
              ? Math.min(...candidates.map((window) => window.resetsAt ?? Infinity))
              : Infinity;
          };
          return nextReset(left) - nextReset(right);
        }),
    };
  };
  const sections = (
    groups.enabled
      ? groupLimitAccounts(accounts, groups.assignments).map((group) =>
          section(group, group.accounts),
        )
      : [section(null, accounts)]
  ).filter((candidate) => candidate.rows.length > 0);
  const [checkedAt = null] = sections
    .flatMap((candidate) => candidate.rows.map((row) => row.account.limits.checkedAt))
    .filter((value) => Number.isFinite(Date.parse(value)))
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return { sections, checkedAt };
}
