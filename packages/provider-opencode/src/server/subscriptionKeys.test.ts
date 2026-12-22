import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  readLimitsWithKeys,
  readSubscriptionKeys,
  SubscriptionKeyRejected,
  withAcceptedKey,
} from "./subscriptionKeys.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

interface Row {
  readonly value: unknown;
  readonly active?: number | null;
  readonly created?: number;
  readonly id?: string;
}

/** An OpenCode data home with the given `auth.json` key and stored credential rows. */
const dataHome = Effect.fn("dataHome")(function* (input: {
  readonly fileKey?: string;
  readonly rows?: readonly Row[];
}) {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(`${home}/opencode`);
  if (input.fileKey !== undefined) {
    yield* fs.writeFileString(
      `${home}/opencode/auth.json`,
      encodeJson({ demo: { type: "api", key: input.fileKey } }),
    );
  }
  if (input.rows) {
    const database = new NodeSqlite.DatabaseSync(`${home}/opencode/opencode.db`);
    database.exec(
      "CREATE TABLE credential (id text PRIMARY KEY, integration_id text, value text, active integer, time_created integer, time_updated integer)",
    );
    const insert = database.prepare("INSERT INTO credential VALUES (?, ?, ?, ?, ?, ?)");
    for (const [index, row] of input.rows.entries()) {
      const created = row.created ?? index;
      insert.run(
        row.id ?? `cred_${index}`,
        "demo",
        encodeJson(row.value),
        row.active ?? null,
        created,
        created,
      );
    }
    database.close();
  }
  return { XDG_DATA_HOME: home };
});

const stored = (key: string) => ({ type: "key", key });

const keysOf = (env: NodeJS.ProcessEnv, environmentKey?: string) =>
  readSubscriptionKeys(env, "demo", environmentKey).pipe(
    Effect.map(Option.getOrElse((): readonly string[] => [])),
  );

