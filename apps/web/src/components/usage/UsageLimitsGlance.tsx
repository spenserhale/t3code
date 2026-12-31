import { applyLimitAccountMerges } from "@t3tools/shared/usageLimitGroups";
import type { LimitAccount, LimitPresentations } from "@t3tools/shared/usageLimits";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  collectLimitGlance,
  formatCheckedAgo,
  type LimitGlanceWindow,
} from "@t3tools/shared/usageLimitsGlance";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, ArrowRightIcon, RotateCcwIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { InlineButton } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useDailyTokens } from "./usageLimitDailyTokens";
import { useUsageLimitHistory } from "./usageLimitHistoryStore";
import { formatRunOut } from "./usageLimitRunOut";
import { LimitGroupName, useCarriedLimitGroups } from "./UsageLimitGroupSections";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import { UsageResetTicketBadge } from "./UsageResetTicketBadge";

function WindowMeter({
  window,
  now,
  paired,
  dimmed,
  ticketBadge,
}: {
  readonly window: LimitGlanceWindow;
  readonly now: number;
  readonly paired: boolean;
  readonly dimmed: boolean;
  readonly ticketBadge: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const expected = window.pace
    ? Math.max(0, Math.min(100, 100 - window.pace.expectedUsedPercent))
    : null;
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const outlook = window.pace?.outlook;
  const runsOutIn = outlook?.kind === "runsOut" ? outlook.inMs : null;
  const exhausted = window.remainingPercent === 0;
  const warning = !exhausted && runsOutIn !== null;
  const resetTimeUnreported = gt`Reset time unreported`;
  const description = [
    gt`${{ remaining: window.remainingPercent }}% left`,
    expected === null ? null : gt`${{ expected: Math.round(expected) }}% expected left by now`,
    window.resetsIn ?? resetTimeUnreported,
    runsOutIn === null
      ? null
      : gt`May run out ${{ time: formatUpcomingTimestamp(new Date(now + runsOutIn).toISOString(), timestampFormat, now, undefined, m) }}`,
  ]
    .filter((part) => part !== null)
    .join(". ");
  return (
    <div
      className={cn(
        "grid min-w-0 items-center gap-x-1.5 gap-y-1",
        paired ? "grid-cols-[minmax(0,1fr)_auto_auto]" : "grid-cols-[auto_minmax(0,1fr)_auto_auto]",
      )}
    >
      <span
        className={cn(
          "col-start-1 row-start-1 text-2xs text-muted-foreground",
          paired ? "col-span-3 wrap-anywhere" : "whitespace-nowrap",
        )}
      >
        {paired && window.kind === "session" ? window.label.replace(/-hour$/, "h") : window.label}
      </span>
      <span
        className={cn(
          "inline-flex items-center justify-end gap-1.5 font-medium whitespace-nowrap tabular-nums",
          paired ? "col-start-2 row-start-2" : "col-start-3 row-start-1",
          exhausted
            ? "text-destructive-foreground"
            : warning
              ? dimmed
                ? "text-warning-foreground/70"
                : "text-warning-foreground"
              : dimmed
                ? "text-muted-foreground"
                : "text-foreground",
        )}
      >
        {window.remainingPercent}%{ticketBadge}
      </span>
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              className={cn(
                "relative block min-w-3",
                paired ? "col-start-1 row-start-2" : "col-start-2 row-start-1",
              )}
              role="meter"
              aria-label={window.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={window.remainingPercent}
              aria-valuetext={description}
            />
          }
        >
          <span
            className={cn(
              "block h-1 overflow-hidden rounded-full",
              exhausted ? "bg-destructive/15" : "bg-muted",
            )}
          >
            <span
              className={cn(
                "block h-full rounded-full",
                warning
                  ? dimmed
                    ? "bg-warning-foreground/50"
                    : "bg-warning-foreground"
                  : dimmed
                    ? "bg-muted-foreground/35"
                    : "bg-foreground/60",
              )}
              style={{ width: `${window.remainingPercent}%` }}
            />
          </span>
          {expected === null ? null : (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 rounded-full",
                exhausted || dimmed ? "bg-muted-foreground/50" : "bg-foreground",
              )}
              style={{ left: `${expected}%` }}
            />
          )}
        </TooltipTrigger>
        <TooltipPopup side="top">{description}</TooltipPopup>
      </Tooltip>
      <div
        className={cn(
          "flex items-center justify-end gap-0.5 text-2xs whitespace-nowrap text-muted-foreground tabular-nums",
          paired ? "col-start-3 row-start-2" : "col-start-4 row-start-1",
        )}
      >
        <RotateCcwIcon aria-hidden className="size-2.5 shrink-0" />
        <span aria-label={window.resetsIn ?? resetTimeUnreported}>
          {window.resetsIn?.replace("resets in ", "") ?? "–"}
        </span>
      </div>
      {runsOutIn === null ? null : (
        <span
          className={cn(
            "flex items-center gap-1 text-2xs text-warning-foreground",
            paired ? "col-span-3 row-start-3" : "col-span-3 col-start-2 row-start-2",
          )}
        >
          <AlertTriangleIcon aria-hidden className="size-2.5 shrink-0" />
          {formatRunOut(runsOutIn, now, m)}
        </span>
      )}
    </div>
  );
}

