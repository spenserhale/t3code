import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { makeAcpCopilotUsageLimits } from "./copilotUsageLimits.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const NOW_ISO = "2026-12-13T21:10:00.000Z";

function copilotApi(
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

function userPayload(login: string, id: number, used: number) {
  return {
    id,
    login,
    copilot_plan: "enterprise",
    quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
    token_based_billing: true,
    quota_snapshots: {
      premium_interactions: {
        unlimited: false,
        entitlement: 75000,
        credits_used: used,
        quota_remaining: 75000 - used,
        token_based_billing: true,
      },
    },
  };
}

describe("makeAcpCopilotUsageLimits", () => {
  it.effect(
    "follows COPILOT_GITHUB_TOKEN precedence and packages credit inside subscriptions",
    () => {
      const api = copilotApi((request) => {
        if (request.headers.authorization === "Bearer gho_copilot_env") {
          return Response.json(userPayload("spenserhale", 5643366, 143));
        }
        return new Response(null, { status: 401 });
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW_ISO));
          const fs = yield* FileSystem.FileSystem;
          const home = yield* fs.makeTempDirectoryScoped();
          const probe = yield* makeAcpCopilotUsageLimits({
            enabled: true,
            environment: {
              HOME: home,
              COPILOT_GITHUB_TOKEN: "gho_copilot_env",
              GH_TOKEN: "gho_gh_env",
              GITHUB_TOKEN: "gho_github_env",
            },
          });
          const result = yield* probe;

          assert.strictEqual(result.usageLimits.unavailable, undefined);
          assert.strictEqual(result.auth?.label, "Enterprise");
          assert.strictEqual(result.usageLimits.windows.length, 1);
          assert.strictEqual(result.usageLimits.windows[0]?.id, "copilot_monthly");
          assert.strictEqual(result.usageLimits.windows[0]?.providerIds, undefined);
          assert.deepStrictEqual(
            result.usageLimits.subscriptions?.map(({ id, label, windowIds, credit }) => ({
              id,
              label,
              windowIds,
              allowanceUsd: credit?.allowanceUsd,
              creditsUsed: credit?.creditsUsed,
            })),
            [
              {
                id: "github-copilot",
                label: "GitHub Copilot · spenserhale",
                windowIds: ["copilot_monthly"],
                allowanceUsd: 750,
                creditsUsed: 143,
              },
            ],
          );
          assert.strictEqual(api.requests.length, 1);
        }),
      ).pipe(Effect.provide(api.layer));
    },
  );

  it.effect(
    "matches last_logged_in_user from JSONC config against apps.json and prefers gho_ tokens",
    () => {
      const api = copilotApi((request) => {
        if (request.headers.authorization === "Bearer gho_preferred") {
          return Response.json(userPayload("spenserhale-rw", 102779279, 3207));
        }
        return new Response(null, { status: 401 });
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW_ISO));
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const home = yield* fs.makeTempDirectoryScoped();
          const copilotDir = path.join(home, ".copilot");
          const appsDir = path.join(home, ".config", "github-copilot");
          yield* fs.makeDirectory(copilotDir, { recursive: true });
          yield* fs.makeDirectory(appsDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(copilotDir, "config.json"),
            `// User settings belong in settings.json.\n${encodeJson({
              last_logged_in_user: { host: "https://github.com", login: "spenserhale-rw" },
            })}`,
          );
          yield* fs.writeFileString(
            path.join(appsDir, "apps.json"),
            encodeJson({
              "github.com:other": { user: "someone-else", oauth_token: "gho_other" },
              "github.com:expiring": { user: "spenserhale-rw", oauth_token: "ghu_short" },
              "github.com:stable": { user: "spenserhale-rw", oauth_token: "gho_preferred" },
            }),
          );

          const probe = yield* makeAcpCopilotUsageLimits({
            enabled: true,
            environment: { HOME: home },
          });
          const result = yield* probe;

          assert.strictEqual(result.usageLimits.unavailable, undefined);
          assert.strictEqual(
            result.usageLimits.subscriptions?.[0]?.label,
            "GitHub Copilot · spenserhale-rw",
          );
          assert.deepStrictEqual(
            api.requests.map((request) => request.headers.authorization),
            ["Bearer gho_preferred"],
          );
        }),
      ).pipe(Effect.provide(api.layer));
    },
  );

  it.effect("keeps the last good reading across a transient outage for the same account", () => {
    let fail = false;
    const api = copilotApi(() =>
      fail
        ? new Response(null, { status: 503 })
        : Response.json(userPayload("spenserhale", 5643366, 143)),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped();
        const probe = yield* makeAcpCopilotUsageLimits({
          enabled: true,
          environment: { HOME: home, COPILOT_GITHUB_TOKEN: "gho_stable" },
        });
        const first = yield* probe;
        fail = true;
        const second = yield* probe;

        assert.strictEqual(first.usageLimits.unavailable, undefined);
        assert.deepStrictEqual(second, first);
      }),
    ).pipe(Effect.provide(api.layer));
  });
});
