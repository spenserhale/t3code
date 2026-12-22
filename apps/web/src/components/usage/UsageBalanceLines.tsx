import { formatUsd } from "@t3tools/shared/usageFormat";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { useGT, useMessages } from "gt-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";

/**
 * The prepaid pay-as-you-go balance of a subscription: what is left, what is held and what the
 * month spent, and when the provider last read it. No meter — it is cash, not a quota.
 */
export function BalanceLines({
  accounts,
  now,
}: {
  readonly accounts: readonly LimitAccount[];
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const rows = accounts.flatMap((account) =>
    account.balance
      ? [
          {
            key: account.key,
            name: account.displayName ?? account.email,
            balance: account.balance,
            checkedAt: account.limits.checkedAt,
            hasWindows: account.limits.windows.length > 0,
          },
        ]
      : [],
  );
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums">
      {rows.map(({ key, name, balance, checkedAt, hasWindows }) => (
        <div key={key} className="flex flex-col gap-0.5">
          <p>
            {(rows.length > 1 || hasWindows) && name ? (
              <span className="font-medium text-foreground">{name}: </span>
            ) : null}
            {gt`${{ amount: formatUsd(balance.balanceUsd) }} left`}
          </p>
          {balance.heldUsd !== undefined || balance.monthSpendUsd !== undefined ? (
            <p>
              {[
                balance.heldUsd !== undefined
                  ? gt({
                      context: "prepaid money reserved by requests still running",
                    })`held ${{ amount: formatUsd(balance.heldUsd) }}`
                  : null,
                balance.monthSpendUsd !== undefined
                  ? gt({
                      context: "money spent so far this month",
                    })`${{ amount: formatUsd(balance.monthSpendUsd) }} this month`
                  : null,
              ]
                .filter((part) => part !== null)
                .join(" · ")}
            </p>
          ) : null}
          <p>
            {gt`Checked ${{ time: formatUpcomingTimestamp(checkedAt, timestampFormat, now, undefined, m) }}`}
          </p>
        </div>
      ))}
    </div>
  );
}
