import * as NodeSqlite from "node:sqlite";

import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { openCodeSubscription } from "./subscriptionUsageLimits.ts";
import {
  combineUsageLimits,
  consumeZaiResetCredit,
  keepLastGoodUsageLimits,
  readZaiCodingPlanUsageLimits,
  type SubscriptionLimits,
} from "./zaiUsageLimits.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const account = (key: string | null = "zai-key") => ({
  enabled: true,
  serverUrl: "",
  environment: {
    OPENCODE_AUTH_CONTENT: encodeJson(key ? { "zai-coding-plan": { type: "api", key } } : {}),
  },
});

const quota = (fiveHour: number, weekly: number) => ({
  success: true,
  data: {
    level: "max",
    limits: [
      {
        type: "TOKENS_LIMIT",
        unit: 3,
        number: 5,
        percentage: fiveHour,
        nextResetTime: 1789981321939,
      },
      {
        type: "TOKENS_LIMIT",
        unit: 6,
        number: 1,
        percentage: weekly,
        nextResetTime: 1790215220983,
      },
      { type: "TIME_LIMIT", unit: 5, number: 1, percentage: 0, nextResetTime: 1792461620999 },
      { type: "SOMETHING_NEW", unit: 9, number: 1, percentage: 50 },
    ],
  },
});

const resets = (fiveHour: readonly number[], week: readonly number[]) => ({
  success: true,
  data: {
    fiveHourResets: fiveHour.map((recordId) => ({
      recordId,
      expireTime: "2026-10-01 23:59:59",
      available: true,
    })),
    weekResets: [
      { recordId: 1, expireTime: "2026-09-01 23:59:59", available: false },
      ...week.map((recordId) => ({ recordId, expireTime: "2026-10-01 23:59:59", available: true })),
    ],
  },
});

const nodeServices = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

