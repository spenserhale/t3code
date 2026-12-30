import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  DEFAULT_OPENCODE_SUBSCRIPTION_REFRESH_INTERVAL,
  makeSubscriptionUsageLimits,
  resolveOpenCodeSubscriptionRefreshInterval,
} from "./subscriptionUsageLimits.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const account = () => ({
  driver: ProviderDriverKind.make("opencode"),
  instanceId: ProviderInstanceId.make("opencode"),
  enabled: true,
  serverUrl: "",
  // Only Unlid has a credential: the OpenCode, Z.ai and Ollama probes stay unsupported.
  environment: {
    OPENCODE_AUTH_CONTENT: encodeJson({ unlid: { type: "api", key: "unlid-key" } }),
  },
  openCodeLimits: Effect.succeed(
    makeUnavailableUsageLimits({ checkedAt: "2026-11-15T00:00:00.000Z", reason: "unsupported" }),
  ),
});

/** Answers each path a probe calls with its body (500 when none is routed) and records the requests. */
function probesApi(routes: Readonly<Record<string, unknown>>) {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requests.push(request);
        const body = routes[new URL(request.url).pathname];
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            body === undefined ? new Response(null, { status: 500 }) : Response.json(body),
          ),
        );
      }),
    ),
  );
  return { layer, requests };
}

