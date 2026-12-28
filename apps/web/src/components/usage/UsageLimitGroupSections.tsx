import {
  applyLimitAccountMerges,
  carryOverLimitGroups,
  formerHubAccountKeys,
  groupLimitAccounts,
  type LimitGroup,
  type LimitGroupState,
} from "@t3tools/shared/usageLimitGroups";
import {
  collectLimitPools,
  type LimitAccount,
  type LimitPool,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { cn } from "../../lib/utils";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { useUsageLimitGroups } from "./usageLimitGroupPreferences";
import { AccountChip, PoolSection } from "./UsageLimitsPooled";

interface LimitGroupPools {
  readonly group: LimitGroup;
  readonly pools: readonly LimitPool[];
}

/**
 * The saved groups, with each account given what was saved under an id it had before. That
 * is saved once, so it holds after the old id is gone, and every change starts from it, so a
 * carry-over not yet saved never undoes a choice. `presentations` are where `accounts` came from.
 */
export function useCarriedLimitGroups(
  accounts: readonly LimitAccount[],
  presentations: LimitPresentations,
) {
  const [saved, update] = useUsageLimitGroups();
  const hubKeys = formerHubAccountKeys(presentations);
  const groups = carryOverLimitGroups(saved, accounts, hubKeys);
  const carried = groups !== saved;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves what was carried over to localStorage
  useEffect(() => {
    if (carried) update((current) => carryOverLimitGroups(current, accounts, hubKeys));
  }, [carried, accounts, hubKeys, update]);
  const change = (next: (groups: LimitGroupState) => LimitGroupState) =>
    update((current) => next(carryOverLimitGroups(current, accounts, hubKeys)));
  return [groups, change] as const;
}

/**
 * The pools Limits draws. With groups on, each group pools only its own
 * accounts, so quota that is not interchangeable is never added up, and
 * `groupSections` holds them. `pools` is everything drawn; `ungroupedPools` is
 * what is drawn outside any group.
 */
export function useLimitPools(
  accounts: readonly LimitAccount[],
  presentations: LimitPresentations,
  now: number,
) {
  const [groups] = useCarriedLimitGroups(accounts, presentations);
  const merged = applyLimitAccountMerges(accounts, groups.merges);
  const groupSections = groups.enabled
    ? groupLimitAccounts(merged, groups.assignments).map((group) => ({
        group,
        pools: collectLimitPools(group.accounts, now),
      }))
    : null;
  const ungroupedPools = groupSections ? [] : collectLimitPools(merged, now);
  const pools = groupSections ? groupSections.flatMap((section) => section.pools) : ungroupedPools;
  return { pools, ungroupedPools, groupSections };
}

/**
 * A group's name for a heading. A group named by its email keeps the address
 * behind the chip until asked, as the account popovers do; `className` sizes
 * that address.
 */
export function LimitGroupName({
  group,
  className,
}: {
  readonly group: LimitGroup;
  readonly className?: string;
}) {
  const gt = useGT();
  return group.kind === "email" ? (
    <>
      <AccountChip email={group.name} />
      <RedactedSensitiveText
        value={group.name}
        ariaLabel={gt`Toggle group email visibility`}
        revealTooltip={gt`Click to reveal email`}
        hideTooltip={gt`Click to hide email`}
        className={cn("truncate font-sans", className)}
      />
    </>
  ) : (
    <span className="min-w-0 wrap-anywhere">{group.name}</span>
  );
}

/**
 * One group of accounts with its own provider pools, so quota that is not
 * interchangeable is never added up.
 */
function LimitGroupSection({
  group,
  pools,
  now,
}: {
  readonly group: LimitGroup;
  readonly pools: readonly LimitPool[];
  readonly now: number;
}) {
  return (
    <section className="flex flex-col gap-5">
      <h2 className="flex min-w-0 items-center gap-2 border-b border-border/60 pb-2 text-base font-semibold text-foreground">
        <LimitGroupName group={group} className="text-sm" />
      </h2>
      {pools.map((pool) => (
        <PoolSection key={pool.driver} pool={pool} now={now} heading="h3" />
      ))}
    </section>
  );
}

export function LimitGroupSections({
  sections,
  now,
}: {
  readonly sections: readonly LimitGroupPools[];
  readonly now: number;
}) {
  return sections.map(({ group, pools }) => (
    <LimitGroupSection key={group.key} group={group} pools={pools} now={now} />
  ));
}
