/**
 * Splitting the Limits view into groups of subscription accounts, so quota that is not
 * interchangeable (personal and work, say) is never pooled. An account lands in the group it
 * was assigned, else under its email.
 * @module usageLimitGroups
 */
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";

import type { LimitSchedule } from "./usageLimitSchedule.ts";
import type { LimitAccount, LimitPresentations } from "./usageLimits.ts";

/** A client's grouping preference. It names accounts by email, so it stays on the device. */
export interface LimitGroupState {
  readonly enabled: boolean;
  /** Group name by `limitSubscriptionId`, kept while the account is out of sight. */
  readonly assignments: Readonly<Record<string, string>>;
  /** When the accounts are used: by group key, or by `limitAccountScheduleKey` for one account. */
  readonly schedules?: Readonly<Record<string, LimitSchedule>> | undefined;
  /** Subscriptions already given what was saved under an id they had before; never given it again. */
  readonly migrated?: readonly string[] | undefined;
  /**
   * Subscriptions the user marked as the same account: maps each merged account's
   * `limitSubscriptionId` to the canonical subscription id it merges into.
   */
  readonly merges?: Readonly<Record<string, string>> | undefined;
  /** Limits turned on or off for the sidebar's popup, by `limitGlanceKey`; the rest keep its default. */
  readonly glance?: Readonly<Record<string, boolean>> | undefined;
}

/** The longest group name kept; a longer one is cut to this. */
export const MAX_LIMIT_GROUP_NAME_LENGTH = 40;

export const NO_LIMIT_GROUPS: LimitGroupState = { enabled: false, assignments: {} };

export interface LimitGroup {
  readonly key: string;
  readonly kind: "named" | "email" | "other";
  /** The assigned name, the lowercased email, or the catch-all's label. */
  readonly name: string;
  readonly accounts: readonly LimitAccount[];
}

function accountEmail(account: LimitAccount): string | undefined {
  return account.email?.trim().toLowerCase() || undefined;
}

/** Before accounts carried an identity: the login, with nothing to tell workspaces apart. */
function legacyLimitSubscriptionId(account: LimitAccount): string {
  const email = accountEmail(account);
  if (email) return `${account.driver}:${email}`;
  return account.limits.credentialFingerprint
    ? `${account.driver}:credential:${account.limits.credentialFingerprint}`
    : account.key;
}

/**
 * The identity an assignment is stored under. It is the way accounts merge across
 * environments (login and workspace, else credential), so every environment names
 * a subscription the same way. A new key, or a gained email, is a new account.
 */
export function limitSubscriptionId(account: LimitAccount): string {
  return account.identity ?? legacyLimitSubscriptionId(account);
}

function compareNames(left: string, right: string): number {
  return left.toLowerCase().localeCompare(right.toLowerCase()) || left.localeCompare(right);
}

/**
 * Lists accounts for editing one row each: providers in the order given,
 * accounts within a provider by name, then subscription id, none of which
 * moves with quota data, so a refresh never reorders rows or swaps the
 * numbers given to accounts that share a name. Those get an ordinal.
 */
export function labelLimitAccounts(
  providers: ReadonlyArray<readonly LimitAccount[]>,
  nameOf: (account: LimitAccount) => string,
): ReadonlyArray<{ readonly account: LimitAccount; readonly label: string }> {
  const named = providers.flatMap((accounts) =>
    accounts
      .map((account) => ({ account, name: nameOf(account), id: limitSubscriptionId(account) }))
      .sort(
        (left, right) => compareNames(left.name, right.name) || compareNames(left.id, right.id),
      ),
  );
  const seen = new Map<string, number>();
  return named.map(({ account, name }) => {
    const sharing = named.filter((other) => other.name === name).length;
    const ordinal = (seen.get(name) ?? 0) + 1;
    seen.set(name, ordinal);
    return { account, label: sharing > 1 ? `${name} ${ordinal}` : name };
  });
}

