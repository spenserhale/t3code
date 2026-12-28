import type { ServerProviderUsageBalance } from "@t3tools/contracts/providerUsageLimits";
import { formatUsd } from "@t3tools/shared/usageFormat";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { T, useGT, Var } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

// A pay-as-you-go subscription has no burn-down window; its balance is the whole line.
function AccountBalanceRow({
  name,
  balance,
  checkedAt,
}: {
  readonly name: string | null;
  readonly balance: ServerProviderUsageBalance;
  readonly checkedAt: string;
}) {
  const gt = useGT();
  const detail = [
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
  ].filter((part) => part !== null);
  return (
    <View className="gap-1">
      {name === null ? null : (
        <Text className="text-base font-t3-medium text-foreground">{name}</Text>
      )}
      <View className="flex-row items-baseline gap-1.5">
        <Text className="text-sm text-foreground-muted">
          <T>
            <Text className="text-base font-t3-medium tabular-nums text-foreground">
              <Var>{formatUsd(balance.balanceUsd)}</Var>
            </Text>{" "}
            left
          </T>
        </Text>
      </View>
      {detail.length > 0 ? (
        <Text className="text-sm tabular-nums text-foreground-muted">{detail.join(" · ")}</Text>
      ) : null}
      <Text className="text-xs text-foreground-tertiary">
        <T>
          As of{" "}
          <Var>
            {new Date(checkedAt).toLocaleString(undefined, {
              hour: "numeric",
              minute: "2-digit",
              month: "short",
              day: "numeric",
            })}
          </Var>
        </T>
      </Text>
    </View>
  );
}

/** What is left on each account that sells prepaid balance instead of a window. */
export function AccountBalanceRows({
  accounts,
  nameOf,
}: {
  readonly accounts: readonly LimitAccount[];
  readonly nameOf: (account: LimitAccount) => string;
}) {
  // The provider's heading already names its only account.
  const named = accounts.length > 1;
  return accounts.map((account) =>
    account.balance && account.limits.windows.length === 0 ? (
      <AccountBalanceRow
        key={account.key}
        name={named ? nameOf(account) : null}
        balance={account.balance}
        checkedAt={account.limits.checkedAt}
      />
    ) : null,
  );
}
