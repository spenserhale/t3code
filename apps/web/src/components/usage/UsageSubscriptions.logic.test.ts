import type { SubscriptionTotals, UsageSubscription } from "@t3tools/shared/usageSubscriptions";
import { describe, expect, it } from "vite-plus/test";

import { PROVIDER_PRESENTATION } from "./usageProviders";
import { subscriptionRows } from "./UsageSubscriptions.logic";

function totals(
  subscription: Pick<UsageSubscription, "key" | "kind" | "provider"> & Partial<UsageSubscription>,
): SubscriptionTotals {
  return {
    subscription: {
      name: null,
      email: undefined,
      plan: undefined,
      route: undefined,
      accentColor: undefined,
      ...subscription,
    },
    costUsd: 1,
    totalTokens: 1,
    costShare: 0,
    tokenShare: 0,
    environments: [],
  };
}

describe("subscriptionRows", () => {
  it("names each row and tells rows of one name apart", () => {
    const rows = subscriptionRows([
      totals({ key: "home", kind: "account", provider: "claude", email: "me@home.dev" }),
      totals({ key: "work", kind: "account", provider: "claude", plan: "Max" }),
      totals({ key: "lost", kind: "unknown", provider: "claude" }),
      totals({ key: "named", kind: "account", provider: "codex", name: "Work", email: "w@x.dev" }),
      totals({ key: "plan", kind: "plan", provider: "opencode", name: "Z.ai", route: "zai" }),
      totals({ key: "known", kind: "route", provider: "opencode", route: "github-copilot" }),
      totals({ key: "other", kind: "route", provider: "opencode", route: "some-gateway" }),
    ]);
    expect(rows.map(({ name, detail, label }) => [name, detail, label])).toEqual([
      ["Claude Code", "me@home.dev", "Claude Code · me@home.dev"],
      ["Claude Code", "Max", "Claude Code · Max"],
      ["Claude Code", "account unknown", "Claude Code · account unknown"],
      ["Work", "w@x.dev", "Work"],
      ["Z.ai", null, "Z.ai"],
      ["GitHub Copilot", null, "GitHub Copilot"],
      ["some-gateway", null, "some-gateway"],
    ]);
  });

  it("never gives two rows one colour, however many share an accent or a provider", () => {
    const accent = { kind: "account", provider: "claude", accentColor: "#11AA33" } as const;
    const colors = subscriptionRows([
      totals({ key: "first", ...accent }),
      totals({ key: "same-accent", ...accent }),
      totals({ key: "same-provider", kind: "account", provider: "claude" }),
      ...Array.from({ length: 4 }, (_, index) =>
        totals({ key: `route-${index}`, kind: "route", provider: "opencode", route: "x" }),
      ),
    ]).map((row) => row.color);
    expect(colors.slice(0, 2)).toEqual(["#11aa33", PROVIDER_PRESENTATION.claude.color]);
    expect(new Set(colors).size).toBe(colors.length);
  });
});
