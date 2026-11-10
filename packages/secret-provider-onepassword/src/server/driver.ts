import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import {
  defineSecretProviderDriver,
  type SecretProviderLogin,
  type SecretProviderLoginField,
  type SecretProviderLoginValues,
} from "@t3tools/secret-provider-core/server/driver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { definition, type OnePasswordSecretProviderConfig } from "../shared/definition.ts";

const ONE_PASSWORD_BINARY = "op";
// Bounds a read long enough to reach for a fingerprint reader, short enough not to wedge a rebuild.
const READ_TIMEOUT = Duration.seconds(45);

// `--cache=false` skips the `op daemon`, which hangs on prompts a background server cannot show.
// A service account token reaches only this child's environment. `--account` is left out with it:
// how `op` combines the two is undocumented.
const runOnePassword = Effect.fn("OnePasswordDriver.runOnePassword")(function* (
  { account, serviceAccountToken }: OnePasswordSecretProviderConfig,
  command: "read" | "inject" | "item" | "vault",
  args: ReadonlyArray<string>,
) {
  const spawnCommand = yield* resolveSpawnCommand(ONE_PASSWORD_BINARY, [
    "--cache=false",
    command,
    ...(serviceAccountToken ? [] : [`--account=${account}`]),
    ...args,
  ]);
  return yield* spawnAndCollect(
    ONE_PASSWORD_BINARY,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      shell: spawnCommand.shell,
      ...(serviceAccountToken
        ? {
            env: { OP_SERVICE_ACCOUNT_TOKEN: Redacted.make(serviceAccountToken) },
            extendEnv: true,
          }
        : {}),
    }),
  );
});

// A secret is passed on verbatim; surrounding whitespace can be part of it.
const nonEmpty = (value: string) => (value.trim().length > 0 ? value : undefined);

const readOne = Effect.fn("OnePasswordDriver.readOne")(function* (
  config: OnePasswordSecretProviderConfig,
  reference: string,
) {
  const result = yield* runOnePassword(config, "read", ["--no-newline", reference]);
  if (result.code !== 0) {
    yield* Effect.logWarning("Could not read secret from 1Password", {
      stage: "read",
      exitCode: result.code,
    });
    return undefined;
  }
  return nonEmpty(result.stdout);
});

// One `op inject` costs one unlock for every reference in the template. `op` ignores piped stdin
// from Node, so the template goes through a temp file. A random separator after every reference
// keeps one secret from shifting the others, and leaves any trailing newline outside the values.
const readTogether = Effect.fn("OnePasswordDriver.readTogether")(function* (
  config: OnePasswordSecretProviderConfig,
  references: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const separator = `__t3-secret-${yield* (yield* SecureRandom.SecureRandom).uuidV4()}__`;
  const templatePath = yield* fileSystem.makeTempFileScoped({ prefix: "t3code-op-inject-" });
  yield* fileSystem.writeFileString(
    templatePath,
    references.map((reference) => `{{ ${reference} }}${separator}`).join(""),
  );
  const result = yield* runOnePassword(config, "inject", ["-i", templatePath]);
  const values = result.stdout.split(separator);
  const trailing = values.pop();
  if (
    result.code !== 0 ||
    values.length !== references.length ||
    trailing === undefined ||
    trailing.trim().length > 0
  ) {
    yield* Effect.logWarning("Could not batch-read secrets from 1Password", {
      stage: "inject",
      exitCode: result.code,
      references: references.length,
    });
    return undefined;
  }
  return values.map(nonEmpty);
}, Effect.scoped);

const recover = <A, E extends { readonly _tag: string }, R>(
  stage: "read" | "inject",
  effect: Effect.Effect<A | undefined, E, R>,
) =>
  effect.pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not run 1Password", { stage, error: error._tag }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

const boundedLogin = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A | undefined, E, R>,
) =>
  effect.pipe(
    Effect.timeoutOption(READ_TIMEOUT),
    Effect.map(Option.getOrUndefined),
    Effect.catch((error) =>
      Effect.logWarning("Could not run 1Password", { stage: "login", error: error._tag }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

const ListedItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  vault: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
  urls: Schema.optional(Schema.Array(Schema.Struct({ href: Schema.String }))),
});
const decodeListedItems = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ListedItem)),
);
const decodeVaults = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String }))),
);

// Fields are read one property at a time: an item can hold fields a login never uses, such as an
// address whose value is an object, and those must not make the whole item unreadable.
const decodeItem = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ fields: Schema.optional(Schema.Array(Schema.Unknown)) })),
);
const textOf = (field: unknown, key: "type" | "purpose" | "value" | "totp") => {
  const value =
    typeof field === "object" && field !== null
      ? (field as Readonly<Record<string, unknown>>)[key]
      : undefined;
  return typeof value === "string" ? value : undefined;
};

/** Logins with at least one website; the rest could never match a page. */
const parseLoginList = (
  stdout: string,
  vaultId: string | undefined,
): ReadonlyArray<SecretProviderLogin> | undefined =>
  Option.getOrUndefined(
    Option.map(decodeListedItems(stdout), (items) =>
      items.flatMap((item) => {
        const urls = (item.urls ?? []).map((url) => url.href).filter((href) => href.length > 0);
        if (urls.length === 0) return [];
        const vault = item.vault?.name;
        return [
          {
            id: item.id,
            title: item.title,
            ...(vault ? { vault } : {}),
            ...(vaultId === undefined ? {} : { vaultId }),
            urls,
          },
        ];
      }),
    ),
  );

