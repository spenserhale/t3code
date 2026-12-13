import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { readOpenCodeOpenRouterUsageLimits } from "./openRouterUsageLimits.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const NOW_ISO = "2026-12-13T21:48:00.000Z";

function openRouterApi(
  handler: (request: HttpClientRequest.HttpClientRequest) => Response | Promise<Response>,
) {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = Layer.mergeAll(
    NodeServices.layer,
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

describe("readOpenCodeOpenRouterUsageLimits", () => {
  it.effect(
    "reads OpenRouter limits from OPENCODE_AUTH_CONTENT and scopes budget to openrouter",
    () => {
      const api = openRouterApi((request) => {
        const path = new URL(request.url).pathname;
        if (path === "/api/v1/key") {
          return Response.json({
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
              free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 },
              usage_monthly: 0,
            },
          });
        }
        if (path === "/api/v1/credits") {
          return Response.json({ data: { total_credits: 10, total_usage: 5.4 } });
        }
        return new Response(null, { status: 404 });
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const defaultLimits = yield* readOpenCodeOpenRouterUsageLimits({
          enabled: true,
          serverUrl: "",
          environment: {
            OPENCODE_AUTH_CONTENT: encodeJson({
              openrouter: { type: "api", key: "sk-or-test" },
            }),
          },
        });

        assert.strictEqual(defaultLimits.unavailable, undefined);
        assert.strictEqual(defaultLimits.subscriptionLabel, "OpenRouter");
        assert.deepStrictEqual(
          defaultLimits.windows.map((window) => window.id),
          ["openrouter_budget_weekly"],
        );
        assert.deepStrictEqual(defaultLimits.windows[0]?.providerIds, ["openrouter"]);
        assert.deepStrictEqual(defaultLimits.balance, { balanceUsd: 4.6, monthSpendUsd: 0 });
        assert.strictEqual(defaultLimits.windowNotes, undefined);

        const withFreeLimits = yield* readOpenCodeOpenRouterUsageLimits({
          enabled: true,
          serverUrl: "",
          environment: {
            OPENCODE_AUTH_CONTENT: encodeJson({
              openrouter: { type: "api", key: "sk-or-test" },
            }),
          },
          includeFreeDaily: Effect.succeed(true),
        });

        assert.deepStrictEqual(
          withFreeLimits.windows.map((window) => window.id),
          ["openrouter_budget_weekly", "openrouter_free_daily"],
        );
        assert.deepStrictEqual(withFreeLimits.windowNotes, {
          openrouter_free_daily: "0 / 1,000 free requests · 20/min",
        });
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect("reports an unsupported rejection message when OpenRouter rejects the key", () => {
    const api = openRouterApi(() => new Response(null, { status: 401 }));

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const limits = yield* readOpenCodeOpenRouterUsageLimits({
        enabled: true,
        serverUrl: "",
        environment: {
          OPENCODE_AUTH_CONTENT: "{}",
          OPENROUTER_API_KEY: "sk-or-invalid",
        },
      });

      assert.deepStrictEqual(limits.unavailable, {
        reason: "unsupported",
        message: "OpenRouter rejected the API key OpenCode uses.",
      });
      assert.isDefined(limits.credentialFingerprint);
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("never reads host keys for an external OpenCode server", () => {
    const api = openRouterApi(() => new Response(null, { status: 500 }));

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const limits = yield* readOpenCodeOpenRouterUsageLimits({
        enabled: true,
        serverUrl: "http://remote.example:4096",
        environment: {
          OPENCODE_AUTH_CONTENT: encodeJson({
            openrouter: { type: "api", key: "sk-or-local" },
          }),
        },
      });

      assert.strictEqual(limits.unavailable?.reason, "unsupported");
      assert.strictEqual(api.requests.length, 0);
    }).pipe(Effect.provide(api.layer));
  });
});