export interface LimitGroupOf {
  readonly key: string;
  readonly kind: LimitGroup["kind"];
  readonly name: string;
}

/**
 * The group an account is in: the one it was assigned, else its email's, else
 * the rest. It holds whether or not the grouped view is on.
 */
export function limitGroupOf(
  account: LimitAccount,
  assignments: LimitGroupState["assignments"],
): LimitGroupOf {
  const assigned = assignments[limitSubscriptionId(account)]?.trim();
  if (assigned) return { key: `named:${assigned}`, kind: "named", name: assigned };
  const email = accountEmail(account);
  if (email) return { key: `email:${email}`, kind: "email", name: email };
  return { key: "other", kind: "other", name: "Other accounts" };
}

/**
 * Accounts split into the groups to draw, named groups first, then one per
 * email, then the accounts with neither. Each group pools separately, so pass
 * its accounts to `collectLimitPools` on their own.
 */
export function groupLimitAccounts(
  accounts: readonly LimitAccount[],
  assignments: LimitGroupState["assignments"],
): readonly LimitGroup[] {
  const named = new Map<string, LimitAccount[]>();
  const byEmail = new Map<string, LimitAccount[]>();
  const other: LimitAccount[] = [];
  const add = (groups: Map<string, LimitAccount[]>, name: string, account: LimitAccount) => {
    const list = groups.get(name);
    if (list) list.push(account);
    else groups.set(name, [account]);
  };
  for (const account of accounts) {
    const { kind, name } = limitGroupOf(account, assignments);
    if (kind === "named") add(named, name, account);
    else if (kind === "email") add(byEmail, name, account);
    else other.push(account);
  }
  const ordered = (kind: "named" | "email", groups: Map<string, LimitAccount[]>) =>
    [...groups]
      .sort(([left], [right]) => compareNames(left, right))
      .map(([name, accounts]): LimitGroup => ({ key: `${kind}:${name}`, kind, name, accounts }));
  return [
    ...ordered("named", named),
    ...ordered("email", byEmail),
    ...(other.length > 0
      ? [{ key: "other", kind: "other" as const, name: "Other accounts", accounts: other }]
      : []),
  ];
}

/**
 * Puts a subscription in a named group, or back with its email when the name
 * is blank. Naming a group is asking for the grouped view, so it turns it on.
 */
export function assignLimitGroup(
  state: LimitGroupState,
  subscriptionId: string,
  name: string,
): LimitGroupState {
  const trimmed = name.trim().slice(0, MAX_LIMIT_GROUP_NAME_LENGTH).trimEnd();
  const { [subscriptionId]: _previous, ...rest } = state.assignments;
  return trimmed
    ? { ...state, enabled: true, assignments: { ...rest, [subscriptionId]: trimmed } }
    : { ...state, assignments: rest };
}

/** Shows or hides the grouped view. Assignments survive being switched off. */
export function setLimitGroupsEnabled(state: LimitGroupState, enabled: boolean): LimitGroupState {
  return { ...state, enabled };
}

/** Every group name in use, to offer when assigning another account. */
export function limitGroupNames(assignments: LimitGroupState["assignments"]): readonly string[] {
  return [...new Set(Object.values(assignments))].sort(compareNames);
}

/** Where one account's own schedule is kept, ahead of its group's. */
export function limitAccountScheduleKey(subscriptionId: string): string {
  return `account:${subscriptionId}`;
}

/**
 * When an account is meant to be used: its own schedule, else its group's,
 * else none, which counts every hour. The groups need not be switched on.
 */
export function resolveLimitSchedule(
  state: LimitGroupState,
  account: LimitAccount,
): LimitSchedule | undefined {
  const schedules = state.schedules;
  if (schedules === undefined) return undefined;
  return (
    schedules[limitAccountScheduleKey(limitSubscriptionId(account))] ??
    schedules[limitGroupOf(account, state.assignments).key]
  );
}