describe("makeSubscriptionUsageLimits", () => {
  it.effect("wires the Unlid probe's balance into the account's subscriptions", () => {
    const api = probesApi({ "/v1/me": { balance_usd: 4.99 } });
    return Effect.gen(function* () {
      const { usageLimits } = yield* makeSubscriptionUsageLimits(account());
      const combined = yield* usageLimits;
      assert.deepStrictEqual(
        combined.subscriptions?.map(({ id, label, windowIds, balance }) => ({
          id,
          label,
          windowIds,
          balance,
        })),
        [{ id: "unlid", label: "Unlid", windowIds: [], balance: { balanceUsd: 4.99 } }],
      );
      assert.deepStrictEqual(combined.windows, []);
      // The probe's billing link survives the combine.
      assert.deepStrictEqual(combined.externalUsage, {
        label: "Balance & billing",
        url: "https://unlid.ai/account/billing",
      });
      // Only Unlid holds a credential here, so only its probe called out.
      assert.deepStrictEqual(
        api.requests.map((request) => new URL(request.url).pathname),
        ["/v1/me"],
      );
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("wires GitHub Copilot limits and credit pool into the account's subscriptions", () => {
    const api = probesApi({
      "/copilot_internal/user": {
        id: 102779279,
        login: "spenserhale-rw",
        copilot_plan: "enterprise",
        quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
        token_based_billing: true,
        quota_snapshots: {
          premium_interactions: {
            unlimited: false,
            entitlement: 75000,
            credits_used: 3207,
            quota_remaining: 71793.3,
            token_based_billing: true,
          },
        },
      },
    });
    return Effect.gen(function* () {
      const { usageLimits } = yield* makeSubscriptionUsageLimits({
        ...account(),
        environment: {
          OPENCODE_AUTH_CONTENT: encodeJson({
            "github-copilot": { type: "oauth", refresh: "gho_copilot" },
          }),
        },
      });
      const combined = yield* usageLimits;
      assert.deepStrictEqual(
        combined.subscriptions?.map(({ id, label, windowIds, credit }) => ({
          id,
          label,
          windowIds,
          allowanceUsd: credit?.allowanceUsd,
          creditsUsed: credit?.creditsUsed,
        })),
        [
          {
            id: "github-copilot",
            label: "GitHub Copilot · spenserhale-rw",
            windowIds: ["copilot_monthly"],
            allowanceUsd: 750,
            creditsUsed: 3207,
          },
        ],
      );
      assert.deepStrictEqual(
        combined.windows.map((window) => ({
          id: window.id,
          providerIds: window.providerIds,
        })),
        [{ id: "copilot_monthly", providerIds: ["github-copilot"] }],
      );
      assert.deepStrictEqual(
        api.requests.map((request) => new URL(request.url).pathname),
        ["/copilot_internal/user"],
      );
    }).pipe(Effect.provide(api.layer));
  });

  it.effect(
    "wires OpenRouter budget by default and gates free daily requests behind trackOpenRouterFreeLimits",
    () => {
      let includeFree = false;
      const api = probesApi({
        "/api/v1/key": {
          data: {
            label: "sk-or-v1-fc1...d6f",
            effective_budget: {
              scope: "key_limit",
              limit_usd: 50,
              spend_usd: 5,
              remaining_usd: 45,
              reset_interval: "weekly",
              resets_at: "2026-12-14T00:00:00.000Z",
            },
            free_model_daily_requests: { used: 12, limit: 1000, remaining: 988 },
            usage_monthly: 5,
          },
        },
        "/api/v1/credits": { data: { total_credits: 10, total_usage: 5.4 } },
      });
      return Effect.gen(function* () {
        const { usageLimits } = yield* makeSubscriptionUsageLimits({
          ...account(),
          environment: {
            OPENCODE_AUTH_CONTENT: encodeJson({
              openrouter: { type: "api", key: "sk-or-key" },
            }),
          },
          trackOpenRouterFreeLimits: Effect.sync(() => includeFree),
        });
        const budgetOnly = yield* usageLimits;
        assert.deepStrictEqual(
          budgetOnly.subscriptions?.map(
            ({ id, label, windowIds, credit, balance, windowNotes }) => ({
              id,
              label,
              windowIds,
              creditWindowId: credit?.windowId,
              allowanceUsd: credit?.allowanceUsd,
              balance,
              windowNotes,
            }),
          ),
          [
            {
              id: "openrouter",
              label: "OpenRouter",
              windowIds: ["openrouter_budget_weekly"],
              creditWindowId: "openrouter_budget_weekly",
              allowanceUsd: 50,
              balance: { balanceUsd: 4.6, monthSpendUsd: 5 },
              windowNotes: undefined,
            },
          ],
        );

        includeFree = true;
        const withFree = yield* usageLimits;
        assert.deepStrictEqual(
          withFree.subscriptions?.map(({ id, windowIds, windowNotes }) => ({
            id,
            windowIds,
            windowNotes,
          })),
          [
            {
              id: "openrouter",
              windowIds: ["openrouter_budget_weekly", "openrouter_free_daily"],
              windowNotes: { openrouter_free_daily: "12 / 1,000 free requests · 20/min" },
            },
          ],
        );
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "clears a budgetless OpenRouter subscription when trackOpenRouterFreeLimits turns back off",
    () => {
      let includeFree = true;
      const api = probesApi({
        "/api/v1/key": {
          data: {
            label: "sk-or-v1-payg...key",
            limit: null,
            free_model_daily_requests: { used: 3, limit: 1000, remaining: 997 },
            usage_monthly: 1.5,
          },
        },
        "/api/v1/credits": { data: { total_credits: 10, total_usage: 5.4 } },
      });
      return Effect.gen(function* () {
        const { usageLimits } = yield* makeSubscriptionUsageLimits({
          ...account(),
          environment: {
            OPENCODE_AUTH_CONTENT: encodeJson({
              openrouter: { type: "api", key: "sk-or-key" },
            }),
          },
          trackOpenRouterFreeLimits: Effect.sync(() => includeFree),
        });
        const withFree = yield* usageLimits;
        assert.deepStrictEqual(
          withFree.subscriptions?.map((sub) => sub.id),
          ["openrouter"],
        );

        includeFree = false;
        const hidden = yield* usageLimits;
        assert.strictEqual(hidden.unavailable?.reason, "unsupported");
        assert.strictEqual(hidden.subscriptions, undefined);
      }).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "idleUsageLimits rereads HTTP subscriptions every time and a Console workspace every 15 minutes",
    () => {
      let openCodeReads = 0;
      let idleReads = 0;
      let idleWorkspace: ServerProviderUsageLimits | undefined;
      const workspace = (usedPercent: number): ServerProviderUsageLimits => ({
        checkedAt: "2026-12-28T08:00:00.000Z",
        credentialFingerprint: "workspace:ws_1",
        windows: [{ id: "go_weekly", kind: "weekly", label: "Go weekly", usedPercent }],
      });
      let zaiPercent = 100;
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            const url = new URL(request.url);
            const body = url.pathname.endsWith("/quota/limit")
              ? {
                  success: true,
                  data: { limits: [{ type: "TOKENS_LIMIT", unit: 6, percentage: zaiPercent }] },
                }
              : { success: true, data: { fiveHourResets: [], weekResets: [] } };
            return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
          }),
        ),
      );
      return Effect.gen(function* () {
        const { usageLimits, idleUsageLimits } = yield* makeSubscriptionUsageLimits({
          ...account(),
          environment: {
            OPENCODE_AUTH_CONTENT: encodeJson({
              "zai-coding-plan": { type: "api", key: "zai-key" },
            }),
          },
          openCodeLimits: Effect.sync(() => {
            openCodeReads += 1;
            return workspace(25);
          }),
          httpOnlyOpenCodeLimits: Effect.succeed(
            makeUnavailableUsageLimits({
              checkedAt: "2026-12-28T08:05:00.000Z",
              reason: "unsupported",
            }),
          ),
          idleWorkspaceLimits: Effect.sync(() => {
            idleReads += 1;
            return idleWorkspace;
          }),
        });
        const first = yield* usageLimits;
        assert.strictEqual(openCodeReads, 1);
        assert.strictEqual(first.windows.find((w) => w.id === "zai_weekly")?.usedPercent, 100);

        zaiPercent = 15;
        const reread = Effect.map(idleUsageLimits, ({ windows }) => ({
          go: windows.find((w) => w.id === "go_weekly")?.usedPercent,
          zai: windows.find((w) => w.id === "zai_weekly")?.usedPercent,
        }));
        // A reread that fails keeps the last reading, and is not retried on the next tick.
        assert.deepStrictEqual(yield* reread, { go: 25, zai: 15 });
        idleWorkspace = workspace(40);
        zaiPercent = 20;
        yield* TestClock.adjust("5 minutes");
        assert.deepStrictEqual(yield* reread, { go: 25, zai: 20 });
        assert.strictEqual(idleReads, 1);

        yield* TestClock.adjust("10 minutes");
        assert.deepStrictEqual(yield* reread, { go: 40, zai: 20 });
        assert.strictEqual(idleReads, 2);
        assert.strictEqual(openCodeReads, 1);
      }).pipe(Effect.provide(layer));
    },
  );
});

describe("resolveOpenCodeSubscriptionRefreshInterval", () => {
  it("defaults to 15 minutes when providerHealthRefreshInterval is untouched", () => {
    const untouched = resolveOpenCodeSubscriptionRefreshInterval(DEFAULT_SERVER_SETTINGS);
    assert.strictEqual(untouched.customized, false);
    assert.strictEqual(
      Duration.toMillis(untouched.interval),
      Duration.toMillis(DEFAULT_OPENCODE_SUBSCRIPTION_REFRESH_INTERVAL),
    );

    const otherOverrideOnly = resolveOpenCodeSubscriptionRefreshInterval({
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: "balanced",
        overrides: { automaticGitFetchInterval: Duration.seconds(10) },
      },
    });
    assert.strictEqual(otherOverrideOnly.customized, false);
    assert.strictEqual(
      Duration.toMillis(otherOverrideOnly.interval),
      Duration.toMillis(Duration.minutes(15)),
    );
  });

  it("follows Settings when providerHealthRefreshInterval or Background Activity preset is customized", () => {
    const performance = resolveOpenCodeSubscriptionRefreshInterval({
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivity: { schemaVersion: 1, profile: "performance", overrides: {} },
    });
    assert.strictEqual(performance.customized, true);
    assert.strictEqual(
      Duration.toMillis(performance.interval),
      Duration.toMillis(Duration.minutes(1)),
    );

    const customTwoMin = resolveOpenCodeSubscriptionRefreshInterval({
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: "balanced",
        overrides: { providerHealthRefreshInterval: Duration.minutes(2) },
      },
    });
    assert.strictEqual(customTwoMin.customized, true);
    assert.strictEqual(
      Duration.toMillis(customTwoMin.interval),
      Duration.toMillis(Duration.minutes(2)),
    );

    const explicitFiveMinOnPerformance = resolveOpenCodeSubscriptionRefreshInterval({
      ...DEFAULT_SERVER_SETTINGS,
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: "performance",
        overrides: { providerHealthRefreshInterval: Duration.minutes(5) },
      },
    });
    assert.strictEqual(explicitFiveMinOnPerformance.customized, true);
    assert.strictEqual(
      Duration.toMillis(explicitFiveMinOnPerformance.interval),
      Duration.toMillis(Duration.minutes(5)),
    );
  });
});