/** Routes by pathname and records every request, so tests can prove what was never sent. */
function zaiApi(routes: Readonly<Record<string, unknown>>) {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = Layer.mergeAll(
    nodeServices,
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requests.push(request);
        const route = routes[new URL(request.url).pathname];
        const body = typeof route === "function" ? route(request) : route;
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

const QUOTA = "/api/monitor/usage/quota/limit";
const RESET_LIST = "/api/biz/customer-package-reset/list";
const RESET_USE = "/api/biz/customer-package-reset/use";

describe("readZaiCodingPlanUsageLimits", () => {
  it.effect("maps the quota windows and offers the reset for the fuller window", () => {
    const api = zaiApi({ [QUOTA]: quota(3, 6), [RESET_LIST]: resets([11], [22]) });
    return Effect.gen(function* () {
      const limits = yield* readZaiCodingPlanUsageLimits(account());
      assert.deepStrictEqual(
        limits.windows.map((window) => [window.id, window.kind, window.usedPercent]),
        [
          ["zai_five_hour", "session", 3],
          ["zai_weekly", "weekly", 6],
          ["zai_tools_monthly", "monthly", 0],
        ],
      );
      // A used-up quota holds back Z.ai's own models only, and the tool allowance holds back none.
      assert.deepStrictEqual(
        limits.windows.map(({ providerIds, modelIds }) => providerIds ?? modelIds),
        [["zai-coding-plan"], ["zai-coding-plan"], []],
      );
      assert.strictEqual(limits.windows[0]?.resetsAt, "2026-09-21T09:02:01.939Z");
      assert.deepStrictEqual(limits.resetCredits, {
        availableCount: 2,
        nextCreditId: "WEEK:22",
        nextExpiresAt: "2026-10-01T15:59:59.000Z",
      });
      // Z.ai rejects a `Bearer` prefix.
      assert.strictEqual(api.requests[0]?.headers["authorization"], "zai-key");
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("is unsupported without a Coding Plan key and never calls Z.ai", () => {
    const api = zaiApi({});
    return Effect.gen(function* () {
      const limits = yield* readZaiCodingPlanUsageLimits(account(null));
      assert.strictEqual(limits.unavailable?.reason, "unsupported");
      assert.strictEqual(api.requests.length, 0);
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("calls a key Z.ai refuses rejected, though Z.ai answers 200", () =>
    Effect.gen(function* () {
      for (const code of [401, 1000, 1003]) {
        const api = zaiApi({ [QUOTA]: { success: false, code, msg: "身份验证失败。" } });
        const limits = yield* readZaiCodingPlanUsageLimits(account()).pipe(
          Effect.provide(api.layer),
        );
        assert.deepStrictEqual(limits.unavailable, {
          reason: "unsupported",
          message: "Z.ai rejected the API key OpenCode uses.",
        });
        assert.isDefined(limits.credentialFingerprint);
      }
    }),
  );

  it.effect("treats any other 200 response with success false as a failed probe", () => {
    const api = zaiApi({ [QUOTA]: { success: false, code: 500, msg: "busy" } });
    return Effect.gen(function* () {
      const limits = yield* readZaiCodingPlanUsageLimits(account());
      assert.strictEqual(limits.unavailable?.reason, "probeFailed");
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("keeps the quota bars when the reset list is down", () => {
    const api = zaiApi({ [QUOTA]: quota(40, 10) });
    return Effect.gen(function* () {
      const limits = yield* readZaiCodingPlanUsageLimits(account());
      assert.strictEqual(limits.windows.length, 3);
      assert.strictEqual(limits.resetCredits, undefined);
    }).pipe(Effect.provide(api.layer));
  });
});

describe("readZaiCodingPlanUsageLimits identity", () => {
  // sha256("zai-coding-plan\0zai-key") as node:crypto computed it; the bytes must never change,
  // or every Z.ai account changes identity.
  const zaiKeyFingerprint = "a32e8a52b9185d9fa126a6f6b12d3c33e1333ee5c874e4503207d01bcb8e9096";

  it.effect("publishes a per-key fingerprint and never the key itself", () => {
    const api = zaiApi({ [QUOTA]: quota(3, 6), [RESET_LIST]: resets([], []) });
    return Effect.gen(function* () {
      const first = yield* readZaiCodingPlanUsageLimits(account("zai-key"));
      const again = yield* readZaiCodingPlanUsageLimits(account("zai-key"));
      const other = yield* readZaiCodingPlanUsageLimits(account("another-key"));
      assert.strictEqual(first.credentialFingerprint, zaiKeyFingerprint);
      assert.strictEqual(again.credentialFingerprint, first.credentialFingerprint);
      assert.notStrictEqual(other.credentialFingerprint, first.credentialFingerprint);
      assert.notInclude(encodeJson(first), "zai-key");
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("keeps the fingerprint when the quota call fails", () => {
    const ok = zaiApi({ [QUOTA]: quota(3, 6), [RESET_LIST]: resets([], []) });
    const down = zaiApi({});
    return Effect.gen(function* () {
      const healthy = yield* readZaiCodingPlanUsageLimits(account()).pipe(Effect.provide(ok.layer));
      const failed = yield* readZaiCodingPlanUsageLimits(account()).pipe(
        Effect.provide(down.layer),
      );
      assert.strictEqual(failed.unavailable?.reason, "probeFailed");
      assert.strictEqual(failed.unavailable?.message, "Z.ai could not read Coding Plan usage.");
      assert.isDefined(failed.credentialFingerprint);
      assert.strictEqual(failed.credentialFingerprint, healthy.credentialFingerprint);
    });
  });

  it.effect("gives up on a stalled key read, without a fingerprint", () =>
    Effect.gen(function* () {
      const fiber = yield* readZaiCodingPlanUsageLimits({
        enabled: true,
        serverUrl: "",
        environment: { HOME: "/home/nobody" },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust("5 seconds");
      const limits = yield* Fiber.join(fiber);
      assert.strictEqual(limits.unavailable?.reason, "probeFailed");
      assert.strictEqual(limits.credentialFingerprint, undefined);
    }).pipe(
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.makeNoop({ readFileString: () => Effect.never }),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("must not reach Z.ai")),
      ),
      Effect.provide(nodeServices),
    ),
  );

  it.effect("publishes no fingerprint without a key", () => {
    const api = zaiApi({});
    return Effect.gen(function* () {
      const limits = yield* readZaiCodingPlanUsageLimits(account(null));
      assert.strictEqual(limits.unavailable?.reason, "unsupported");
      assert.strictEqual(limits.credentialFingerprint, undefined);
    }).pipe(Effect.provide(api.layer));
  });
});

describe("consumeZaiResetCredit", () => {
  it.effect("spends the 5-hour reset when that window is the fuller one", () => {
    const api = zaiApi({
      [QUOTA]: quota(90, 20),
      [RESET_LIST]: resets([11], [22]),
      [RESET_USE]: { success: true },
    });
    return Effect.gen(function* () {
      assert.strictEqual(yield* consumeZaiResetCredit(account()), "reset");
      const use = api.requests.find((request) => request.url.endsWith(RESET_USE));
      assert.strictEqual(use?.method, "POST");
      assert.strictEqual(use?.headers["authorization"], "zai-key");
      const body = use?.body._tag === "Uint8Array" ? new TextDecoder().decode(use.body.body) : "";
      assert.include(body, '"resetType":"FIVE_HOUR"');
      assert.include(body, '"recordId":11');
      assert.include(body, '"targetType":"PERSONAL"');
      assert.match(body, /"requestId":"[0-9a-f-]{36}"/);
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("spends nothing when no reset is banked or nothing has been used", () => {
    const noCredit = zaiApi({ [QUOTA]: quota(90, 20), [RESET_LIST]: resets([], []) });
    const unused = zaiApi({ [QUOTA]: quota(0, 0), [RESET_LIST]: resets([], [22]) });
    return Effect.gen(function* () {
      assert.strictEqual(
        yield* consumeZaiResetCredit(account()).pipe(Effect.provide(noCredit.layer)),
        "noCredit",
      );
      assert.strictEqual(
        yield* consumeZaiResetCredit(account()).pipe(Effect.provide(unused.layer)),
        "nothingToReset",
      );
      for (const api of [noCredit, unused]) {
        assert.isFalse(api.requests.some((request) => request.method === "POST"));
      }
    });
  });

  it.effect("spends the reset of the account it shows, when an older key is refused", () => {
    const refusing = (body: unknown) => (request: HttpClientRequest.HttpClientRequest) =>
      request.headers["authorization"] === "zai-key"
        ? body
        : { success: false, code: 1000, msg: "身份验证失败。" };
    const api = zaiApi({
      [QUOTA]: refusing(quota(90, 20)),
      [RESET_LIST]: refusing(resets([11], [])),
      [RESET_USE]: refusing({ success: true }),
    });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(`${home}/opencode`);
      yield* fs.writeFileString(
        `${home}/opencode/auth.json`,
        encodeJson({ "zai-coding-plan": { type: "api", key: "zai-key" } }),
      );
      const database = new NodeSqlite.DatabaseSync(`${home}/opencode/opencode.db`);
      database.exec(
        "CREATE TABLE credential (id text PRIMARY KEY, integration_id text, value text, active integer, time_created integer, time_updated integer)",
      );
      database
        .prepare("INSERT INTO credential VALUES ('cred', 'zai-coding-plan', ?, NULL, 1, 1)")
        .run(encodeJson({ type: "key", key: "revoked-key" }));
      database.close();

      const input = { enabled: true, serverUrl: "", environment: { XDG_DATA_HOME: home } };
      const limits = yield* readZaiCodingPlanUsageLimits(input);
      assert.strictEqual(limits.resetCredits?.nextCreditId, "FIVE_HOUR:11");
      assert.strictEqual(yield* consumeZaiResetCredit(input), "reset");
      const spent = api.requests.filter((request) => request.url.endsWith(RESET_USE));
      assert.deepStrictEqual(
        spent.map((request) => request.headers["authorization"]),
        ["zai-key"],
      );
    }).pipe(Effect.scoped, Effect.provide(api.layer));
  });

  it.effect("fails with Z.ai's own reason when the reset is rejected", () => {
    const api = zaiApi({
      [QUOTA]: quota(10, 80),
      [RESET_LIST]: resets([], [22]),
      [RESET_USE]: { success: false, msg: "Reset already used this week" },
    });
    return Effect.gen(function* () {
      const error = yield* consumeZaiResetCredit(account()).pipe(Effect.flip);
      assert.strictEqual(error._tag, "ZaiResetRejected");
      assert.include(error.message, "Reset already used this week");
    }).pipe(Effect.provide(api.layer));
  });
});

describe("combineUsageLimits", () => {
  const checkedAt = "2026-09-20T00:00:00.000Z";
  const unsupported = makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
  const failed = makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: "down" });
  const zai = {
    ...makeUsageLimits({
      checkedAt,
      windows: [{ id: "zai_weekly", kind: "weekly", label: "Z.ai · Weekly", usedPercent: 6 }],
    }),
    resetCredits: { availableCount: 1, nextCreditId: "WEEK:22" },
  };
  const asGo = (limits: ServerProviderUsageLimits) => ({
    id: "opencode-go",
    label: "OpenCode Go",
    limits,
  });
  const asZai = (limits: ServerProviderUsageLimits) => ({
    id: "zai-coding-plan",
    label: "Z.ai",
    limits,
  });
  const asUnlid = (limits: SubscriptionLimits) => ({ id: "unlid", label: "Unlid", limits });

  it.effect("shows the subscriptions that answered with their reset credits and usage link", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* combineUsageLimits([asGo(failed), asZai(zai)]), zai);
      const workspace = {
        ...makeUsageLimits({
          checkedAt,
          windows: [
            { id: "budget_all", kind: "other", label: "Console · Shared", usedPercent: 75 },
          ],
        }),
        externalUsage: { label: "Remote workspace", url: "https://opencode.ai/console/wrk" },
      };
      assert.deepStrictEqual(
        yield* combineUsageLimits([asGo(workspace), asZai(unsupported)]),
        workspace,
      );
    }).pipe(Effect.provide(nodeServices)),
  );

  it.effect("is as old as the oldest result it was built from", () =>
    Effect.gen(function* () {
      const older = "2026-09-19T23:00:00.000Z";
      const remembered = { ...zai, checkedAt: older };
      const live = makeUsageLimits({
        checkedAt,
        windows: [{ id: "go_weekly", kind: "weekly", label: "Go · Weekly", usedPercent: 2 }],
      });
      assert.strictEqual(
        (yield* combineUsageLimits([asGo(live), asZai(remembered)])).checkedAt,
        older,
      );
      assert.strictEqual(
        (yield* combineUsageLimits([asZai(remembered), asGo(live)])).checkedAt,
        older,
      );
      assert.strictEqual(
        (yield* combineUsageLimits([asGo(live), asZai(failed)])).checkedAt,
        checkedAt,
      );
    }).pipe(Effect.provide(nodeServices)),
  );

  it.effect("reports a failure over unsupported when nothing answered", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* combineUsageLimits([asGo(unsupported), asZai(failed)]), failed);
      assert.strictEqual(
        yield* combineUsageLimits([asGo(unsupported), asZai(unsupported)]),
        unsupported,
      );
      const rejected = {
        ...makeUnavailableUsageLimits({ checkedAt, reason: "unsupported", message: "rejected" }),
        credentialFingerprint: "zai-fingerprint",
      };
      const { subscriptions, ...reported } = yield* combineUsageLimits([
        asGo(unsupported),
        asZai(rejected),
      ]);
      assert.deepStrictEqual(reported, rejected);
      assert.deepStrictEqual(
        subscriptions?.map(({ id, unavailableMessage }) => [id, unavailableMessage]),
        [["zai-coding-plan", "rejected"]],
      );
    }).pipe(Effect.provide(nodeServices)),
  );

  describe("account identity", () => {
    const withFingerprint = (
      limits: ReturnType<typeof makeUsageLimits>,
      credentialFingerprint: string,
    ) => ({ ...limits, credentialFingerprint });
    const go = withFingerprint(
      makeUsageLimits({
        checkedAt,
        windows: [{ id: "go_weekly", kind: "weekly", label: "Go · Weekly", usedPercent: 2 }],
      }),
      "go-fingerprint",
    );
    const zaiIdentified = withFingerprint(zai, "zai-fingerprint");
    const zaiFailed = {
      ...makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: "down" }),
      credentialFingerprint: "zai-fingerprint",
    };

    const fingerprintOf = (limits: Parameters<typeof combineUsageLimits>[0]) =>
      combineUsageLimits(limits).pipe(
        Effect.map((combined) => combined.credentialFingerprint),
        Effect.provide(nodeServices),
      );

    it.effect("keeps a single subscription's fingerprint unchanged", () =>
      Effect.gen(function* () {
        assert.strictEqual(
          yield* fingerprintOf([asGo(unsupported), asZai(zaiIdentified)]),
          "zai-fingerprint",
        );
        assert.strictEqual(yield* fingerprintOf([asGo(go), asZai(unsupported)]), "go-fingerprint");
      }),
    );

    it.effect("does not count a Console workspace that reports no limits as a subscription", () =>
      Effect.gen(function* () {
        const workspace = { ...unsupported, credentialFingerprint: "workspace:wrk" };
        assert.strictEqual(
          yield* fingerprintOf([asGo(workspace), asZai(zaiIdentified)]),
          "zai-fingerprint",
        );
      }),
    );

    it.effect("names the account by both credentials, whatever the order", () =>
      Effect.gen(function* () {
        const both = yield* fingerprintOf([asGo(go), asZai(zaiIdentified)]);
        assert.isDefined(both);
        assert.strictEqual(yield* fingerprintOf([asZai(zaiIdentified), asGo(go)]), both);
        assert.notStrictEqual(both, "go-fingerprint");
        assert.notStrictEqual(both, "zai-fingerprint");
        // sha256("go-fingerprint\0zai-fingerprint") as node:crypto computed it.
        assert.strictEqual(
          both,
          "6f1d688032076bf006eaa4f3148e4ffb57c179cb47635e8cb6f138dc10cc05ae",
        );
      }),
    );

    it.effect("does not lose the account when one probe fails", () =>
      Effect.gen(function* () {
        assert.strictEqual(
          yield* fingerprintOf([asGo(go), asZai(zaiFailed)]),
          yield* fingerprintOf([asGo(go), asZai(zaiIdentified)]),
        );
      }),
    );

    it.effect("publishes no fingerprint when no credential has one", () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* fingerprintOf([asZai(zai), asGo(unsupported)]), undefined);
      }),
    );

    it.effect(
      "keeps a subscription's bars and the account's identity through one failed check",
      () =>
        Effect.gen(function* () {
          const goFailed = makeUnavailableUsageLimits({
            checkedAt,
            reason: "probeFailed",
            message: "down",
          });
          const goReads = [go, goFailed];
          const readGo = yield* keepLastGoodUsageLimits(Effect.sync(() => goReads.shift() ?? go));
          const readZai = yield* keepLastGoodUsageLimits(Effect.succeed(zaiIdentified));
          const refresh = () =>
            Effect.all([readGo, readZai]).pipe(
              Effect.flatMap(([a, b]) => combineUsageLimits([asGo(a), asZai(b)])),
            );

          const healthy = yield* refresh();
          const afterFailure = yield* refresh();
          assert.deepStrictEqual(
            afterFailure.windows.map((window) => window.id),
            ["go_weekly", "zai_weekly"],
          );
          assert.isDefined(healthy.credentialFingerprint);
          assert.strictEqual(afterFailure.credentialFingerprint, healthy.credentialFingerprint);
        }).pipe(Effect.provide(nodeServices)),
    );
  });

  describe("subscriptions", () => {
    const older = "2026-09-19T23:00:00.000Z";
    const go = {
      ...makeUsageLimits({
        checkedAt,
        windows: [
          { id: "go_rolling", kind: "session", label: "Go · Session", usedPercent: 1 },
          { id: "go_weekly", kind: "weekly", label: "Go · Weekly", usedPercent: 2 },
        ],
      }),
      credentialFingerprint: "go-fingerprint",
    };
    const zaiIdentified = { ...zai, credentialFingerprint: "zai-fingerprint" };

    it.effect("lists each subscription with its own identity, age, windows and credits", () =>
      Effect.gen(function* () {
        const combined = yield* combineUsageLimits([
          asGo(go),
          asZai({ ...zaiIdentified, checkedAt: older }),
        ]);
        assert.deepStrictEqual(combined.subscriptions, [
          {
            id: "opencode-go",
            label: "OpenCode Go",
            credentialFingerprint: "go-fingerprint",
            checkedAt,
            windowIds: ["go_rolling", "go_weekly"],
          },
          {
            id: "zai-coding-plan",
            label: "Z.ai",
            credentialFingerprint: "zai-fingerprint",
            checkedAt: older,
            windowIds: ["zai_weekly"],
            resetCredits: zai.resetCredits,
          },
        ]);
        // Every window of the flat list belongs to exactly one of them.
        assert.sameMembers(
          combined.windows.map((window) => window.id),
          combined.subscriptions!.flatMap((subscription) => subscription.windowIds),
        );
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("leaves everything a client already reads as it was", () =>
      Effect.gen(function* () {
        const { subscriptions: _, ...combined } = yield* combineUsageLimits([
          asGo(go),
          asZai(zaiIdentified),
        ]);
        assert.deepStrictEqual(combined, {
          ...makeUsageLimits({ checkedAt, windows: [...go.windows, ...zai.windows] }),
          // sha256("go-fingerprint\0zai-fingerprint") as node:crypto computed it.
          credentialFingerprint: "6f1d688032076bf006eaa4f3148e4ffb57c179cb47635e8cb6f138dc10cc05ae",
          resetCredits: zai.resetCredits,
        });
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("still names a subscription that is the only one", () =>
      Effect.gen(function* () {
        const combined = yield* combineUsageLimits([asGo(unsupported), asZai(zaiIdentified)]);
        assert.deepStrictEqual(
          combined.subscriptions?.map((subscription) => subscription.id),
          ["zai-coding-plan"],
        );
        assert.strictEqual(combined.credentialFingerprint, "zai-fingerprint");
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("lists OpenCode's own subscription as the plan its windows read", () =>
      Effect.gen(function* () {
        const budget = {
          id: "budget_all",
          kind: "other",
          label: "Console · Shared · All spend",
          usedPercent: 75,
        } as const;
        const workspace = (windows: ServerProviderUsageLimits["windows"]) => ({
          ...makeUsageLimits({ checkedAt, windows }),
          credentialFingerprint: "opencode-workspace:wrk_team",
        });
        const listed = (limits: ServerProviderUsageLimits) =>
          combineUsageLimits([openCodeSubscription(limits), asZai(unsupported)]).pipe(
            Effect.map((combined) =>
              combined.subscriptions?.map(({ id, label, windowIds }) => [id, label, windowIds]),
            ),
          );
        assert.deepStrictEqual(yield* listed(workspace([...go.windows, budget])), [
          ["opencode-go", "OpenCode Go", ["go_rolling", "go_weekly", "budget_all"]],
        ]);
        assert.deepStrictEqual(yield* listed(workspace([budget])), [
          ["opencode-console", "OpenCode Console", ["budget_all"]],
        ]);
        // `go` is what a Go key reads, without a workspace.
        assert.deepStrictEqual(yield* listed(go), [
          ["opencode-go", "OpenCode Go", ["go_rolling", "go_weekly"]],
        ]);
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("says why a subscription reads nothing, without windows of its own", () =>
      Effect.gen(function* () {
        const zaiFailed = { ...failed, credentialFingerprint: "zai-fingerprint" };
        const combined = yield* combineUsageLimits([asGo(go), asZai(zaiFailed)]);
        assert.deepStrictEqual(combined.subscriptions?.[1], {
          id: "zai-coding-plan",
          label: "Z.ai",
          credentialFingerprint: "zai-fingerprint",
          checkedAt,
          windowIds: [],
          unavailableMessage: "down",
        });
        // The account as a whole still answered.
        assert.strictEqual(combined.unavailable, undefined);
        assert.deepStrictEqual(combined.windows, go.windows);
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("lists only subscriptions that name their credential and have something to say", () =>
      Effect.gen(function* () {
        // Without a message it is a subscription the account does not have.
        const lacking = { ...unsupported, credentialFingerprint: "zai-fingerprint" };
        for (const silent of [failed, lacking]) {
          assert.deepStrictEqual(
            (yield* combineUsageLimits([asGo(go), asZai(silent)])).subscriptions?.map(
              (subscription) => subscription.id,
            ),
            ["opencode-go"],
          );
        }

        // `zai` names no credential: its windows still show, under no subscription.
        const combined = yield* combineUsageLimits([asGo(go), asZai(zai)]);
        assert.deepStrictEqual(
          combined.subscriptions?.map((subscription) => subscription.id),
          ["opencode-go"],
        );
        assert.include(
          combined.windows.map((window) => window.id),
          "zai_weekly",
        );
        assert.notProperty(
          yield* combineUsageLimits([asGo(unsupported), asZai(zai)]),
          "subscriptions",
        );
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("lists a subscription that has a balance but no windows", () =>
      Effect.gen(function* () {
        const unlid = {
          ...makeUsageLimits({ checkedAt, windows: [] }),
          credentialFingerprint: "unlid-fingerprint",
          balance: { balanceUsd: 4.99 },
        };
        const combined = yield* combineUsageLimits([asGo(unsupported), asUnlid(unlid)]);
        assert.deepStrictEqual(combined.subscriptions, [
          {
            id: "unlid",
            label: "Unlid",
            credentialFingerprint: "unlid-fingerprint",
            checkedAt,
            windowIds: [],
            balance: { balanceUsd: 4.99 },
          },
        ]);
        assert.deepStrictEqual(combined.windows, []);
        // A balance-only probe is an answered result: its older read still stamps the account.
        assert.strictEqual(
          (yield* combineUsageLimits([asGo(go), asUnlid({ ...unlid, checkedAt: older })]))
            .checkedAt,
          older,
        );
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("carries a balance-only probe's external usage link to the account", () =>
      Effect.gen(function* () {
        const billing = { label: "Balance & billing", url: "https://unlid.ai/account/billing" };
        const unlid = {
          ...makeUsageLimits({ checkedAt, windows: [] }),
          credentialFingerprint: "unlid-fingerprint",
          balance: { balanceUsd: 4.99 },
          externalUsage: billing,
        };
        assert.deepStrictEqual(
          (yield* combineUsageLimits([asGo(unsupported), asUnlid(unlid)])).externalUsage,
          billing,
        );
        // The link is the account's only when the probe that names it answered.
        assert.notProperty(
          yield* combineUsageLimits([
            asGo(go),
            asUnlid({
              ...failed,
              credentialFingerprint: "unlid-fingerprint",
              externalUsage: billing,
            }),
          ]),
          "externalUsage",
        );
      }).pipe(Effect.provide(nodeServices)),
    );

    it.effect("drops a subscription with neither windows nor a balance", () =>
      Effect.gen(function* () {
        const empty = {
          ...makeUsageLimits({ checkedAt, windows: [] }),
          credentialFingerprint: "unlid-fingerprint",
        };
        const combined = yield* combineUsageLimits([asGo(go), asUnlid(empty)]);
        assert.deepStrictEqual(
          combined.subscriptions?.map((subscription) => subscription.id),
          ["opencode-go"],
        );
        assert.notProperty(
          yield* combineUsageLimits([asGo(unsupported), asUnlid(empty)]),
          "subscriptions",
        );
      }).pipe(Effect.provide(nodeServices)),
    );
  });
});

describe("keepLastGoodUsageLimits", () => {
  const checkedAt = "2026-09-20T00:00:00.000Z";
  const good = makeUsageLimits({
    checkedAt,
    windows: [{ id: "zai_weekly", kind: "weekly", label: "Z.ai · Weekly", usedPercent: 6 }],
  });
  const failed = makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: "down" });
  const unsupported = makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });

  const withFingerprint = (limits: ServerProviderUsageLimits, credentialFingerprint: string) => ({
    ...limits,
    credentialFingerprint,
  });

  const run = (reads: readonly ServerProviderUsageLimits[]) =>
    Effect.gen(function* () {
      const remaining = [...reads];
      const probe = yield* keepLastGoodUsageLimits(
        Effect.sync(() => remaining.shift() as ServerProviderUsageLimits),
      );
      return yield* Effect.forEach(reads, () => probe);
    });

  it.effect("returns the last good result when a later read fails", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* run([good, failed, failed]), [good, good, good]);
    }),
  );

  it.effect("lets unsupported replace what it remembered", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* run([good, unsupported]), [good, unsupported]);
    }),
  );

  it.effect("reports a failure when nothing good was remembered", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* run([failed]), [failed]);
    }),
  );

  it.effect("publishes a failure that names a different credential", () =>
    Effect.gen(function* () {
      const goodA = withFingerprint(good, "key-a");
      const failedB = withFingerprint(failed, "key-b");
      assert.deepStrictEqual(yield* run([goodA, failedB, failedB]), [goodA, failedB, failedB]);
    }),
  );

  it.effect("keeps the last good result when the failure names the same credential", () =>
    Effect.gen(function* () {
      const goodA = withFingerprint(good, "key-a");
      assert.deepStrictEqual(yield* run([goodA, withFingerprint(failed, "key-a")]), [goodA, goodA]);
    }),
  );

  it.effect("keeps the last good result when the failure names no credential", () =>
    Effect.gen(function* () {
      const goodA = withFingerprint(good, "key-a");
      assert.deepStrictEqual(yield* run([goodA, failed]), [goodA, goodA]);
    }),
  );
});
