import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import {
  makeGitHubCopilotUsageLimitsReader,
  resolveGitHubEndpoints,
} from "./copilotUsageLimits.ts";

const NOW_ISO = "2026-12-13T21:10:00.000Z";

function mockGitHubApi(
  handler: (request: HttpClientRequest.HttpClientRequest) => Response | Promise<Response>,
) {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = Layer.mergeAll(
    NodeCrypto.layer,
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requests.push(request);
        return Effect.promise(() => Promise.resolve(handler(request))).pipe(
          Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
        );
      }),
    ),
  );
  return { layer, requests };
}

describe("resolveGitHubEndpoints", () => {
  it("normalizes github.com, data-residency ghe.com, and enterprise server hosts", () => {
    assert.deepStrictEqual(resolveGitHubEndpoints(undefined), {
      host: "github.com",
      apiOrigin: "https://api.github.com",
      webOrigin: "https://github.com",
    });
    assert.deepStrictEqual(resolveGitHubEndpoints("https://acme.ghe.com/"), {
      host: "acme.ghe.com",
      apiOrigin: "https://api.acme.ghe.com",
      webOrigin: "https://acme.ghe.com",
    });
    assert.deepStrictEqual(resolveGitHubEndpoints("github.internal.example"), {
      host: "github.internal.example",
      apiOrigin: "https://github.internal.example/api/v3",
      webOrigin: "https://github.internal.example",
    });
    assert.strictEqual(resolveGitHubEndpoints("http://github.internal.example"), undefined);
    assert.strictEqual(resolveGitHubEndpoints("https://user:pass@github.com"), undefined);
    assert.strictEqual(resolveGitHubEndpoints("github.com/evil"), undefined);
  });
});