/** Picks the requested values out of `op item get --format json`. */
const parseLoginValues = (
  stdout: string,
  fields: ReadonlyArray<SecretProviderLoginField>,
): SecretProviderLoginValues | undefined => {
  const item = Option.getOrUndefined(decodeItem(stdout));
  if (item === undefined) return undefined;
  const itemFields = item.fields ?? [];
  const values: SecretProviderLoginValues = {};
  for (const field of fields) {
    const [kind, key, wanted] =
      field === "totp"
        ? (["type", "totp", "OTP"] as const)
        : (["purpose", "value", field.toUpperCase()] as const);
    const value = itemFields
      .filter((candidate) => textOf(candidate, kind) === wanted)
      .map((candidate) => textOf(candidate, key))
      .find((text) => text !== undefined);
    if (value !== undefined && value.length > 0) values[field] = value;
  }
  return values;
};

const listItems = Effect.fn("OnePasswordDriver.listItems")(function* (
  config: OnePasswordSecretProviderConfig,
  vaultId: string | undefined,
) {
  const result = yield* runOnePassword(config, "item", [
    "list",
    ...(vaultId === undefined ? [] : [`--vault=${vaultId}`]),
    "--categories=Login",
    "--format=json",
  ]);
  const logins = result.code === 0 ? parseLoginList(result.stdout, vaultId) : undefined;
  if (logins === undefined) {
    yield* Effect.logWarning("Could not list 1Password logins", { exitCode: result.code });
  }
  return logins;
});

const listVaults = Effect.fn("OnePasswordDriver.listVaults")(function* (
  config: OnePasswordSecretProviderConfig,
) {
  const result = yield* runOnePassword(config, "vault", ["list", "--format=json"]);
  const vaults = result.code === 0 ? Option.getOrUndefined(decodeVaults(result.stdout)) : undefined;
  if (vaults === undefined) {
    yield* Effect.logWarning("Could not list 1Password vaults", { exitCode: result.code });
  }
  return vaults;
});

// A service account must name a vault once it sees more than one, so it lists each vault it was
// given. Its reads are rate limited: one call for the vaults, then one per vault, two at a time.
const listLogins = Effect.fn("OnePasswordDriver.listLogins")(function* (
  config: OnePasswordSecretProviderConfig,
) {
  if (!config.serviceAccountToken) return yield* boundedLogin(listItems(config, undefined));
  const vaults = yield* boundedLogin(listVaults(config));
  if (vaults === undefined) return undefined;
  const listed = yield* Effect.forEach(
    vaults.filter((vault) => !vault.id.startsWith("-")),
    (vault) => boundedLogin(listItems(config, vault.id)),
    { concurrency: 2 },
  );
  // A vault that cannot be listed hides only its own logins.
  const usable = listed.filter(Predicate.isNotUndefined);
  return listed.length > 0 && usable.length === 0 ? undefined : usable.flat();
});

// An item id is unique in an account. A service account must also name its vault, by id, which
// keeps vault names out of the arguments.
const readLogin = Effect.fn("OnePasswordDriver.readLogin")(function* (
  config: OnePasswordSecretProviderConfig,
  login: SecretProviderLogin,
  fields: ReadonlyArray<SecretProviderLoginField>,
) {
  if (login.id.startsWith("-") || login.vaultId?.startsWith("-")) return undefined;
  const result = yield* runOnePassword(config, "item", [
    "get",
    login.id,
    ...(login.vaultId === undefined ? [] : [`--vault=${login.vaultId}`]),
    "--reveal",
    "--format=json",
  ]);
  const values = result.code === 0 ? parseLoginValues(result.stdout, fields) : undefined;
  if (values === undefined) {
    yield* Effect.logWarning("Could not read 1Password login", { exitCode: result.code });
  }
  return values;
});

export const driver = defineSecretProviderDriver({
  kind: definition.kind,
  definition,
  read: Effect.fn("OnePasswordDriver.read")(function* (config, references) {
    // One deadline covers the batch and the fallback; a reference not read by then is unreadable.
    const values: Array<string | undefined> = references.map(() => undefined);
    const outcome = yield* Effect.gen(function* () {
      if (references.length > 1) {
        const together = yield* recover("inject", readTogether(config, references));
        if (together !== undefined) return together;
      }
      yield* Effect.forEach(
        references,
        (reference, index) =>
          recover("read", readOne(config, reference)).pipe(
            Effect.map((value) => {
              values[index] = value;
            }),
          ),
        { discard: true },
      );
      return values;
    }).pipe(Effect.timeoutOption(READ_TIMEOUT));
    if (Option.isSome(outcome)) return outcome.value;
    yield* Effect.logWarning("1Password did not answer in time", {
      references: references.length,
    });
    return values;
  }),
  logins: {
    list: listLogins,
    read: (config, login, fields) => boundedLogin(readLogin(config, login, fields)),
  },
});
