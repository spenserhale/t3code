import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { OpenRouterKeyRejected, readOpenRouterUsageLimits } from "./openRouterUsageLimits.ts";

const NOW_ISO = "2026-12-13T21:48:00.000Z";

function openRouterApi(routes: Readonly<Record<string, Response>>) {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      requests.push(request);
      const response = routes[new URL(request.url).pathname] ?? new Response(null, { status: 404 });
      return Effect.succeed(HttpClientResponse.fromWeb(request, response));
    }),
  );
  return { layer, requests };
}

describe("readOpenRouterUsageLimits", () => {
  it.effect(
    "reads effective weekly budget and prepaid credits by default, omitting free-tier daily quota",
    () => {
      const api = openRouterApi({
        "/api/v1/key": Response.json({
          data: {
            label: "sk-or-v1-fc1...d6f",
            limit: 50,
            limit_reset: "weekly",
            limit_remaining: 50,
            usage: 0.3942972,
            usage_monthly: 0.39,
            is_free_tier: false,
            effective_budget: {
              scope: "key_limit",
              limit_usd: 50,
              spend_usd: 0,
              remaining_usd: 50,
              reset_interval: "weekly",
              resets_at: "2026-12-14T00:00:00.000Z",
            },
            free_model_daily_requests: {
              used: 12,
              limit: 1000,
              remaining: 988,
            },
          },
        }),
        "/api/v1/credits": Response.json({
          data: { total_credits: 10, total_usage: 5.398364776 },
        }),
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const limits = yield* readOpenRouterUsageLimits({
          apiKey: "sk-or-test",
          credentialFingerprint: "fp-or",
          checkedAt: NOW_ISO,
          providerIds: ["openrouter"],
        });

        assert.strictEqual(limits.unavailable, undefined);
        assert.strictEqual(limits.subscriptionLabel, "OpenRouter");
        assert.deepStrictEqual(limits.windows, [
          {
            id: "openrouter_budget_weekly",
            kind: "weekly",
            label: "OpenRouter · Weekly budget",
            providerIds: ["openrouter"],
            usedPercent: 0,
            resetsAt: "2026-12-14T00:00:00.000Z",
            windowDurationMins: 7 * 24 * 60,
          },
        ]);
        assert.deepStrictEqual(limits.credit, {
          windowId: "openrouter_budget_weekly",
          allowanceUsd: 50,
          balanceUsd: 50,
          periodStart: "2026-12-07T00:00:00.000Z",
          periodEnd: "2026-12-14T00:00:00.000Z",
        });
        assert.strictEqual(limits.windowNotes, undefined);
        assert.deepStrictEqual(limits.balance, {
          balanceUsd: 4.6,
          monthSpendUsd: 0.39,
        });
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect("includes free-model daily requests when includeFreeDaily is enabled", () => {
    const api = openRouterApi({
      "/api/v1/key": Response.json({
        data: {
          label: "sk-or-v1-fc1...d6f",
          effective_budget: {
            scope: "key_limit",
            limit_usd: 50,
            spend_usd: 0,
            remaining_usd: 50,
            reset_interval: "weekly",
            resets_at: "2026-12-14T00:00:00.000Z",
          },
          free_model_daily_requests: {
            used: 12,
            limit: 1000,
            remaining: 988,
          },
          usage_monthly: 0.39,
        },
      }),
      "/api/v1/credits": Response.json({
        data: { total_credits: 10, total_usage: 5.398364776 },
      }),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const limits = yield* readOpenRouterUsageLimits({
        apiKey: "sk-or-test",
        credentialFingerprint: "fp-or",
        checkedAt: NOW_ISO,
        providerIds: ["openrouter"],
        includeFreeDaily: true,
      });

      assert.strictEqual(limits.unavailable, undefined);
      assert.deepStrictEqual(limits.windows, [
        {
          id: "openrouter_budget_weekly",
          kind: "weekly",
          label: "OpenRouter · Weekly budget",
          providerIds: ["openrouter"],
          usedPercent: 0,
          resetsAt: "2026-12-14T00:00:00.000Z",
          windowDurationMins: 7 * 24 * 60,
        },
        {
          id: "openrouter_free_daily",
          kind: "other",
          label: "OpenRouter · Free daily",
          modelIds: [],
          usedPercent: 1.2,
          resetsAt: "2026-12-14T00:00:00.000Z",
          windowDurationMins: 24 * 60,
        },
      ]);
      assert.deepStrictEqual(limits.windowNotes, {
        openrouter_free_daily: "12 / 1,000 free requests · 20/min",
      });
      assert.deepStrictEqual(limits.balance, {
        balanceUsd: 4.6,
        monthSpendUsd: 0.39,
      });
    }).pipe(Effect.provide(api.layer));
  });

  it.effect(
    "handles a named key with a lifetime cap and keeps limits when /credits is restricted",
    () => {
      const api = openRouterApi({
        "/api/v1/key": Response.json({
          data: {
            label: "Work Agent",
            limit: 25,
            limit_remaining: 15,
            limit_reset: null,
            is_free_tier: true,
            free_model_daily_requests: { used: 25, limit: 50, remaining: 25 },
          },
        }),
        "/api/v1/credits": new Response(null, { status: 403 }),
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const limits = yield* readOpenRouterUsageLimits({
          apiKey: "sk-or-work",
          credentialFingerprint: "fp-work",
          checkedAt: NOW_ISO,
          includeFreeDaily: true,
        });

        assert.strictEqual(limits.subscriptionLabel, "OpenRouter · Work Agent");
        assert.strictEqual(limits.balance, undefined);
        assert.deepStrictEqual(limits.credit, {
          windowId: "openrouter_budget",
          allowanceUsd: 25,
          balanceUsd: 15,
        });
        assert.deepStrictEqual(
          limits.windows.map(({ id, usedPercent, resetsAt }) => ({ id, usedPercent, resetsAt })),
          [
            { id: "openrouter_budget", usedPercent: 40, resetsAt: undefined },
            {
              id: "openrouter_free_daily",
              usedPercent: 50,
              resetsAt: "2026-12-14T00:00:00.000Z",
            },
          ],
        );
        assert.deepStrictEqual(limits.windowNotes, {
          openrouter_free_daily: "25 / 50 free requests · 20/min",
        });
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "returns unsupported without calling /credits when a key has no budget and free-tier tracking is off",
    () => {
      const api = openRouterApi({
        "/api/v1/key": Response.json({
          data: {
            label: "sk-or-v1-aaa...bbb",
            limit: null,
            usage_monthly: 1.25,
            free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 },
          },
        }),
        "/api/v1/credits": Response.json({
          data: { total_credits: 20, total_usage: 5 },
        }),
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const limits = yield* readOpenRouterUsageLimits({
          apiKey: "sk-or-payg",
          credentialFingerprint: "fp-payg",
          checkedAt: NOW_ISO,
        });

        assert.deepStrictEqual(limits.unavailable, { reason: "unsupported" });
        assert.deepStrictEqual(limits.windows, []);
        assert.strictEqual(limits.credit, undefined);
        assert.strictEqual(limits.balance, undefined);
        assert.deepStrictEqual(
          api.requests.map((request) => new URL(request.url).pathname),
          ["/api/v1/key"],
        );
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "shows free-tier daily quota and prepaid balance when a budgetless key enables includeFreeDaily",
    () => {
      const api = openRouterApi({
        "/api/v1/key": Response.json({
          data: {
            label: "sk-or-v1-aaa...bbb",
            limit: null,
            usage_monthly: 1.25,
            free_model_daily_requests: { used: 5, limit: 1000, remaining: 995 },
          },
        }),
        "/api/v1/credits": Response.json({
          data: { total_credits: 20, total_usage: 5 },
        }),
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const limits = yield* readOpenRouterUsageLimits({
          apiKey: "sk-or-payg",
          credentialFingerprint: "fp-payg",
          checkedAt: NOW_ISO,
          includeFreeDaily: true,
        });

        assert.strictEqual(limits.unavailable, undefined);
        assert.deepStrictEqual(
          limits.windows.map((window) => window.id),
          ["openrouter_free_daily"],
        );
        assert.strictEqual(limits.credit, undefined);
        assert.deepStrictEqual(limits.windowNotes, {
          openrouter_free_daily: "5 / 1,000 free requests · 20/min",
        });
        assert.deepStrictEqual(limits.balance, { balanceUsd: 15, monthSpendUsd: 1.25 });
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect("fails with OpenRouterKeyRejected on 401/403 without calling /credits", () => {
    const api = openRouterApi({
      "/api/v1/key": new Response(null, { status: 401 }),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const failure = yield* Effect.flip(
        readOpenRouterUsageLimits({
          apiKey: "sk-or-bad",
          credentialFingerprint: "fp-bad",
          checkedAt: NOW_ISO,
        }),
      );
      assert.instanceOf(failure, OpenRouterKeyRejected);
      assert.deepStrictEqual(
        api.requests.map((request) => new URL(request.url).pathname),
        ["/api/v1/key"],
      );
    }).pipe(Effect.provide(api.layer));
  });
});