describe("makeGitHubCopilotUsageLimitsReader", () => {
  it.effect(
    "reads a token-billed user/universal budget directly from copilot_internal/user",
    () => {
      const api = mockGitHubApi((request) => {
        if (new URL(request.url).pathname === "/copilot_internal/user") {
          return Response.json({
            id: 102779279,
            login: "spenserhale-rw",
            copilot_plan: "enterprise",
            organization_login_list: ["revenuewell"],
            enterprise_list: [{ id: 146571 }],
            quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
            token_based_billing: true,
            quota_snapshots: {
              premium_interactions: {
                unlimited: false,
                entitlement: 75000,
                credits_used: 3207,
                remaining: 71793,
                quota_remaining: 71793.3,
                percent_remaining: 95.7,
                overage_permitted: true,
                overage_entitlement: 0,
                token_based_billing: true,
              },
            },
          });
        }
        return new Response(null, { status: 500 });
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const reader = yield* makeGitHubCopilotUsageLimitsReader();
        const first = yield* reader.read({
          candidates: [{ token: "gho_token_a" }],
          providerIds: ["github-copilot"],
        });
        const second = yield* reader.read({
          candidates: [{ token: "gho_token_b" }],
          providerIds: ["github-copilot"],
        });

        assert.strictEqual(first.unavailable, undefined);
        assert.strictEqual(first.subscriptionLabel, "GitHub Copilot · spenserhale-rw");
        assert.strictEqual(first.planLabel, "Enterprise");
        // Different OAuth tokens for the same GitHub user merge under one stable identity.
        assert.strictEqual(first.credentialFingerprint, second.credentialFingerprint);
        assert.deepStrictEqual(first.windows, [
          {
            id: "copilot_monthly",
            kind: "monthly",
            label: "GitHub Copilot · Monthly",
            providerIds: ["github-copilot"],
            usedPercent: 4.28,
            resetsAt: "2027-01-01T00:00:00.000Z",
            windowDurationMins: 31 * 24 * 60,
          },
        ]);
        assert.deepStrictEqual(first.credit, {
          allowanceUsd: 750,
          balanceUsd: 717.93,
          creditsUsed: 3207,
          creditsAllowance: 75000,
          periodStart: "2026-12-01T00:00:00.000Z",
          periodEnd: "2027-01-01T00:00:00.000Z",
        });
        // No billing admin endpoints are called when the user already has a per-user/universal quota.
        assert.deepStrictEqual(
          api.requests.map((request) => new URL(request.url).pathname),
          ["/copilot_internal/user", "/copilot_internal/user"],
        );
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "falls back to the shared organization included pool with enterprise overage cap when no user budget applies",
    () => {
      const api = mockGitHubApi((request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case "/copilot_internal/user":
            return Response.json({
              id: 42,
              login: "alex",
              copilot_plan: "enterprise",
              organization_login_list: ["revenuewell"],
              enterprise_list: [{ id: 146571 }],
              quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
              token_based_billing: true,
              quota_snapshots: {
                premium_interactions: { unlimited: true, entitlement: 0 },
              },
            });
          case "/enterprises/revenuewell/settings/billing/budgets":
            return Response.json({
              budgets: [
                {
                  budget_scope: "enterprise",
                  budget_product_sku: "copilot_ai_credit",
                  budget_amount: 250,
                  prevent_further_usage: true,
                },
                {
                  budget_scope: "user",
                  budget_product_sku: "ai_credits",
                  budget_amount: 123,
                  user: "mnisnevich",
                  consumed_amount: 3.4,
                },
              ],
              has_next_page: false,
            });
          case "/enterprises/revenuewell/settings/billing/usage/summary":
            return Response.json({
              enterprise: "RevenueWell",
              usageItems: [
                {
                  product: "Copilot",
                  sku: "copilot_ai_unit",
                  grossQuantity: 3782.759,
                  discountQuantity: 3782.759,
                  netQuantity: 0,
                  grossAmount: 37.82759,
                  discountAmount: 37.82759,
                  netAmount: 0,
                  pricePerUnit: 0.01,
                  unitType: "ai-units",
                },
              ],
            });
          case "/orgs/revenuewell/copilot/billing":
            // Simulates a read:user token that cannot call org copilot billing.
            return new Response(null, { status: 404 });
          case "/enterprises/revenuewell/settings/billing/usage":
            return Response.json({
              usageItems: [
                {
                  product: "copilot",
                  sku: "Copilot Enterprise",
                  quantity: 19 / 31,
                  unitType: "UserMonths",
                  pricePerUnit: 39,
                },
              ],
            });
          default:
            return new Response(null, { status: 404 });
        }
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const reader = yield* makeGitHubCopilotUsageLimitsReader();
        const limits = yield* reader.read({ candidates: [{ token: "gho_admin" }] });

        assert.strictEqual(limits.unavailable, undefined);
        assert.strictEqual(limits.subscriptionLabel, "GitHub Copilot · RevenueWell");
        assert.deepStrictEqual(limits.windows, [
          {
            id: "copilot_org_monthly",
            kind: "monthly",
            label: "GitHub Copilot · Org pool",
            usedPercent: 5.1,
            resetsAt: "2027-01-01T00:00:00.000Z",
            windowDurationMins: 31 * 24 * 60,
          },
        ]);
        assert.deepStrictEqual(limits.credit, {
          allowanceUsd: 741,
          balanceUsd: 703.17,
          creditsUsed: 3782.759,
          creditsAllowance: 74100,
          overageCapUsd: 250,
          overageSpentUsd: 0,
          periodStart: "2026-12-01T00:00:00.000Z",
          periodEnd: "2027-01-01T00:00:00.000Z",
        });
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "uses an individual user budget from billing budgets when copilot_internal/user omits the user quota",
    () => {
      const api = mockGitHubApi((request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case "/copilot_internal/user":
            return Response.json({
              id: 77,
              login: "mnisnevich",
              copilot_plan: "enterprise",
              organization_login_list: ["revenuewell"],
              enterprise_list: [{ id: 146571 }],
              quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
              token_based_billing: true,
              quota_snapshots: {
                premium_interactions: { unlimited: true, entitlement: 0 },
              },
            });
          case "/enterprises/revenuewell/settings/billing/budgets":
            return Response.json({
              budgets: [
                {
                  budget_scope: "multi_user_customer",
                  budget_product_sku: "ai_credits",
                  budget_amount: 750,
                },
                {
                  budget_scope: "user",
                  budget_product_sku: "ai_credits",
                  budget_amount: 123,
                  user: "mnisnevich",
                  consumed_amount: 3.3991897,
                },
              ],
              has_next_page: false,
            });
          default:
            return new Response(null, { status: 404 });
        }
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const reader = yield* makeGitHubCopilotUsageLimitsReader();
        const limits = yield* reader.read({ candidates: [{ token: "gho_mnisnevich" }] });

        assert.strictEqual(limits.unavailable, undefined);
        assert.strictEqual(limits.subscriptionLabel, "GitHub Copilot · mnisnevich");
        assert.strictEqual(limits.windows[0]?.id, "copilot_monthly");
        assert.strictEqual(limits.windows[0]?.usedPercent, 2.76);
        assert.deepStrictEqual(limits.credit, {
          allowanceUsd: 123,
          balanceUsd: 119.6,
          creditsUsed: 3.3991897 / 0.01,
          creditsAllowance: 12300,
          periodStart: "2026-12-01T00:00:00.000Z",
          periodEnd: "2027-01-01T00:00:00.000Z",
        });
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "reads legacy PRU plans without attaching a USD credit pool and rotates past rejected tokens",
    () => {
      const api = mockGitHubApi((request) => {
        if (request.headers.authorization === "Bearer expired_token") {
          return new Response(null, { status: 401 });
        }
        return Response.json({
          id: 99,
          login: "solo",
          copilot_plan: "individual",
          quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
          quota_snapshots: {
            premium_interactions: {
              unlimited: false,
              entitlement: 300,
              remaining: 180,
              percent_remaining: 60,
            },
          },
        });
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const reader = yield* makeGitHubCopilotUsageLimitsReader();
        const limits = yield* reader.read({
          candidates: [{ token: "expired_token" }, { token: "valid_token" }],
        });

        assert.strictEqual(limits.unavailable, undefined);
        assert.strictEqual(limits.planLabel, "Pro");
        assert.strictEqual(limits.credit, undefined);
        assert.strictEqual(limits.windows[0]?.usedPercent, 40);
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect("remembers a token's resolved identity across transient failures", () => {
    let fail = false;
    const api = mockGitHubApi(() => {
      if (fail) return new Response(null, { status: 503 });
      return Response.json({
        id: 102779279,
        login: "spenserhale-rw",
        copilot_plan: "enterprise",
        quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
        token_based_billing: true,
        quota_snapshots: {
          premium_interactions: {
            unlimited: false,
            entitlement: 75000,
            quota_remaining: 71793.3,
            credits_used: 3207,
            token_based_billing: true,
          },
        },
      });
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const reader = yield* makeGitHubCopilotUsageLimitsReader();
      const good = yield* reader.read({ candidates: [{ token: "gho_stable" }] });
      fail = true;
      const outage = yield* reader.read({ candidates: [{ token: "gho_stable" }] });

      assert.strictEqual(outage.unavailable?.reason, "probeFailed");
      assert.strictEqual(outage.credentialFingerprint, good.credentialFingerprint);
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("reports an honest unsupported notice when a shared org pool cannot be read", () => {
    const api = mockGitHubApi((request) => {
      if (new URL(request.url).pathname === "/copilot_internal/user") {
        return Response.json({
          id: 55,
          login: "dev",
          copilot_plan: "business",
          organization_login_list: ["acme"],
          quota_snapshots: {
            premium_interactions: { unlimited: true, entitlement: 0 },
          },
        });
      }
      return new Response(null, { status: 403 });
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const reader = yield* makeGitHubCopilotUsageLimitsReader();
      const limits = yield* reader.read({ candidates: [{ token: "gho_non_admin" }] });

      assert.strictEqual(limits.unavailable?.reason, "unsupported");
      assert.strictEqual(
        limits.unavailable?.message,
        "GitHub Copilot uses a shared organization pool that this token cannot read.",
      );
      assert.strictEqual(limits.subscriptionLabel, "GitHub Copilot · dev");
    }).pipe(Effect.provide(api.layer));
  });

  it.effect(
    "uses a universal per-user budget from billing budgets with per-user AI credit usage",
    () => {
      const api = mockGitHubApi((request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case "/copilot_internal/user":
            return Response.json({
              id: 102779279,
              login: "spenserhale-rw",
              copilot_plan: "enterprise",
              organization_login_list: ["revenuewell"],
              enterprise_list: [{ id: 146571 }],
              quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
              token_based_billing: true,
              quota_snapshots: {
                premium_interactions: { unlimited: true, entitlement: 0 },
              },
            });
          case "/enterprises/revenuewell/settings/billing/budgets":
            return Response.json({
              budgets: [
                {
                  budget_scope: "multi_user_customer",
                  budget_product_sku: "ai_credits",
                  budget_amount: 750,
                },
              ],
              has_next_page: false,
            });
          case "/enterprises/revenuewell/settings/billing/ai_credit/usage":
            if (url.searchParams.get("user") === "spenserhale-rw") {
              return Response.json({
                usageItems: [
                  { grossQuantity: 2000, grossAmount: 20, pricePerUnit: 0.01 },
                  { grossQuantity: 1207, grossAmount: 12.07, pricePerUnit: 0.01 },
                ],
              });
            }
            return new Response(null, { status: 404 });
          default:
            return new Response(null, { status: 404 });
        }
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const reader = yield* makeGitHubCopilotUsageLimitsReader();
        const limits = yield* reader.read({ candidates: [{ token: "gho_universal" }] });

        assert.strictEqual(limits.unavailable, undefined);
        assert.strictEqual(limits.windows[0]?.id, "copilot_monthly");
        assert.strictEqual(limits.windows[0]?.usedPercent, 4.28);
        assert.strictEqual(limits.credit?.allowanceUsd, 750);
        assert.strictEqual(limits.credit?.balanceUsd, 717.93);
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "reads organization seats directly from /orgs/{org}/copilot/billing and tracks overage spend",
    () => {
      const api = mockGitHubApi((request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case "/copilot_internal/user":
            return Response.json({
              id: 88,
              login: "lead",
              copilot_plan: "business",
              organization_login_list: ["acme"],
              quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
              token_based_billing: true,
              quota_snapshots: {
                premium_interactions: { unlimited: true, entitlement: 0 },
              },
            });
          case "/organizations/acme/settings/billing/budgets":
            return Response.json({
              budgets: [
                {
                  budget_scope: "organization",
                  budget_product_sku: "copilot_ai_credit",
                  budget_amount: 100,
                },
              ],
              has_next_page: false,
            });
          case "/organizations/acme/settings/billing/usage/summary":
            return Response.json({
              organization: "acme",
              usageItems: [
                {
                  product: "Copilot",
                  sku: "copilot_ai_unit",
                  grossQuantity: 21500,
                  discountQuantity: 19000,
                  netQuantity: 2500,
                  grossAmount: 215,
                  discountAmount: 190,
                  netAmount: 25,
                  pricePerUnit: 0.01,
                  unitType: "ai-units",
                },
              ],
            });
          case "/orgs/acme/copilot/billing":
            return Response.json({
              plan_type: "business",
              seat_breakdown: { total: 10 },
            });
          default:
            return new Response(null, { status: 404 });
        }
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const reader = yield* makeGitHubCopilotUsageLimitsReader();
        const limits = yield* reader.read({ candidates: [{ token: "gho_org_admin" }] });

        assert.strictEqual(limits.unavailable, undefined);
        assert.strictEqual(limits.windows[0]?.id, "copilot_org_monthly");
        assert.strictEqual(limits.windows[0]?.usedPercent, 100);
        assert.deepStrictEqual(limits.credit, {
          allowanceUsd: 190,
          balanceUsd: 0,
          creditsUsed: 21500,
          creditsAllowance: 19000,
          overageCapUsd: 100,
          overageSpentUsd: 25,
          periodStart: "2026-12-01T00:00:00.000Z",
          periodEnd: "2027-01-01T00:00:00.000Z",
        });
      }).pipe(Effect.provide(api.layer));
    },
  );
});
