import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentUsageStatus } from "@t3tools/client-runtime/state/usage-selection";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import type { EnvironmentUsage } from "@t3tools/shared/usageMerge";
import type { SubscriptionTotals, UsageSubscription } from "@t3tools/shared/usageSubscriptions";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { UsageChartSeries } from "./UsageProviderChart";
import { PROVIDER_PRESENTATION } from "./usageProviders";

// Plans are listed too: one whose limits cannot be read has no label of its own.
const ROUTE_NAMES: Readonly<Record<string, string>> = {
  "zai-coding-plan": "Z.ai",
  "ollama-cloud": "Ollama Cloud",
  unlid: "Unlid",
  "github-copilot": "GitHub Copilot",
  "github-copilot-enterprise": "GitHub Copilot Enterprise",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

// For rows whose own colours are taken. Each entry reads on light and dark surfaces and stays
// clear of the provider colours and of the entries before it, so the order matters.
const EXTRA_COLORS = [
  "#ba2c7a",
  "#298509",
  "#f263ab",
  "#a48b08",
  "#824aca",
  "#a75b57",
  "#1e74af",
  "#cb73ec",
];

export interface SubscriptionRow extends UsageChartSeries {
  readonly name: string;
  /** What tells this row from another of the same name; null when there is nothing to add. */
  readonly detail: string | null;
  readonly totals: SubscriptionTotals;
}

function subscriptionName(subscription: UsageSubscription): string {
  if (subscription.name !== null) return subscription.name;
  if (subscription.route !== undefined) {
    return ROUTE_NAMES[subscription.route] ?? subscription.route;
  }
  return PROVIDER_PRESENTATION[subscription.provider].label;
}

function subscriptionDetail(subscription: UsageSubscription, unknownDetail: string): string | null {
  if (subscription.kind === "unknown") return unknownDetail;
  if (subscription.kind !== "account") return null;
  return subscription.email ?? subscription.plan ?? null;
}

/**
 * One row per subscription, in the order given, each with a colour no earlier row has: its own
 * accent, else its provider's colour, else the next unused extra colour. `label` adds the detail
 * to a name two rows share, for places that show the name alone.
 */
export function subscriptionRows(
  subscriptions: readonly SubscriptionTotals[],
  resolve: MessageResolver = mSource,
): readonly SubscriptionRow[] {
  const unknownDetail = resolve(msg("account unknown"));
  const taken = new Set<string>();
  const timesNamed = new Map<string, number>();
  let repeated = 0;
  const rows = subscriptions.map((totals) => {
    const { subscription } = totals;
    const { color: providerColor, driverKind } = PROVIDER_PRESENTATION[subscription.provider];
    const free = [
      normalizeProviderAccentColor(subscription.accentColor)?.toLowerCase(),
      providerColor,
      ...EXTRA_COLORS,
    ].find((candidate) => candidate !== undefined && !taken.has(candidate));
    // More rows than colours: repeat the extra colours rather than leave a row without one.
    const color = free ?? EXTRA_COLORS[repeated++ % EXTRA_COLORS.length] ?? providerColor;
    taken.add(color);
    const name = subscriptionName(subscription);
    timesNamed.set(name, (timesNamed.get(name) ?? 0) + 1);
    return {
      key: subscription.key,
      name,
      detail: subscriptionDetail(subscription, unknownDetail),
      color,
      driverKind,
      totals,
    };
  });
  return rows.map((row) => ({
    ...row,
    label:
      row.detail !== null && (timesNamed.get(row.name) ?? 0) > 1
        ? `${row.name} · ${row.detail}`
        : row.name,
  }));
}

/** The usage the page is showing: environments that answered, without the hidden providers. */
export function shownUsage(
  environments: readonly EnvironmentUsageStatus[],
  hiddenProviders: ReadonlySet<UsageProviderKind>,
): readonly EnvironmentUsage[] {
  return environments.flatMap(({ environmentId, label, summary }) =>
    summary === null
      ? []
      : [
          {
            environmentId,
            label,
            summary: {
              ...summary,
              buckets: summary.buckets.filter((bucket) => !hiddenProviders.has(bucket.provider)),
              sources: summary.sources.filter(
                (source) => !hiddenProviders.has(source.fingerprint.provider),
              ),
            },
          },
        ],
  );
}