describe("readSubscriptionKeys", () => {
  it.effect("reads a key that only OpenCode 2's database holds", () =>
    Effect.gen(function* () {
      const env = yield* dataHome({ rows: [{ value: stored("db-key"), active: 1 }] });
      assert.deepStrictEqual(yield* keysOf(env), ["db-key"]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("puts the stored key before auth.json's, and lists a shared key once", () =>
    Effect.gen(function* () {
      const both = yield* dataHome({ fileKey: "file-key", rows: [{ value: stored(" db-key ") }] });
      assert.deepStrictEqual(yield* keysOf(both), ["db-key", "file-key"]);
      const same = yield* dataHome({ fileKey: "key", rows: [{ value: stored("key") }] });
      assert.deepStrictEqual(yield* keysOf(same), ["key"]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("takes the account OpenCode 2 has switched to", () =>
    Effect.gen(function* () {
      const env = yield* dataHome({
        rows: [
          { value: stored("off"), active: 0, created: 9 },
          { value: stored("on"), active: 1, created: 1 },
          { value: stored("older"), created: 5 },
        ],
      });
      assert.deepStrictEqual(yield* keysOf(env), ["on"]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("lets auth.json stand when the database has no such key", () =>
    Effect.gen(function* () {
      const none = yield* dataHome({ fileKey: "file-key" });
      assert.deepStrictEqual(yield* keysOf(none), ["file-key"]);
      const oauth = yield* dataHome({
        fileKey: "file-key",
        rows: [{ value: { type: "oauth", access: "token" }, active: 1 }],
      });
      assert.deepStrictEqual(yield* keysOf(oauth), ["file-key"]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("uses the environment's key only when auth.json has none", () =>
    Effect.gen(function* () {
      const empty = yield* dataHome({});
      assert.deepStrictEqual(yield* keysOf(empty, "env-key"), ["env-key"]);
      assert.deepStrictEqual(yield* keysOf(empty), []);
      const file = yield* dataHome({ fileKey: "file-key" });
      assert.deepStrictEqual(yield* keysOf(file, "env-key"), ["file-key"]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("takes inline auth alone, and follows OPENCODE_DB", () =>
    Effect.gen(function* () {
      const env = yield* dataHome({ fileKey: "file-key", rows: [{ value: stored("db-key") }] });
      const inline = encodeJson({ demo: { type: "api", key: "inline" } });
      assert.deepStrictEqual(yield* keysOf({ ...env, OPENCODE_AUTH_CONTENT: inline }), ["inline"]);
      assert.deepStrictEqual(yield* keysOf({ ...env, OPENCODE_DB: ":memory:" }), ["file-key"]);
      const elsewhere = { ...env, XDG_DATA_HOME: "/nonexistent" };
      assert.deepStrictEqual(
        yield* keysOf({ ...elsewhere, OPENCODE_DB: `${env.XDG_DATA_HOME}/opencode/opencode.db` }),
        ["db-key"],
      );
    }).pipe(Effect.provide(services)),
  );
});

const checkedAt = "2026-11-29T00:00:00.000Z";

/** Reads with the given answer per key: limits, a rejection, or an outage. */
const read = (answers: Readonly<Record<string, "ok" | "rejected" | "down">>) => {
  const tried: string[] = [];
  const keys = Object.keys(answers) as [string, ...string[]];
  return {
    tried,
    limits: readLimitsWithKeys({
      integrationId: "demo",
      keys,
      checkedAt,
      failed: "down",
      rejected: "rejected",
      read: (apiKey, credentialFingerprint) => {
        tried.push(apiKey);
        if (answers[apiKey] === "rejected") return Effect.fail(new SubscriptionKeyRejected());
        if (answers[apiKey] === "down") return Effect.fail("offline" as const);
        return Effect.succeed({
          ...makeUsageLimits({ checkedAt, windows: [] }),
          credentialFingerprint,
        });
      },
    }),
  };
};

describe("readLimitsWithKeys", () => {
  it.effect("goes on to the next key only when one is rejected", () =>
    Effect.gen(function* () {
      const alone = yield* read({ good: "ok" }).limits;
      const probe = read({ dead: "rejected", good: "ok" });
      const limits = yield* probe.limits;
      assert.deepStrictEqual(probe.tried, ["dead", "good"]);
      assert.strictEqual(limits.unavailable, undefined);
      assert.strictEqual(limits.credentialFingerprint, alone.credentialFingerprint);

      const first = read({ good: "ok", other: "ok" });
      yield* first.limits;
      assert.deepStrictEqual(first.tried, ["good"]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("says the key was rejected when every key was, naming the last", () =>
    Effect.gen(function* () {
      const named = yield* read({ other: "ok" }).limits;
      const limits = yield* read({ dead: "rejected", other: "rejected" }).limits;
      assert.deepStrictEqual(limits.unavailable, { reason: "unsupported", message: "rejected" });
      assert.strictEqual(limits.credentialFingerprint, named.credentialFingerprint);
    }).pipe(Effect.provide(services)),
  );

  it.effect("names an outage only when no other key could be the account's", () =>
    Effect.gen(function* () {
      const alone = yield* read({ good: "down" }).limits;
      assert.deepStrictEqual(alone.unavailable, { reason: "probeFailed", message: "down" });
      assert.isDefined(alone.credentialFingerprint);

      const probe = read({ dead: "down", good: "ok" });
      const limits = yield* probe.limits;
      assert.deepStrictEqual(probe.tried, ["dead"]);
      assert.strictEqual(limits.unavailable?.reason, "probeFailed");
      assert.strictEqual(limits.credentialFingerprint, undefined);

      const last = yield* read({ dead: "rejected", good: "down" }).limits;
      assert.strictEqual(last.credentialFingerprint, alone.credentialFingerprint);
    }).pipe(Effect.provide(services)),
  );
});

describe("withAcceptedKey", () => {
  it.effect("fails with the last rejection", () =>
    Effect.gen(function* () {
      const error = yield* withAcceptedKey(["one", "two"], () =>
        Effect.fail(new SubscriptionKeyRejected()),
      ).pipe(Effect.flip);
      assert.strictEqual(error._tag, "SubscriptionKeyRejected");
    }),
  );
});
