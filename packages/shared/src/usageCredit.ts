// oxlint-disable effecttsgo/global-date -- The reset date is a calendar day in the viewer's zone, via Intl.
import type { ServerProviderUsageCredit } from "@t3tools/contracts/providerUsageLimits";

import { formatUsd } from "./usageFormat.ts";

/** A plan's round figures read as "$60", what was spent as "$18.80". */
function formatPlanUsd(value: number): string {
  return Number.isInteger(value) ? `$${value.toLocaleString("en-US")}` : formatUsd(value);
}

/** Whether a subscription's credit pool describes `windowId` (all windows when unscoped). */
export function creditAppliesToWindow(
  credit: ServerProviderUsageCredit,
  windowId: string,
): boolean {
  return credit.windowId === undefined || credit.windowId === windowId;
}

/**
 * One line about a subscription's credit pool, as parts to join with a separator: what the period
 * has used, what is left and when it expires, what that use would cost at OpenRouter's
 * zero-data-retention rates, what the plan costs, and any bought credit left.
 */
export function creditSummary(
  credit: ServerProviderUsageCredit,
  options: { readonly timeZone?: string } = {},
): ReadonlyArray<string> {
  const spentUsd = Math.max(0, credit.allowanceUsd - credit.balanceUsd);
  const periodEnd = credit.periodEnd === undefined ? null : new Date(credit.periodEnd);
  const left = `${formatUsd(credit.balanceUsd)} left`;
  const day = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  });
  const parts = [`${formatUsd(spentUsd)} of ${formatPlanUsd(credit.allowanceUsd)} used`];
  if (
    credit.creditsUsed !== undefined &&
    credit.creditsAllowance !== undefined &&
    credit.creditsAllowance > 0
  ) {
    parts.push(
      `${Math.round(credit.creditsUsed).toLocaleString("en-US")} / ${Math.round(credit.creditsAllowance).toLocaleString("en-US")} AI credits`,
    );
  }
  parts.push(
    periodEnd === null || Number.isNaN(periodEnd.getTime())
      ? left
      : `${left}, expires ${day.format(periodEnd)}`,
  );
  if (credit.openRouterValueUsd !== undefined) {
    parts.push(`≈ ${formatUsd(credit.openRouterValueUsd)} at OpenRouter private rates`);
  }
  if (credit.planPriceUsd !== undefined) parts.push(`plan ${formatPlanUsd(credit.planPriceUsd)}`);
  if (credit.overageCapUsd !== undefined && credit.overageCapUsd > 0) {
    parts.push(
      credit.overageSpentUsd !== undefined && credit.overageSpentUsd > 0
        ? `${formatUsd(credit.overageSpentUsd)} of ${formatPlanUsd(credit.overageCapUsd)} overage`
        : `${formatPlanUsd(credit.overageCapUsd)} overage cap`,
    );
  }
  if (credit.purchasedBalanceUsd !== undefined && credit.purchasedBalanceUsd > 0) {
    parts.push(`${formatPlanUsd(credit.purchasedBalanceUsd)} purchased credit`);
  }
  return parts;
}