/** Sets the schedule kept under a group key or account key; null takes it away. */
export function setLimitSchedule(
  state: LimitGroupState,
  key: string,
  schedule: LimitSchedule | null,
): LimitGroupState {
  const { [key]: _previous, ...rest } = state.schedules ?? {};
  const schedules = schedule === null ? rest : { ...rest, [key]: schedule };
  const { schedules: _schedules, ...others } = state;
  return Object.keys(schedules).length > 0 ? { ...others, schedules } : others;
}

/** Today's key of each hub account, mapped to the keys it had before. */
export type FormerHubAccountKeys = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * A hub account's key was `<source id>:<account>` before it named the hub instead: the hub's
 * endpoint, or the environment and source id for a hub on the environment's own machine.
 */
export function formerHubAccountKeys(presentations: LimitPresentations): FormerHubAccountKeys {
  const former = new Map<string, Set<string>>();
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        const tail = `${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;
        for (const hub of [`${environmentId}:${source.id}`, source.endpoint]) {
          if (hub === undefined) continue;
          const key = `${hub}:${tail}`;
          former.set(key, (former.get(key) ?? new Set()).add(`${source.id}:${tail}`));
        }
      }
    }
  }
  return former;
}

/**
 * Ids an account was saved under by builds that named it otherwise: its login, before accounts
 * told workspaces apart, and for an account without an email its key, which stood for it until
 * its server named its credential, and the key its hub account had (`formerHubAccountKeys`).
 */
function formerLimitSubscriptionIds(
  account: LimitAccount,
  hubKeys: FormerHubAccountKeys | undefined,
): readonly string[] {
  const login = legacyLimitSubscriptionId(account);
  if (accountEmail(account)) return [login];
  return [login, account.key, ...(hubKeys?.get(account.key) ?? [])];
}

/** One schedule, whatever order its fields were written in. */
const scheduleKey = (schedule: LimitSchedule) =>
  JSON.stringify([schedule.days, schedule.hours?.start, schedule.hours?.end, schedule.timeZone]);

/**
 * Gives each account the group and own schedule saved under an id it had before, once: what it
 * has is never overwritten, an id given them is never given them again (so what is taken away
 * stays away), and ids that disagree give none. The old entries stay saved, so a workspace seen
 * later still gets its login's.
 */
export function carryOverLimitGroups(
  state: LimitGroupState,
  accounts: readonly LimitAccount[],
  hubKeys?: FormerHubAccountKeys,
): LimitGroupState {
  const migrated = new Set(state.migrated);
  const assignments: Record<string, string> = { ...state.assignments };
  const schedules: Record<string, LimitSchedule> = { ...state.schedules };
  let changed = false;
  for (const account of accounts) {
    const id = limitSubscriptionId(account);
    if (migrated.has(id)) continue;
    const formers = formerLimitSubscriptionIds(account, hubKeys).filter((former) => former !== id);
    const groups = new Set(formers.flatMap((former) => state.assignments[former]?.trim() || []));
    const saved = new Map(
      formers.flatMap((former) => {
        const schedule = state.schedules?.[limitAccountScheduleKey(former)];
        return schedule ? [[scheduleKey(schedule), schedule] as const] : [];
      }),
    );
    if (groups.size === 0 && saved.size === 0) continue;
    migrated.add(id);
    changed = true;
    const [group] = groups;
    if (groups.size === 1 && group !== undefined) assignments[id] ??= group;
    const [schedule] = saved.values();
    if (saved.size === 1 && schedule !== undefined) {
      schedules[limitAccountScheduleKey(id)] ??= schedule;
    }
  }
  if (!changed) return state;
  return {
    ...state,
    assignments,
    ...(Object.keys(schedules).length > 0 ? { schedules } : {}),
    migrated: [...migrated],
  };
}

function accountSubscriptionPlan(account: LimitAccount): string | undefined {
  if (!("subscription" in account)) return undefined;
  return typeof account.subscription === "string" ? account.subscription : undefined;
}

/**
 * Whether two limit accounts can represent the same subscription: same provider
 * driver, and same sub-plan when a provider splits subscriptions apart.
 */
export function canMergeLimitAccounts(left: LimitAccount, right: LimitAccount): boolean {
  return (
    left.driver === right.driver && accountSubscriptionPlan(left) === accountSubscriptionPlan(right)
  );
}

/** Follows user-defined account merges to the canonical subscription id, breaking cycles deterministically. */
export function resolveMergedSubscriptionId(
  merges: LimitGroupState["merges"],
  subscriptionId: string,
): string {
  if (!merges) return subscriptionId;
  let current = subscriptionId;
  const path: string[] = [];
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    path.push(current);
    const next = merges[current]?.trim();
    if (!next || next === current) return current;
    current = next;
  }
  const cycle = path.slice(path.indexOf(current));
  return cycle.sort()[0] ?? current;
}

/** Flattens chains, drops blanks and self-loops, and omits the map when no merges remain. */
export function normalizeLimitAccountMerges(
  merges: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!merges) return undefined;
  const clean: Record<string, string> = {};
  for (const [source, target] of Object.entries(merges)) {
    const trimmedSource = source.trim();
    const trimmedTarget = target.trim();
    if (trimmedSource && trimmedTarget && trimmedSource !== trimmedTarget) {
      clean[trimmedSource] = trimmedTarget;
    }
  }
  const normalized: Record<string, string> = {};
  for (const source of Object.keys(clean)) {
    const root = resolveMergedSubscriptionId(clean, source);
    if (root !== source) normalized[source] = root;
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function withMerges(
  state: LimitGroupState,
  merges: Readonly<Record<string, string>> | undefined,
): LimitGroupState {
  const { merges: _previous, ...rest } = state;
  return merges ? { ...rest, merges } : rest;
}

function carryMergedMetadata(
  state: LimitGroupState,
  fromId: string,
  toId: string,
): Pick<LimitGroupState, "assignments" | "schedules"> {
  const fromGroup = state.assignments[fromId]?.trim();
  const toGroup = state.assignments[toId]?.trim();
  const assignments =
    fromGroup && !toGroup ? { ...state.assignments, [toId]: fromGroup } : state.assignments;
  const fromScheduleKey = limitAccountScheduleKey(fromId);
  const toScheduleKey = limitAccountScheduleKey(toId);
  const fromSchedule = state.schedules?.[fromScheduleKey];
  const toSchedule = state.schedules?.[toScheduleKey];
  const schedules =
    fromSchedule && !toSchedule
      ? { ...state.schedules, [toScheduleKey]: fromSchedule }
      : state.schedules;
  return schedules ? { assignments, schedules } : { assignments };
}

/**
 * Marks two subscription accounts as the same subscription by merging `sourceId`'s
 * cluster into `targetId`'s cluster. Preserves `sourceId`'s saved group and schedule
 * so unmerging restores them, while carrying them onto `targetId` when `targetId` has none.
 */
export function mergeLimitAccountIds(
  state: LimitGroupState,
  sourceId: string,
  targetId: string,
): LimitGroupState {
  const source = sourceId.trim();
  const target = targetId.trim();
  if (!source || !target) return state;
  const current = normalizeLimitAccountMerges(state.merges);
  const rootSource = resolveMergedSubscriptionId(current, source);
  const rootTarget = resolveMergedSubscriptionId(current, target);
  if (rootSource === rootTarget) return state;
  const nextMerges = normalizeLimitAccountMerges({ ...current, [rootSource]: rootTarget });
  const metadata = carryMergedMetadata(state, rootSource, rootTarget);
  const { schedules: _previousSchedules, ...withoutSchedules } = withMerges(state, nextMerges);
  return {
    ...withoutSchedules,
    assignments: metadata.assignments,
    ...(metadata.schedules ? { schedules: metadata.schedules } : {}),
  };
}

/**
 * Removes `accountId` from its merge cluster. When removing the canonical root of a
 * 3+ account cluster, promotes the next member to root and carries any group or schedule
 * the new root lacks.
 */
export function unmergeLimitAccountId(state: LimitGroupState, accountId: string): LimitGroupState {
  const id = accountId.trim();
  const current = normalizeLimitAccountMerges(state.merges);
  if (!id || !current) return state;
  if (current[id] !== undefined) {
    const { [id]: _removed, ...rest } = current;
    return withMerges(state, normalizeLimitAccountMerges(rest));
  }
  const members = Object.keys(current)
    .filter((member) => current[member] === id)
    .sort();
  if (members.length === 0) return state;
  const next: Record<string, string> = { ...current };
  const [promoted, ...remaining] = members;
  if (promoted === undefined) return state;
  delete next[promoted];
  if (remaining.length === 0) {
    return withMerges(state, normalizeLimitAccountMerges(next));
  }
  for (const member of remaining) next[member] = promoted;
  const metadata = carryMergedMetadata(state, id, promoted);
  const { schedules: _previousSchedules, ...withoutSchedules } = withMerges(
    state,
    normalizeLimitAccountMerges(next),
  );
  return {
    ...withoutSchedules,
    assignments: metadata.assignments,
    ...(metadata.schedules ? { schedules: metadata.schedules } : {}),
  };
}

/** All subscription ids in `subscriptionId`'s merge cluster (root first), or empty when unmerged. */
export function mergedClusterIds(
  merges: LimitGroupState["merges"],
  subscriptionId: string,
): readonly string[] {
  const normalized = normalizeLimitAccountMerges(merges);
  if (!normalized) return [];
  const root = resolveMergedSubscriptionId(normalized, subscriptionId);
  const aliases = Object.keys(normalized)
    .filter((member) => normalized[member] === root)
    .sort();
  return aliases.length > 0 ? [root, ...aliases] : [];
}

function checkedAtMillis(account: LimitAccount): number {
  const millis = Date.parse(account.limits.checkedAt);
  return Number.isFinite(millis) ? millis : Number.NEGATIVE_INFINITY;
}

function overlayDefined<T extends LimitAccount>(oldestToNewest: readonly [T, ...T[]]): T {
  const merged: { -readonly [K in keyof T]: T[K] } = { ...oldestToNewest[0] };
  for (const candidate of oldestToNewest.slice(1)) {
    for (const key of Object.keys(candidate) as Array<keyof T>) {
      const value = candidate[key];
      if (value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

function mergeCompatibleAccounts<T extends LimitAccount>(
  members: readonly [T, ...T[]],
  targetId: string,
): T {
  const anchor = members.find((member) => limitSubscriptionId(member) === targetId) ?? members[0];
  const others = members.filter((member) => member !== anchor);
  const ordered = [anchor, ...others] as const;
  const freshestFirst = [...ordered].sort(
    (left, right) => checkedAtMillis(right) - checkedAtMillis(left),
  );
  const winner = freshestFirst[0] ?? anchor;
  const oldestToNewest = [...freshestFirst].reverse() as [T, ...T[]];
  const base = overlayDefined(oldestToNewest);

  const environments: Array<LimitAccount["environments"][number]> = [];
  for (const member of ordered) {
    for (const environment of member.environments) {
      if (!environments.some((seen) => seen.environmentId === environment.environmentId)) {
        environments.push(environment);
      }
    }
  }
  const hubEmail = ordered.some((member) => member.environments.length === 0 && member.email);
  const named = ordered.find((member) => member.displayName !== null) ?? anchor;
  const displayName =
    hubEmail &&
    named.displayName?.toLowerCase() === PROVIDER_DISPLAY_NAMES[anchor.driver]?.toLowerCase()
      ? null
      : named.displayName;
  const hubRedeem = freshestFirst.find(
    (member) => member.redeem && "sourceId" in member.redeem.input,
  )?.redeem;
  const creditSource = freshestFirst.find((member) => member.limits.resetCredits);

  return {
    ...base,
    key: anchor.key,
    identity: targetId,
    driver: anchor.driver,
    displayName,
    namedBy: named.namedBy,
    email: ordered.find((member) => member.email)?.email,
    plan: freshestFirst.find((member) => member.plan)?.plan ?? anchor.plan,
    accentColor: ordered.find((member) => member.accentColor)?.accentColor,
    environments,
    sourceLabel:
      environments.length > 0
        ? null
        : (ordered.find((member) => member.sourceLabel)?.sourceLabel ?? null),
    redeem:
      hubRedeem ??
      (creditSource
        ? creditSource.redeem
        : (winner.redeem ?? ordered.find((member) => member.redeem)?.redeem ?? null)),
    limits: {
      ...winner.limits,
      ...(creditSource?.limits.resetCredits
        ? { resetCredits: creditSource.limits.resetCredits }
        : { resetCredits: undefined }),
    },
  };
}

export interface MergedLimitAccountGroup<T extends LimitAccount = LimitAccount> {
  readonly account: T;
  readonly members: readonly T[];
}

/**
 * Combines accounts the user marked as the same subscription, preserving each
 * merged account's raw members so editing UIs can inspect and unmerge them.
 * Incompatible merges (different driver or subscription plan) are ignored safely.
 */
export function collectMergedLimitAccountGroups<T extends LimitAccount>(
  accounts: readonly T[],
  merges: LimitGroupState["merges"],
): readonly MergedLimitAccountGroup<T>[] {
  const normalized = normalizeLimitAccountMerges(merges);
  if (!normalized || accounts.length === 0) {
    return accounts.map((account) => ({ account, members: [account] }));
  }
  const rawById = new Map(accounts.map((account) => [limitSubscriptionId(account), account]));
  const buckets = new Map<string, { targetId: string; members: [T, ...T[]] }>();
  const claimedTargets = new Map<string, string>();
  for (const account of accounts) {
    const rawId = limitSubscriptionId(account);
    const resolved = normalized[rawId] ?? rawId;
    const targetAccount = resolved !== rawId ? rawById.get(resolved) : undefined;
    const compatibleTarget =
      targetAccount && !canMergeLimitAccounts(account, targetAccount) ? rawId : resolved;
    const planKey = `${account.driver}\0${accountSubscriptionPlan(account) ?? ""}`;
    const existingPlan = claimedTargets.get(compatibleTarget);
    const targetId =
      existingPlan !== undefined && existingPlan !== planKey ? rawId : compatibleTarget;
    claimedTargets.set(targetId, planKey);
    const bucketKey = `${targetId}\0${planKey}`;
    const bucket = buckets.get(bucketKey);
    if (bucket) bucket.members.push(account);
    else buckets.set(bucketKey, { targetId, members: [account] });
  }
  return [...buckets.values()].map(({ targetId, members }) => {
    if (members.length === 1) {
      const only = members[0];
      const account =
        limitSubscriptionId(only) === targetId ? only : { ...only, identity: targetId };
      return { account, members };
    }
    return { account: mergeCompatibleAccounts(members, targetId), members };
  });
}

/** Applies user-defined account merges so merged subscriptions pool and display once. */
export function applyLimitAccountMerges<T extends LimitAccount>(
  accounts: readonly T[],
  merges: LimitGroupState["merges"],
): readonly T[] {
  const normalized = normalizeLimitAccountMerges(merges);
  if (!normalized || accounts.length === 0) return accounts;
  return collectMergedLimitAccountGroups(accounts, normalized).map((entry) => entry.account);
}
