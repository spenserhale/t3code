import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";
import { part, plural, useGT } from "gt-react";
import { TicketIcon } from "lucide-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  reportedResetTicketExpiries,
  resetTicketExpiresSoon,
  resetTicketExpiry,
} from "./usageResetTickets";

export function UsageResetTicketBadge({
  credits,
  now,
}: {
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
}) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const count = credits.availableCount;
  const options = credits.options?.filter((option) => option.availableCount > 0) ?? [];
  const expiries = reportedResetTicketExpiries(credits);
  const expiring = expiries.some((expiry) => resetTicketExpiresSoon(expiry, now));
  const stale = expiries.some((expiry) => expiry <= now);
  const next = resetTicketExpiry(credits.nextExpiresAt);
  const showsNextInOptions =
    next !== null && options.some((option) => resetTicketExpiry(option.expiresAt) === next);
  const balance = gt`${plural(
    { count },
    { one: part`${{ count }} reset ticket banked`, other: part`${{ count }} reset tickets banked` },
  )}`;
  const expiryWarning = gt`At least one reset ticket expires within 7 days.`;
  const expiryLabel = (expiry: number | null) => {
    if (expiry === null) return gt`Expiry unreported`;
    const date = formatDateTimeTimestamp(new Date(expiry).toISOString(), timestampFormat);
    return expiry <= now ? gt`Last reported expiry was ${{ date }}` : gt`Next expires ${{ date }}`;
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            tabIndex={0}
            aria-label={expiring ? `${balance}. ${expiryWarning}` : balance}
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded-sm text-2xs font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-ring",
              expiring ? "text-warning-foreground" : "text-muted-foreground",
            )}
          />
        }
      >
        <TicketIcon className="size-3" aria-hidden />
        {count}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="flex flex-col gap-1.5">
          <div className="font-medium">{balance}</div>
          {expiring ? <div className="text-warning-foreground">{expiryWarning}</div> : null}
          {stale ? (
            <div className="text-muted-foreground">
              {gt`A reported expiry has passed. Refresh Limits for the current balance.`}
            </div>
          ) : null}
          {options.length > 0 ? (
            <ul className="space-y-1.5">
              {options.map((option) => (
                <li key={option.creditId} className="flex flex-col gap-0.5">
                  <span className="font-medium">
                    {gt`${{ label: option.label }} · ${{ count: option.availableCount }} left`}
                  </span>
                  <span>{option.description}</span>
                  <span className="text-muted-foreground">
                    {expiryLabel(resetTicketExpiry(option.expiresAt))}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {!showsNextInOptions && (next !== null || options.length === 0) ? (
            <div className="text-muted-foreground">{expiryLabel(next)}</div>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
