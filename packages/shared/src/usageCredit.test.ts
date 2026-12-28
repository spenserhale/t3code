import type { ServerProviderUsageCredit } from "@t3tools/contracts/providerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import { creditAppliesToWindow, creditSummary } from "./usageCredit.ts";

const credit: ServerProviderUsageCredit = {
  allowanceUsd: 60,
  balanceUsd: 41.2,
  periodStart: "2026-10-15T09:30:00.000Z",
  periodEnd: "2026-11-14T09:30:00.000Z",
};

describe("creditSummary", () => {
  it("reads as spent of the pool, what is left and when it expires, the market value, the plan and bought credit", () => {
    expect(
      creditSummary(
        { ...credit, openRouterValueUsd: 9.1, planPriceUsd: 20, purchasedBalanceUsd: 25 },
        { timeZone: "UTC" },
      ),
    ).toEqual([
      "$18.80 of $60 used",
      "$41.20 left, expires Nov 14",
      "≈ $9.10 at OpenRouter private rates",
      "plan $20",
      "$25 purchased credit",
    ]);
  });

  it("leaves out what the server did not report, and bought credit that is gone", () => {
    expect(creditSummary({ ...credit, purchasedBalanceUsd: 0 }, { timeZone: "UTC" })).toEqual([
      "$18.80 of $60 used",
      "$41.20 left, expires Nov 14",
    ]);
    expect(creditSummary({ ...credit, periodEnd: "never" })).toEqual([
      "$18.80 of $60 used",
      "$41.20 left",
    ]);
  });

  it("names the day in the viewer's zone", () => {
    expect(creditSummary(credit, { timeZone: "Pacific/Auckland" })[1]).toBe(
      "$41.20 left, expires Nov 14",
    );
    expect(
      creditSummary(
        { ...credit, periodEnd: "2026-11-14T23:30:00.000Z" },
        { timeZone: "Pacific/Auckland" },
      )[1],
    ).toBe("$41.20 left, expires Nov 15");
  });

  it("keeps cents on an odd pool and never reports a negative spend", () => {
    expect(creditSummary({ ...credit, allowanceUsd: 12.5, balanceUsd: 20 })[0]).toBe(
      "$0.00 of $12.50 used",
    );
  });

  it("includes AI credit counts and overage caps when reported", () => {
    expect(
      creditSummary(
        {
          allowanceUsd: 741,
          balanceUsd: 703.17,
          creditsUsed: 3782.76,
          creditsAllowance: 74100,
          overageCapUsd: 250,
          overageSpentUsd: 0,
          periodStart: "2026-12-01T00:00:00.000Z",
          periodEnd: "2027-01-01T00:00:00.000Z",
        },
        { timeZone: "UTC" },
      ),
    ).toEqual([
      "$37.83 of $741 used",
      "3,783 / 74,100 AI credits",
      "$703.17 left, expires Jan 1",
      "$250 overage cap",
    ]);
    expect(
      creditSummary(
        {
          allowanceUsd: 741,
          balanceUsd: 0,
          creditsUsed: 75340,
          creditsAllowance: 74100,
          overageCapUsd: 250,
          overageSpentUsd: 12.4,
          periodStart: "2026-12-01T00:00:00.000Z",
          periodEnd: "2027-01-01T00:00:00.000Z",
        },
        { timeZone: "UTC" },
      ),
    ).toEqual([
      "$741.00 of $741 used",
      "75,340 / 74,100 AI credits",
      "$0.00 left, expires Jan 1",
      "$12.40 of $250 overage",
    ]);
  });

  it("omits expiration on lifetime credits and scopes credits by windowId when set", () => {
    const lifetime: ServerProviderUsageCredit = {
      allowanceUsd: 50,
      balanceUsd: 37.5,
      windowId: "openrouter_budget",
    };
    expect(creditSummary(lifetime)).toEqual(["$12.50 of $50 used", "$37.50 left"]);
    expect(creditAppliesToWindow(lifetime, "openrouter_budget")).toBe(true);
    expect(creditAppliesToWindow(lifetime, "openrouter_free_daily")).toBe(false);
    expect(creditAppliesToWindow(credit, "anything")).toBe(true);
  });
});
