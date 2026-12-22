import * as NodeSqlite from "node:sqlite";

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

import { makeOpenCodeGitHubCopilotUsageLimits } from "./githubCopilotUsageLimits.ts";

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

function userPayload(login: string, id: number) {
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
        credits_used: 3207,
        quota_remaining: 71793.3,
        token_based_billing: true,
      },
    },
  };
}

describe("makeOpenCodeGitHubCopilotUsageLimits", () => {
  it.effect("reads OpenCode OAuth credentials and scopes windows to github-copilot", () => {
    const api = copilotApi((request) => {
      if (request.headers.authorization === "Bearer gho_refresh") {
        return Response.json(userPayload("spenserhale-rw", 102779279));
      }
      return new Response(null, { status: 401 });
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const read = yield* makeOpenCodeGitHubCopilotUsageLimits({
        enabled: true,
        serverUrl: "",
        environment: {
          OPENCODE_AUTH_CONTENT: encodeJson({
            "github-copilot": {
              type: "oauth",
              refresh: "gho_refresh",
              access: "short_lived_proxy_token",
              expires: 0,
            },
          }),
        },
      });
      const limits = yield* read;

      assert.strictEqual(limits.unavailable, undefined);
      assert.strictEqual(limits.subscriptionLabel, "GitHub Copilot · spenserhale-rw");
      assert.deepStrictEqual(limits.windows[0]?.providerIds, ["github-copilot"]);
      assert.strictEqual(limits.credit?.allowanceUsd, 750);
      assert.strictEqual(api.requests.length, 1);
    }).pipe(Effect.provide(api.layer));
  });

  it.effect(
    "prefers OpenCode 2's stored credential over auth.json and falls through on rejection",
    () => {
      const api = copilotApi((request) => {
        if (request.headers.authorization === "Bearer gho_stale_db") {
          return new Response(null, { status: 401 });
        }
        if (request.headers.authorization === "Bearer gho_fresh_file") {
          return Response.json(userPayload("spenserhale", 5643366));
        }
        return new Response(null, { status: 401 });
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW_ISO));
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dataHome = yield* fs.makeTempDirectoryScoped();
          const opencodeDir = path.join(dataHome, "opencode");
          yield* fs.makeDirectory(opencodeDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(opencodeDir, "auth.json"),
            encodeJson({
              "github-copilot": {
                type: "oauth",
                refresh: "gho_fresh_file",
                access: "gho_fresh_file",
                expires: 0,
              },
            }),
          );
          const dbPath = path.join(opencodeDir, "opencode.db");
          const db = new NodeSqlite.DatabaseSync(dbPath);
          try {
            db.exec(
              "CREATE TABLE credential (id INTEGER PRIMARY KEY, integration_id TEXT, active INTEGER, time_created INTEGER, value TEXT)",
            );
            db.prepare(
              "INSERT INTO credential (integration_id, active, time_created, value) VALUES (?, ?, ?, ?)",
            ).run(
              "github-copilot",
              1,
              100,
              encodeJson({
                type: "oauth",
                refresh: "gho_stale_db",
                access: "gho_stale_db",
                expires: 0,
              }),
            );
          } finally {
            db.close();
          }

          const read = yield* makeOpenCodeGitHubCopilotUsageLimits({
            enabled: true,
            serverUrl: "",
            environment: { XDG_DATA_HOME: dataHome },
          });
          const limits = yield* read;

          assert.strictEqual(limits.unavailable, undefined);
          assert.strictEqual(limits.subscriptionLabel, "GitHub Copilot · spenserhale");
          assert.deepStrictEqual(
            api.requests.map((request) => request.headers.authorization),
            ["Bearer gho_stale_db", "Bearer gho_fresh_file"],
          );
        }),
      ).pipe(Effect.provide(api.layer));
    },
  );

  it.effect("routes github-copilot-enterprise credentials to the enterprise host", () => {
    const api = copilotApi(() => Response.json(userPayload("corp-dev", 11)));

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const read = yield* makeOpenCodeGitHubCopilotUsageLimits({
        enabled: true,
        serverUrl: "",
        integrationId: "github-copilot-enterprise",
        environment: {
          OPENCODE_AUTH_CONTENT: encodeJson({
            "github-copilot-enterprise": {
              type: "oauth",
              refresh: "gho_ghe",
              enterpriseUrl: "acme.ghe.com",
            },
          }),
        },
      });
      const limits = yield* read;

      assert.strictEqual(limits.unavailable, undefined);
      assert.deepStrictEqual(limits.windows[0]?.providerIds, ["github-copilot-enterprise"]);
      assert.strictEqual(api.requests[0]?.url, "https://api.acme.ghe.com/copilot_internal/user");
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("never reads host credentials for an external OpenCode server", () => {
    const api = copilotApi(() => Response.json(userPayload("spenserhale-rw", 102779279)));

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const read = yield* makeOpenCodeGitHubCopilotUsageLimits({
        enabled: true,
        serverUrl: "http://remote.example:4096",
        environment: {
          OPENCODE_AUTH_CONTENT: encodeJson({
            "github-copilot": { type: "oauth", refresh: "gho_local" },
          }),
        },
      });
      const limits = yield* read;

      assert.strictEqual(limits.unavailable?.reason, "unsupported");
      assert.strictEqual(api.requests.length, 0);
    }).pipe(Effect.provide(api.layer));
  });
});
