import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { collectLimitAccounts, collectLimitPools } from "@t3tools/shared/usageLimits";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

import { AccountBalanceRows } from "./UsageBalanceRows";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const checkedAt = "2026-09-03T11:00:00.000Z";

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

function unlidProvider(
  subscription: NonNullable<NonNullable<ServerProvider["usageLimits"]>["subscriptions"]>[number],
  windows: NonNullable<ServerProvider["usageLimits"]>["windows"] = [],
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("opencode"),
    driver: ProviderDriverKind.make("opencode"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt, windows, subscriptions: [subscription] },
  };
}

const unlidSubscription = {
  id: "unlid",
  label: "Unlid",
  credentialFingerprint: "fp1",
  checkedAt,
  windowIds: [] as string[],
};

function pooledBalances(providers: ServerProvider[]) {
  const accounts = collectLimitAccounts(
    new Map([
      [EnvironmentId.make("A"), { entry: { target: { label: "A" } }, serverConfig: { providers } }],
    ]),
  );
  const pools = collectLimitPools(accounts, now);
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() =>
    root.render(
      pools.map((pool) => (
        <AccountBalanceRows
          key={pool.driver}
          accounts={pool.accounts}
          nameOf={(account) => account.displayName ?? "unnamed"}
        />
      )),
    ),
  );
  return { pools, text: container.textContent ?? "" };
}

describe("AccountBalanceRows", () => {
  it("shows a balance-only subscription what is left, held, and spent this month", () => {
    const { pools, text } = pooledBalances([
      unlidProvider({
        ...unlidSubscription,
        balance: { balanceUsd: 4.99, heldUsd: 0.01, monthSpendUsd: 14.82 },
      }),
    ]);
    // The provider's heading names its only account, so the row does not repeat it.
    expect(pools[0]?.accounts.map((account) => account.displayName)).toEqual(["Unlid"]);
    expect(text).not.toContain("Unlid");
    expect(text).toContain("$4.99");
    expect(text).toContain("left");
    expect(text).toContain("held $0.01 · $14.82 this month");
    expect(text).toContain("As of");
  });

  it("names the balance when the provider has other accounts too", () => {
    const { text } = pooledBalances([
      unlidProvider({ ...unlidSubscription, balance: { balanceUsd: 4.99 } }, [window]),
    ]);
    expect(text).toContain("Unlid");
    expect(text).toContain("$4.99");
    expect(text).not.toContain("unnamed");
  });

  it("omits held and month spend the subscription does not report", () => {
    const { text } = pooledBalances([
      unlidProvider({ ...unlidSubscription, balance: { balanceUsd: 0 } }),
    ]);
    expect(text).toContain("$0.00");
    expect(text).toContain("left");
    expect(text).not.toContain("held");
    expect(text).not.toContain("this month");
  });

  it("names and renders the balance of a subscription that also has windows", () => {
    const { pools, text } = pooledBalances([
      unlidProvider(
        {
          ...unlidSubscription,
          windowIds: [window.id],
          balance: { balanceUsd: 4.99 },
        },
        [window],
      ),
    ]);
    expect(text).toContain("Unlid");
    expect(text).toContain("$4.99");
    expect(text).toContain("As of");
    expect(pools[0]?.windows.map((pooled) => pooled.remainingPercent)).toEqual([60]);
  });
});
