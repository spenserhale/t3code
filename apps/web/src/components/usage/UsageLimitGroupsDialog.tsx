import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  assignLimitGroup,
  canMergeLimitAccounts,
  collectMergedLimitAccountGroups,
  groupLimitAccounts,
  labelLimitAccounts,
  limitAccountScheduleKey,
  limitGroupNames,
  limitSubscriptionId,
  MAX_LIMIT_GROUP_NAME_LENGTH,
  mergeLimitAccountIds,
  mergedClusterIds,
  setLimitGroupsEnabled,
  setLimitSchedule,
  unmergeLimitAccountId,
} from "@t3tools/shared/usageLimitGroups";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitAccount,
} from "@t3tools/shared/usageLimits";
import { part, plural, T, useGT } from "gt-react";
import { MergeIcon } from "lucide-react";

import { environmentPresentations } from "../../state/presentation";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { DraftInput } from "../ui/draft-input";
import { Menu, MenuItem, MenuItemDetail, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { LimitGroupName, useCarriedLimitGroups } from "./UsageLimitGroupSections";
import { LimitScheduleField } from "./UsageLimitScheduleField";
import { AccountAvatar, pickerInitials } from "./UsageLimitsPooled";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const GROUP_NAMES_ID = "usage-limit-group-names";

function accountDisplayName(account: LimitAccount): string {
  return (
    account.displayName ?? providerClients.get(account.driver)?.label ?? String(account.driver)
  );
}

function accountWhereLabel(account: LimitAccount): string | null {
  if (account.environments.length > 0) {
    return account.environments.map((environment) => environment.label).join(", ");
  }
  return account.sourceLabel;
}

function accountWindowCadence(account: LimitAccount, gt: ReturnType<typeof useGT>): string | null {
  const kinds = new Set<string>();
  for (const window of account.limits.windows) {
    if (window.kind === "session") kinds.add(gt`Session`);
    else if (window.kind === "weekly") kinds.add(gt`Weekly`);
    else if (window.kind === "monthly") kinds.add(gt`Monthly`);
  }
  return kinds.size > 0 ? [...kinds].join(" · ") : null;
}

function accountSourceHint(account: LimitAccount, gt: ReturnType<typeof useGT>): string | null {
  const parts = [accountWhereLabel(account), accountWindowCadence(account, gt)].filter(
    (entry): entry is string => entry !== null,
  );
  return parts.length > 0 ? parts.join(" · ") : null;
}

function mergedMemberSummary(
  member: LimitAccount,
  groupDisplayName: string,
  gt: ReturnType<typeof useGT>,
): string {
  const name = accountDisplayName(member);
  const parts = [
    name !== groupDisplayName ? name : null,
    accountWhereLabel(member),
    accountWindowCadence(member, gt),
  ].filter((entry): entry is string => entry !== null);
  return parts.length > 0 ? parts.join(" · ") : name;
}

/**
 * Sets up the groups Limits is split into: the switch for the grouped view,
 * a group per account on show, schedules, and manual merges for accounts that
 * represent the same subscription. Each change applies as it is made; a name is
 * taken when its field is left, so a half-typed one never becomes a group.
 */
function UsageLimitGroupsDialog({
  selectedEnvironmentIds,
  hiddenProviders,
  now,
  onOpenChange,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly now: number;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  // Listed by provider as Limits draws them, but within one by name rather
  // than by reset time, so rows hold still as quota refreshes. Accounts that
  // share a name are numbered, so each field has a name of its own without an
  // email in an attribute.
  const idPrefix = useId();
  const hiddenDrivers = new Set(
    [...hiddenProviders].map((provider) => PROVIDER_PRESENTATION[provider].driverKind),
  );
  const rawShown = collectLimitAccounts(selected).filter(
    (account) => !hiddenDrivers.has(account.driver),
  );
  const [groups, onChange] = useCarriedLimitGroups(rawShown, selected);
  const mergedGroups = collectMergedLimitAccountGroups(rawShown, groups.merges);
  const membersById = new Map(
    mergedGroups.map((entry) => [limitSubscriptionId(entry.account), entry.members]),
  );
  const shown = mergedGroups.map((entry) => entry.account);
  const accounts = labelLimitAccounts(
    collectLimitPools(shown, now).map((pool) => pool.accounts),
    accountDisplayName,
  );
  // Schedules belong to these groups whether or not Limits is shown grouped.
  const groupList = groupLimitAccounts(shown, groups.assignments);
  const emailGroups = groupList.filter((group) => group.kind === "email");
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Account groups</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Each group gets its own section on Limits and pools only its own accounts. Accounts
              without a group are grouped by email. Merge accounts that share a subscription so they
              count once, and set schedules so pace and reminders skip idle hours.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <datalist id={GROUP_NAMES_ID}>
            {limitGroupNames(groups.assignments).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>
              <T>Group accounts on Limits</T>
            </span>
            <Switch
              checked={groups.enabled}
              onCheckedChange={(enabled) =>
                onChange((current) => setLimitGroupsEnabled(current, enabled))
              }
            />
          </label>
          {groupList.length > 0 ? (
            <section className="flex flex-col gap-2 border-t border-border/60 pt-4">
              <h3 className="text-sm font-medium text-foreground">
                <T>When each group is used</T>
              </h3>
              <ul className="flex flex-col gap-2">
                {groupList.map((group) => {
                  const label =
                    group.kind === "email"
                      ? gt`email group ${{ number: emailGroups.indexOf(group) + 1 }}`
                      : group.name;
                  return (
                    <li key={group.key} className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-foreground">
                        <LimitGroupName group={group} className="text-sm" />
                      </span>
                      <LimitScheduleField
                        label={label}
                        value={groups.schedules?.[group.key]}
                        onChange={(schedule) =>
                          onChange((current) => setLimitSchedule(current, group.key, schedule))
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          {accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No subscription accounts on the selected environments.</T>
            </p>
          ) : (
            <ul className="flex flex-col gap-3 border-t border-border/60 pt-4">
              {accounts.map(({ account, label }, index) => {
                const id = limitSubscriptionId(account);
                const labelId = `${idPrefix}-account-${index}`;
                const inputId = `${idPrefix}-group-${index}`;
                const members = membersById.get(id) ?? [account];
                const visibleMemberIds = new Set(members.map(limitSubscriptionId));
                const offlineMemberIds = mergedClusterIds(groups.merges, id).filter(
                  (memberId) => !visibleMemberIds.has(memberId),
                );
                const mergedCount = members.length + offlineMemberIds.length;
                const isMerged = mergedCount > 1;
                const mergeCandidates = accounts.filter((candidate) => {
                  const candidateId = limitSubscriptionId(candidate.account);
                  return candidateId !== id && canMergeLimitAccounts(account, candidate.account);
                });
                const where = accountWhereLabel(account);
                const cadence = account.email ? null : accountWindowCadence(account, gt);
                const baseName = accountDisplayName(account);
                const hasDetails = Boolean(account.email || account.plan || where || cadence);
                return (
                  <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className="flex size-5 shrink-0 items-center justify-center">
                      <AccountAvatar
                        account={account}
                        badgeText={pickerInitials(account, selected)}
                      />
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span id={labelId} className="truncate text-sm font-medium text-foreground">
                        {label}
                      </span>
                      {hasDetails ? (
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                          <RedactedSensitiveText
                            value={account.email}
                            ariaLabel={gt`Toggle account email visibility`}
                            revealTooltip={gt`Click to reveal email`}
                            hideTooltip={gt`Click to hide email`}
                            className="truncate"
                          />
                          {account.plan ? <span className="shrink-0">{account.plan}</span> : null}
                          {where ? <span className="truncate">{where}</span> : null}
                          {cadence ? <span className="shrink-0">{cadence}</span> : null}
                        </span>
                      ) : null}
                    </div>
                    <div className="w-40 shrink-0">
                      <DraftInput
                        size="compact"
                        value={groups.assignments[id] ?? ""}
                        id={inputId}
                        aria-label={gt`Group for`}
                        aria-labelledby={`${inputId} ${labelId}`}
                        list={GROUP_NAMES_ID}
                        placeholder={account.email?.trim() ? gt`By email` : gt`No group`}
                        maxLength={MAX_LIMIT_GROUP_NAME_LENGTH}
                        autoComplete="off"
                        spellCheck={false}
                        onCommit={(next) =>
                          onChange((current) => assignLimitGroup(current, id, next))
                        }
                      />
                    </div>
                    <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-2 ps-8">
                      <span className="text-xs text-muted-foreground">
                        <T>Schedule</T>
                      </span>
                      <LimitScheduleField
                        label={label}
                        inherits
                        value={groups.schedules?.[limitAccountScheduleKey(id)]}
                        onChange={(schedule) =>
                          onChange((current) =>
                            setLimitSchedule(current, limitAccountScheduleKey(id), schedule),
                          )
                        }
                      />
                      {mergeCandidates.length > 0 ? (
                        <div className="ms-auto">
                          <Menu>
                            <MenuTrigger
                              render={
                                <Button size="compact" variant="ghost">
                                  <MergeIcon aria-hidden className="size-3.5" />
                                  {isMerged ? gt`Merge another` : gt`Merge with…`}
                                </Button>
                              }
                            />
                            <MenuPopup align="end" width="content">
                              {mergeCandidates.map((candidate) => {
                                const candidateId = limitSubscriptionId(candidate.account);
                                const detail = accountSourceHint(candidate.account, gt);
                                return (
                                  <MenuItem
                                    key={candidateId}
                                    onClick={() =>
                                      onChange((current) =>
                                        mergeLimitAccountIds(current, candidateId, id),
                                      )
                                    }
                                  >
                                    <MenuItemLabel>{candidate.label}</MenuItemLabel>
                                    {detail ? <MenuItemDetail>{detail}</MenuItemDetail> : null}
                                  </MenuItem>
                                );
                              })}
                            </MenuPopup>
                          </Menu>
                        </div>
                      ) : null}
                    </div>
                    {isMerged ? (
                      <div className="flex basis-full flex-col gap-1.5 ps-8">
                        <span className="text-xs text-muted-foreground">
                          {gt`Merged from ${plural(
                            { count: mergedCount },
                            {
                              one: part`${{ count: mergedCount }} account`,
                              other: part`${{ count: mergedCount }} accounts`,
                            },
                          )}`}
                        </span>
                        <ul className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5">
                          {members.map((member) => {
                            const memberId = limitSubscriptionId(member);
                            const summary = mergedMemberSummary(member, baseName, gt);
                            return (
                              <li
                                key={memberId}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="min-w-0 truncate text-muted-foreground">
                                  {summary}
                                </span>
                                <Button
                                  size="compact"
                                  variant="ghost"
                                  aria-label={gt`Unmerge ${{ account: summary }}`}
                                  onClick={() =>
                                    onChange((current) => unmergeLimitAccountId(current, memberId))
                                  }
                                >
                                  {gt({ context: "verb, splits a merged account apart" })`Unmerge`}
                                </Button>
                              </li>
                            );
                          })}
                          {offlineMemberIds.map((offlineId, offlineIndex) => {
                            const offlineLabel =
                              offlineMemberIds.length > 1
                                ? gt`Offline or hidden account ${{ number: offlineIndex + 1 }}`
                                : gt`Offline or hidden account`;
                            return (
                              <li
                                key={offlineId}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="min-w-0 truncate text-muted-foreground">
                                  {offlineLabel}
                                </span>
                                <Button
                                  size="compact"
                                  variant="ghost"
                                  aria-label={gt`Unmerge ${{ account: offlineLabel }}`}
                                  onClick={() =>
                                    onChange((current) => unmergeLimitAccountId(current, offlineId))
                                  }
                                >
                                  {gt({ context: "verb, splits a merged account apart" })`Unmerge`}
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function UsageLimitGroupsButton({
  selectedEnvironmentIds,
  hiddenProviders,
  now,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly now: number;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="compact" variant="ghost" onClick={() => setOpen(true)}>
        {gt({ context: "usage limit account groups button" })`Groups`}
      </Button>
      {open ? (
        <UsageLimitGroupsDialog
          selectedEnvironmentIds={selectedEnvironmentIds}
          hiddenProviders={hiddenProviders}
          now={now}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}
