import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentUsageStatus } from "@t3tools/client-runtime/state/usage-selection";
import { USAGE_CONTRACT_VERSION, type UsageProviderKind } from "@t3tools/contracts/usage";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { subscriptionUsage } from "@t3tools/shared/usageSubscriptions";
import * as Schema from "effect/Schema";
import { plural, useGT, useLocale, useMessages } from "gt-react";
import { useState, type ComponentProps } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { UsageChartMetric, UsageProviderChart } from "./UsageProviderChart";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import { shownUsage, subscriptionRows, type SubscriptionRow } from "./UsageSubscriptions.logic";

const GROUPING_STORAGE_KEY = "t3code:usage-grouping:v1";
const UsageGrouping = Schema.Literals(["provider", "subscription"]);
const NONE_LOADING: ReadonlySet<string> = new Set();

const driverOf = (provider: UsageProviderKind) => PROVIDER_PRESENTATION[provider].driverKind;

function useUsageGrouping() {
  return useLocalStorage(GROUPING_STORAGE_KEY, "provider", UsageGrouping);
}

export function UsageGroupingSwitch() {
  const gt = useGT();
  const [grouping, setGrouping] = useUsageGrouping();
  return (
    <ToggleGroup
      aria-label={gt`Usage grouping`}
      variant="segmented"
      value={[grouping]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "provider" || value === "subscription") setGrouping(value);
      }}
    >
      <Toggle value="provider">{gt`Provider`}</Toggle>
      <Toggle value="subscription">{gt`Subscription`}</Toggle>
    </ToggleGroup>
  );
}

export interface SubscriptionView {
  /** Ranked by the metric on screen. */
  readonly rows: readonly SubscriptionRow[];
  /** The one subscription the chart is narrowed to, if any. */
  readonly selectedKey: string | null;
  readonly onToggle: (key: string) => void;
  readonly chart: Pick<
    ComponentProps<typeof UsageProviderChart>,
    "providers" | "series" | "caption" | "daily" | "hourly"
  >;
}

// Its own hook so that picking a row or changing the metric does not merge the usage again.
function useSubscriptionUsage(
  enabled: boolean,
  environments: readonly EnvironmentUsageStatus[],
  hiddenProviders: ReadonlySet<UsageProviderKind>,
) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  return enabled
    ? subscriptionUsage(
        shownUsage(environments, hiddenProviders),
        presentations,
        driverOf,
        USAGE_CONTRACT_VERSION,
      )
    : null;
}

/** Usage per subscription for the Usage page, or null while it groups by provider. */
export function useUsageSubscriptions({
  environments,
  hiddenProviders,
  metric,
  hourly,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly metric: UsageChartMetric;
  readonly hourly: boolean;
}): SubscriptionView | null {
  const gt = useGT();
  const m = useMessages();
  const [grouping] = useUsageGrouping();
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const usage = useSubscriptionUsage(grouping === "subscription", environments, hiddenProviders);
  if (usage === null) return null;

  // Colours go by cost so a subscription keeps its colour when the metric changes.
  const byCost = subscriptionRows(usage.subscriptions, m);
  const rows =
    metric === "cost"
      ? byCost
      : byCost.toSorted((left, right) => right.totals.totalTokens - left.totals.totalTokens);
  // A subscription that left the window or was filtered out no longer narrows the chart.
  const selected = rows.find((row) => row.key === pickedKey);
  const charted = selected === undefined ? rows : [selected];
  return {
    rows,
    selectedKey: selected?.key ?? null,
    onToggle: (key) => setPickedKey(key === selected?.key ? null : key),
    chart: {
      providers: charted.map((row) => row.key),
      series: charted,
      caption: hourly
        ? metric === "tokens"
          ? gt`Hourly processed tokens by subscription`
          : gt`Hourly cost by subscription`
        : metric === "tokens"
          ? gt`Daily processed tokens by subscription`
          : gt`Daily cost by subscription`,
      daily: usage.daily,
      hourly: usage.hourly,
    },
  };
}

/** Chart props that draw subscriptions in place of providers; nothing while grouped by provider. */
export function subscriptionChartProps(view: SubscriptionView | null, loading: boolean) {
  if (view === null) return undefined;
  return {
    ...view.chart,
    loadingProviders: loading ? new Set(view.chart.providers) : NONE_LOADING,
  };
}

export function UsageSubscriptionList({
  view,
  metric,
  loading,
}: {
  readonly view: SubscriptionView;
  readonly metric: UsageChartMetric;
  readonly loading: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const figureClass = cn("transition-opacity", loading && "opacity-40 delay-150");
  return view.rows.map((row) => {
    const { totals } = row;
    const selected = row.key === view.selectedKey;
    const share = formatPercent(
      metric === "cost" ? totals.costShare : totals.tokenShare,
      undefined,
      locale,
    );
    return (
      <SharedTooltipTrigger
        key={row.key}
        label={totals.environments.join(", ")}
        align="start"
        render={
          <button
            type="button"
            aria-pressed={selected}
            onClick={() => view.onToggle(row.key)}
            className={cn(
              "-mx-2 -my-1.5 flex flex-col gap-1 rounded-md px-2 py-1.5 text-left outline-none transition-[background-color,opacity] hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-muted/50",
              view.selectedKey !== null && !selected && "opacity-50",
            )}
          />
        }
      >
        <span className="flex items-baseline justify-between gap-4">
          <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: row.color }}
            />
            <ProviderInstanceIcon
              driverKind={row.driverKind}
              displayName={row.name}
              iconClassName="size-4"
            />
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate">{row.name}</span>
              {row.detail === null ? null : (
                <span className="shrink-100 truncate text-2xs text-muted-foreground">
                  {row.detail}
                </span>
              )}
            </span>
          </span>
          <span
            className={cn("shrink-0 text-sm font-medium text-foreground tabular-nums", figureClass)}
          >
            {metric === "cost"
              ? formatUsd(totals.costUsd, locale)
              : formatTokens(totals.totalTokens, locale)}
          </span>
        </span>
        <span className={cn("text-xs text-muted-foreground", figureClass)}>
          {metric === "cost"
            ? gt`${{ share }} of cost · ${{ tokens: formatTokens(totals.totalTokens, locale) }} ${plural(
                { n: Math.round(totals.totalTokens) },
                {
                  one: "token",
                  other: "tokens",
                },
              )}`
            : gt`${{ share }} of tokens · ${{ cost: formatUsd(totals.costUsd, locale) }}`}
        </span>
      </SharedTooltipTrigger>
    );
  });
}
