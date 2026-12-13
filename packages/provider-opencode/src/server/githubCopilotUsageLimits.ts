import * as NodeSqlite from "node:sqlite";

import {
  makeGitHubCopilotUsageLimitsReader,
  type GitHubCopilotCredentialCandidate,
  type GitHubCopilotUsageLimits,
} from "@t3tools/provider-core/server/copilotUsageLimits";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const AuthFile = Schema.Record(Schema.String, Schema.Unknown);
const OAuthRecord = Schema.Struct({
  type: Schema.Literal("oauth"),
  refresh: Schema.optionalKey(Schema.String),
  access: Schema.optionalKey(Schema.String),
  enterpriseUrl: Schema.optionalKey(Schema.String),
  metadata: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        enterpriseUrl: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
const KeyRecord = Schema.Struct({
  type: Schema.Literals(["api", "key"]),
  key: Schema.String,
  enterpriseUrl: Schema.optionalKey(Schema.String),
  metadata: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        enterpriseUrl: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

const decodeAuthFile = Schema.decodeEffect(Schema.fromJsonString(AuthFile));
const decodeOAuth = Schema.decodeUnknownOption(OAuthRecord);
const decodeKey = Schema.decodeUnknownOption(KeyRecord);
const decodeStoredOAuth = Schema.decodeOption(Schema.fromJsonString(OAuthRecord));
const decodeStoredKey = Schema.decodeOption(Schema.fromJsonString(KeyRecord));

function candidatesFromRecord(record: unknown): readonly GitHubCopilotCredentialCandidate[] {
  const oauth = decodeOAuth(record);
  if (Option.isSome(oauth)) {
    const host = oauth.value.enterpriseUrl?.trim() || oauth.value.metadata?.enterpriseUrl?.trim();
    // OpenCode stores the GitHub OAuth token in `refresh`; `access` may be a short-lived proxy token.
    return [oauth.value.refresh, oauth.value.access]
      .map((token) => token?.trim())
      .filter((token): token is string => Boolean(token))
      .map((token) => ({ token, ...(host ? { host } : {}) }));
  }
  const api = decodeKey(record);
  if (Option.isSome(api)) {
    const token = api.value.key.trim();
    const host = api.value.enterpriseUrl?.trim() || api.value.metadata?.enterpriseUrl?.trim();
    return token ? [{ token, ...(host ? { host } : {}) }] : [];
  }
  return [];
}

function readStoredCopilotCandidates(databasePath: string, integrationId: string) {
  return Effect.try({
    try: () => {
      const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
      try {
        database.exec("PRAGMA busy_timeout = 100");
        const row = database
          .prepare(
            `SELECT value FROM credential
             WHERE integration_id = ? AND active IS NOT 0
             ORDER BY active DESC, time_created DESC, id DESC LIMIT 1`,
          )
          .get(integrationId);
        if (typeof row?.value !== "string") return [];
        const oauth = decodeStoredOAuth(row.value);
        if (Option.isSome(oauth)) {
          const host =
            oauth.value.enterpriseUrl?.trim() || oauth.value.metadata?.enterpriseUrl?.trim();
          return [oauth.value.refresh, oauth.value.access]
            .map((token) => token?.trim())
            .filter((token): token is string => Boolean(token))
            .map((token): GitHubCopilotCredentialCandidate => ({
              token,
              ...(host ? { host } : {}),
            }));
        }
        const key = decodeStoredKey(row.value);
        if (Option.isSome(key)) {
          const token = key.value.key.trim();
          const host = key.value.enterpriseUrl?.trim() || key.value.metadata?.enterpriseUrl?.trim();
          return token ? [{ token, ...(host ? { host } : {}) }] : [];
        }
        return [];
      } finally {
        database.close();
      }
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed((): readonly GitHubCopilotCredentialCandidate[] => []));
}

const readOpenCodeCopilotCandidates = Effect.fn("readOpenCodeCopilotCandidates")(function* (
  env: NodeJS.ProcessEnv,
  integrationId: string,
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
  const auth = yield* decodeAuthFile(contents).pipe(
    Effect.orElseSucceed((): Readonly<Record<string, unknown>> => ({})),
  );
  const fileCandidates = candidatesFromRecord(auth[integrationId]);

  const databaseFile = env.OPENCODE_DB ?? "opencode.db";
  const storedCandidates =
    env.OPENCODE_AUTH_CONTENT || databaseFile === ":memory:"
      ? []
      : yield* readStoredCopilotCandidates(
          path.resolve(dataHome, "opencode", databaseFile),
          integrationId,
        );

  return [...storedCandidates, ...fileCandidates];
});

export interface OpenCodeCopilotAccountInput {
  readonly enabled: boolean;
  readonly serverUrl: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly integrationId?: "github-copilot" | "github-copilot-enterprise" | undefined;
}

/**
 * GitHub Copilot usage limits for the account OpenCode is signed in to.
 * External OpenCode servers own their credentials; never read the host's account for them.
 */
export const makeOpenCodeGitHubCopilotUsageLimits = Effect.fn(
  "makeOpenCodeGitHubCopilotUsageLimits",
)(function* (input: OpenCodeCopilotAccountInput) {
  const reader = yield* makeGitHubCopilotUsageLimitsReader();
  const integrationId = input.integrationId ?? "github-copilot";

  const readLimits = Effect.fn("readOpenCodeGitHubCopilotUsageLimits")(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const unsupported: GitHubCopilotUsageLimits = makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
    });
    if (!input.enabled || input.serverUrl.trim()) return unsupported;

    return yield* Effect.gen(function* () {
      const candidates = yield* readOpenCodeCopilotCandidates(
        input.environment,
        integrationId,
      ).pipe(Effect.timeout("5 seconds"));
      if (candidates.length === 0) return unsupported;
      return yield* reader.read({ candidates, providerIds: [integrationId] });
    }).pipe(
      Effect.orElseSucceed((): GitHubCopilotUsageLimits =>
        makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "GitHub Copilot could not read usage.",
        }),
      ),
    );
  });
  return readLimits();
});
