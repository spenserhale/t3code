import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import * as Arr from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";

import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { readStoredApiKey } from "./usageLimits.ts";

const AuthFile = Schema.Record(Schema.String, Schema.Unknown);
const ApiAuth = Schema.Struct({ type: Schema.Literal("api"), key: Schema.String });
const decodeAuthFile = Schema.decodeEffect(Schema.fromJsonString(AuthFile));
const decodeApiAuth = Schema.decodeUnknownOption(ApiAuth);

/** The provider refused the key itself, which says nothing about another key OpenCode holds. */
export class SubscriptionKeyRejected extends Schema.TaggedError<SubscriptionKeyRejected>()(
  "SubscriptionKeyRejected",
  {},
) {
  override get message(): string {
    return "The provider rejected the API key.";
  }
}

const isKeyRejected = Schema.is(SubscriptionKeyRejected);

/** Lowercase hex SHA-256 of the UTF-8 text, the same bytes `node:crypto` produced. */
export const sha256Hex = (text: string) =>
  Digest.Digest.pipe(
    Effect.flatMap((digest) => digest.digest(Digest.sha256, new TextEncoder().encode(text))),
    Effect.map(Hex.encode),
    Effect.orDie,
  );

type Keys = readonly [string, ...string[]];

/**
 * The keys OpenCode may hold for a subscription, the one OpenCode 2 uses first. It keeps keys in
 * its database and imports auth.json only once, so either copy can be out of date.
 */
export const readSubscriptionKeys = Effect.fn("readSubscriptionKeys")(function* (
  env: NodeJS.ProcessEnv,
  integrationId: string,
  environmentKey?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dataHome =
    env.XDG_DATA_HOME ||
    path.join(env.HOME || env.USERPROFILE || (yield* HostProcess.HomeDirectory), ".local", "share");
  const contents =
    env.OPENCODE_AUTH_CONTENT ||
    (yield* fs.readFileString(path.join(dataHome, "opencode", "auth.json")).pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed("{}") : Effect.fail(error),
      }),
    ));
  const auth = decodeApiAuth((yield* decodeAuthFile(contents))[integrationId]);
  // OpenCode overlays stored API credentials after environment credentials.
  const fileKey = (Option.isSome(auth) ? auth.value.key : environmentKey)?.trim();
  // Inline auth overrides everything stored.
  const databaseFile = env.OPENCODE_DB ?? "opencode.db";
  const storedKey =
    env.OPENCODE_AUTH_CONTENT || databaseFile === ":memory:"
      ? undefined
      : yield* readStoredApiKey(path.resolve(dataHome, "opencode", databaseFile), integrationId);
  const keys = [...new Set([storedKey, fileKey])].filter((key): key is string => Boolean(key));
  return Arr.isReadonlyArrayNonEmpty(keys) ? Option.some<Keys>(keys) : Option.none<Keys>();
});

/**
 * Reads with each key in turn until the provider accepts one; the last rejection stands.
 * `isLastKey` says no other key is left to try.
 */
export const withAcceptedKey = <A, E, R>(
  [apiKey, ...others]: Keys,
  read: (apiKey: string, isLastKey: boolean) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Arr.isReadonlyArrayNonEmpty(others)
    ? Effect.catchIf(read(apiKey, false), isKeyRejected, () => withAcceptedKey(others, read))
    : read(apiKey, true);

/**
 * A subscription's limits from the first key its provider accepts. Such providers name no account,
 * so an unkeyed hash of the key does: it matches across environments without a shared secret, and
 * permits offline guesses only at randomly generated keys. A failure is named too, so the account
 * keeps its place on the Limits page. A rejected key is `unsupported`: no outage, so the bars go.
 */
export const readLimitsWithKeys = <Limits extends ServerProviderUsageLimits, E, R>(input: {
  readonly integrationId: string;
  readonly keys: Keys;
  readonly checkedAt: string;
  readonly failed: string;
  readonly rejected: string;
  readonly read: (
    apiKey: string,
    credentialFingerprint: string,
  ) => Effect.Effect<Limits, E | SubscriptionKeyRejected, R>;
}) =>
  withAcceptedKey(input.keys, (apiKey, isLastKey) =>
    Effect.gen(function* () {
      const credentialFingerprint = yield* sha256Hex(`${input.integrationId}\0${apiKey}`);
      return yield* input.read(apiKey, credentialFingerprint).pipe(
        Effect.catchIf(
          (error) => isLastKey || !isKeyRejected(error),
          (error) =>
            Effect.succeed({
              ...makeUnavailableUsageLimits({
                checkedAt: input.checkedAt,
                ...(isKeyRejected(error)
                  ? { reason: "unsupported", message: input.rejected }
                  : { reason: "probeFailed", message: input.failed }),
              }),
              // With a key left untried, whose failure this is stays open.
              ...(isLastKey ? { credentialFingerprint } : {}),
            }),
        ),
      );
    }),
  );