/** The clock is sampled on open; hovering never starts a refresh or a timer. */
export function UsageLimitsGlance({
  accounts,
  presentations,
  onOpenLimits,
}: {
  readonly accounts: readonly LimitAccount[];
  readonly presentations: LimitPresentations;
  readonly onOpenLimits: () => void;
}) {
  const gt = useGT();
  const [now] = useState(() => Date.now());
  const [groups] = useCarriedLimitGroups(accounts, presentations);
  const merged = applyLimitAccountMerges(accounts, groups.merges);
  const history = useUsageLimitHistory();
  const dailyTokens = useDailyTokens(now);
  const { sections, checkedAt } = collectLimitGlance(
    merged,
    groups,
    now,
    (account) =>
      account.displayName ?? providerClients.get(account.driver)?.label ?? String(account.driver),
    { history, dailyTokens },
  );
  const checked = checkedAt ? formatCheckedAgo(checkedAt, now) : null;
  return (
    <div className="@container flex max-h-[calc(var(--available-height)-1rem)] min-h-0 flex-col gap-2 text-left text-xs">
      <header className="flex shrink-0 items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-foreground">{gt`Limits`}</span>
        {checked ? (
          <span className="text-2xs text-muted-foreground tabular-nums">{checked}</span>
        ) : null}
      </header>
      <div className="min-h-0 space-y-2 overflow-y-auto">
        {sections.length === 0 ? (
          <p className="text-muted-foreground">
            <T>Nothing to show here. Turn on Show in hover popup for a limit in Limits.</T>
          </p>
        ) : null}
        {sections.map(({ group, rows }) => (
          <section
            key={group?.key ?? "all"}
            aria-label={group?.kind === "email" ? gt`Account group` : (group?.name ?? gt`Accounts`)}
          >
            {group ? (
              <div className="mb-1 flex min-w-0 items-center gap-1.5 text-2xs font-medium text-muted-foreground">
                <LimitGroupName group={group} />
              </div>
            ) : null}
            <div className="divide-y divide-border/60">
              {rows.map((row) => {
                const credits = row.account.limits.resetCredits;
                const ticketBadge =
                  credits && credits.availableCount > 0 ? (
                    <UsageResetTicketBadge credits={credits} now={now} />
                  ) : null;
                const color =
                  normalizeProviderAccentColor(row.account.accentColor) ??
                  Object.values(PROVIDER_PRESENTATION).find(
                    (presentation) => presentation.driverKind === row.account.driver,
                  )?.color ??
                  "var(--foreground)";
                const railColor = row.exhausted
                  ? `color-mix(in srgb, ${color} 28%, transparent)`
                  : color;
                return (
                  <div key={row.account.key} className="py-1 first:pt-0 last:pb-0">
                    <div
                      role="group"
                      aria-label={row.name}
                      data-exhausted={row.exhausted ? "true" : undefined}
                      className="min-w-0 border-l-2 pl-2.5"
                      style={{ borderColor: railColor }}
                    >
                      {row.resetSinceChecked ? (
                        <div className="grid grid-cols-1 items-center gap-x-2.5 gap-y-0.5 py-0.5 @lg:grid-cols-[8.25rem_minmax(0,1fr)]">
                          <span className="font-medium wrap-anywhere text-foreground">
                            {row.name}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground">
                            <T>Reset since checked</T>
                            {ticketBadge}
                          </span>
                        </div>
                      ) : (
                        <div className="min-w-0">
                          {row.pools.map((pool, index) => {
                            const scope = pool.label?.startsWith(`${row.name} `)
                              ? pool.label.slice(row.name.length + 1)
                              : pool.label;
                            const showScope =
                              scope !== null &&
                              !(row.pools.length === 1 && row.name.includes(scope));
                            return (
                              <div
                                key={pool.key}
                                className="grid min-w-0 items-center gap-x-2.5 gap-y-0.5 py-0.5 @lg:grid-cols-[8.25rem_minmax(0,1fr)]"
                              >
                                <div
                                  className={cn(
                                    "flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5",
                                    index > 0 && "pl-3",
                                  )}
                                >
                                  {index === 0 ? (
                                    <span
                                      className={cn(
                                        "font-medium wrap-anywhere",
                                        row.exhausted ? "text-muted-foreground" : "text-foreground",
                                      )}
                                    >
                                      {row.name}
                                    </span>
                                  ) : (
                                    <span
                                      aria-hidden
                                      className="size-1 shrink-0 self-center rounded-full"
                                      style={{ backgroundColor: railColor }}
                                    />
                                  )}
                                  {showScope ? (
                                    <span className="text-2xs wrap-anywhere text-muted-foreground">
                                      {index === 0 ? "· " : ""}
                                      {scope}
                                    </span>
                                  ) : null}
                                </div>
                                <div
                                  className={cn(
                                    "grid min-w-0 grid-cols-[var(--glance-columns)] gap-x-2.5 gap-y-1",
                                    pool.windows.length > 1 &&
                                      "@max-md:grid-cols-[minmax(6.25rem,1fr)_minmax(0,2fr)]",
                                    pool.windows.length > 2 &&
                                      "@max-md:[&>:nth-child(n+3)]:col-span-full",
                                  )}
                                  style={
                                    {
                                      "--glance-columns": pool.windows
                                        .map((window) =>
                                          window.kind === "session"
                                            ? "minmax(6.25rem,1fr)"
                                            : "minmax(0,2fr)",
                                        )
                                        .join(" "),
                                    } as CSSProperties
                                  }
                                >
                                  {pool.windows.map((window) => (
                                    <WindowMeter
                                      key={window.id}
                                      window={window}
                                      now={now}
                                      paired={pool.windows.length > 1}
                                      dimmed={row.exhausted}
                                      ticketBadge={
                                        index === 0 && window === pool.windows.at(-1)
                                          ? ticketBadge
                                          : null
                                      }
                                    />
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-1 w-3 rounded-full bg-foreground/60" />
          {gt({ context: "remaining usage" })`Left`}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-0.5 bg-foreground" />
          <T>Expected left now</T>
        </span>
        <span>
          <T>– not started / unavailable</T>
        </span>
        <InlineButton tone="muted" className="ml-auto" onClick={onOpenLimits}>
          {gt`Open limits`}
          <ArrowRightIcon aria-hidden className="size-3" />
        </InlineButton>
      </div>
    </div>
  );
}
