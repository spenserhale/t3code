import type { SecretProviderVault } from "@t3tools/contracts/secretProviderVaults";
import type { SecretProviderKind } from "@t3tools/contracts/settings";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { SecretProviderDefinition } from "../shared/definition.ts";

/** What the server gives every driver. A driver builds anything else it needs itself. */
export type SecretProviderDriverServices =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | SecureRandom.SecureRandom;

/**
 * The vaults a driver may open, by the provider's own vault ids. The server adds it to a config
 * for each use and never stores it: absent opens every vault the config can, empty opens none.
 */
export interface SecretProviderVaultLimit {
  readonly vaults?: ReadonlyArray<string>;
}

/** A copy of a plain-object config limited to these vault ids, or with no limit when undefined. */
export const withSecretProviderVaults = (
  config: unknown,
  vaults: ReadonlyArray<string> | undefined,
): unknown => {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return config;
  const { vaults: _stored, ...rest } = config as Readonly<Record<string, unknown>>;
  return vaults === undefined ? rest : { ...rest, vaults: [...vaults] };
};

const isVaultIds = Schema.is(Schema.Array(Schema.String));

export type SecretProviderLoginField = "username" | "password" | "totp";

/** A saved website login, without any of its secrets. */
export interface SecretProviderLogin {
  readonly id: string;
  readonly title: string;
  /** Shown to the user choosing among logins, never to the agent. Absent when none is saved. */
  readonly username?: string;
  readonly vault?: string;
  /** For a provider that must name the vault to read the login. Server-side only. */
  readonly vaultId?: string;
  /** Websites the provider would autofill this login on. */
  readonly urls: ReadonlyArray<string>;
}

export type SecretProviderLoginValues = Partial<Record<SecretProviderLoginField, string>> & {
  readonly hasTotp?: boolean;
};

/** What the provider's generator makes: letters always, digits and symbols when asked. */
export interface SecretProviderPasswordRecipe {
  readonly length: number;
  readonly digits: boolean;
  readonly symbols: boolean;
}

/** A login to save for a sign-up. The provider generates its password. */
export interface SecretProviderNewLogin {
  /** A vault name or id. */
  readonly vault: string;
  readonly title: string;
  readonly url: string;
  readonly username: string;
  readonly recipe: SecretProviderPasswordRecipe;
  readonly notes: string;
}

/** Optional: a provider that can sign the built-in browser in to websites. */
export interface SecretProviderLogins<Config = unknown> {
  /** `undefined` when the provider could not be read. */
  readonly list: (
    config: Config,
  ) => Effect.Effect<
    ReadonlyArray<SecretProviderLogin> | undefined,
    never,
    SecretProviderDriverServices
  >;
  readonly read: (
    config: Config,
    login: SecretProviderLogin,
    fields: ReadonlyArray<SecretProviderLoginField>,
  ) => Effect.Effect<SecretProviderLoginValues | undefined, never, SecretProviderDriverServices>;
  /**
   * Optional: the login a reference the user named, such as `op://Vault/Item`, points to, read
   * without its secrets. `undefined` when it names no login this config can open.
   */
  readonly lookup?: (
    config: Config,
    reference: string,
  ) => Effect.Effect<SecretProviderLogin | undefined, never, SecretProviderDriverServices>;
  /**
   * Optional: saves a new login with a password the provider generates, so the password is never
   * on a command line. `undefined` when it was not saved. The password comes back only when the
   * save showed it; otherwise the caller reads it with `read`, keeping the saved login if that fails.
   */
  readonly create?: (
    config: Config,
    login: SecretProviderNewLogin,
  ) => Effect.Effect<
    { readonly login: SecretProviderLogin; readonly password: string | undefined } | undefined,
    never,
    SecretProviderDriverServices
  >;
  /**
   * Optional: replaces a login's password with a newly generated one. `undefined` when it was not
   * replaced; the password comes back only when the change showed it, as with `create`.
   */
  readonly regeneratePassword?: (
    config: Config,
    login: SecretProviderLogin,
    recipe: SecretProviderPasswordRecipe,
  ) => Effect.Effect<
    { readonly password: string | undefined } | undefined,
    never,
    SecretProviderDriverServices
  >;
}

export type SecretProviderIdentityField =
  | "firstName"
  | "middleInitial"
  | "lastName"
  | "email"
  | "phone"
  | "company"
  | "jobTitle"
  | "birthDate"
  | "address"
  | "street"
  | "city"
  | "state"
  | "postalCode"
  | "country"
  | "username";

/** A saved identity (name, contact details, address), without its values. */
export interface SecretProviderIdentity {
  readonly id: string;
  readonly title: string;
  readonly vault?: string;
  /** For a provider that must name the vault to read the identity. Server-side only. */
  readonly vaultId?: string;
}

/**
 * `birthDate` is `YYYY-MM-DD` when the provider stores a date; `country` is as the provider gives
 * it, a name or a code. `address` is the whole address on one line; its parts come with it when
 * the provider can tell them apart.
 */
export type SecretProviderIdentityValues = Partial<Record<SecretProviderIdentityField, string>>;

/** Optional: a provider that can fill personal details into sign-up forms. */
export interface SecretProviderIdentities<Config = unknown> {
  /** `undefined` when the provider could not be read. */
  readonly list: (
    config: Config,
  ) => Effect.Effect<
    ReadonlyArray<SecretProviderIdentity> | undefined,
    never,
    SecretProviderDriverServices
  >;
  readonly read: (
    config: Config,
    identity: SecretProviderIdentity,
  ) => Effect.Effect<SecretProviderIdentityValues | undefined, never, SecretProviderDriverServices>;
  /** Optional: the identity a reference the user named points to, without its values. */
  readonly lookup?: (
    config: Config,
    reference: string,
  ) => Effect.Effect<SecretProviderIdentity | undefined, never, SecretProviderDriverServices>;
}

/** Optional: a provider whose config keeps to the vaults its `vaults` limit names. */
export interface SecretProviderVaults<Config = unknown> {
  /** Every vault the config can open, whatever limit it carries; `undefined` when it could not list. */
  readonly list: (
    config: Config,
  ) => Effect.Effect<
    ReadonlyArray<SecretProviderVault> | undefined,
    never,
    SecretProviderDriverServices
  >;
}

export interface SecretProviderDriver {
  readonly kind: SecretProviderKind;
  readonly definition: SecretProviderDefinition;
  /**
   * Values in input order; `undefined` marks a reference that could not be read. `config` has
   * decoded with the definition's `configSchema` and every reference passed its `isReference`.
   */
  readonly read: (
    config: unknown,
    references: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string | undefined>, never, SecretProviderDriverServices>;
  readonly logins?: SecretProviderLogins;
  readonly identities?: SecretProviderIdentities;
  /**
   * Optional: whether this config reads without anyone present, such as with a service account
   * token. Configuring one is the user's approval, so it is used without asking.
   */
  readonly unattended?: (config: unknown) => boolean;
  readonly vaults?: SecretProviderVaults;
}

/** Every function gets the config with the vault limit the server added, if any. */
export const defineSecretProviderDriver = <Config>(driver: {
  readonly kind: SecretProviderKind;
  readonly definition: SecretProviderDefinition<Config>;
  readonly read: (
    config: Config & SecretProviderVaultLimit,
    references: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string | undefined>, never, SecretProviderDriverServices>;
  readonly logins?: SecretProviderLogins<Config & SecretProviderVaultLimit>;
  readonly identities?: SecretProviderIdentities<Config & SecretProviderVaultLimit>;
  readonly unattended?: (config: Config & SecretProviderVaultLimit) => boolean;
  readonly vaults?: SecretProviderVaults<Config>;
}): SecretProviderDriver => {
  const isStoredConfig = Schema.is(driver.definition.configSchema);
  // The schema passes keys it does not name, so the limit is checked here: a malformed one reads
  // nothing rather than every vault.
  const isConfig = (config: unknown): config is Config & SecretProviderVaultLimit => {
    if (!isStoredConfig(config)) return false;
    const vaults = (config as SecretProviderVaultLimit).vaults;
    return vaults === undefined || isVaultIds(vaults);
  };
  const logins = driver.logins;
  const lookupLogin = logins?.lookup;
  const create = logins?.create;
  const regeneratePassword = logins?.regeneratePassword;
  const identities = driver.identities;
  const lookupIdentity = identities?.lookup;
  const unattended = driver.unattended;
  const vaults = driver.vaults;
  return {
    kind: driver.kind,
    definition: driver.definition,
    read: (config, references) =>
      isConfig(config)
        ? driver.read(config, references)
        : Effect.succeed(references.map(() => undefined)),
    ...(unattended === undefined
      ? {}
      : { unattended: (config) => isConfig(config) && unattended(config) }),
    ...(vaults === undefined
      ? {}
      : {
          vaults: {
            list: (config) => {
              const unlimited = withSecretProviderVaults(config, undefined);
              return isConfig(unlimited) ? vaults.list(unlimited) : Effect.undefined;
            },
          },
        }),
    ...(logins === undefined
      ? {}
      : {
          logins: {
            list: (config) => (isConfig(config) ? logins.list(config) : Effect.undefined),
            read: (config, login, fields) =>
              isConfig(config) ? logins.read(config, login, fields) : Effect.undefined,
            ...(lookupLogin === undefined
              ? {}
              : {
                  lookup: (config, reference) =>
                    isConfig(config) ? lookupLogin(config, reference) : Effect.undefined,
                }),
            ...(create === undefined
              ? {}
              : {
                  create: (config, login) =>
                    isConfig(config) ? create(config, login) : Effect.undefined,
                }),
            ...(regeneratePassword === undefined
              ? {}
              : {
                  regeneratePassword: (config, login, recipe) =>
                    isConfig(config) ? regeneratePassword(config, login, recipe) : Effect.undefined,
                }),
          },
        }),
    ...(identities === undefined
      ? {}
      : {
          identities: {
            list: (config) => (isConfig(config) ? identities.list(config) : Effect.undefined),
            read: (config, identity) =>
              isConfig(config) ? identities.read(config, identity) : Effect.undefined,
            ...(lookupIdentity === undefined
              ? {}
              : {
                  lookup: (config, reference) =>
                    isConfig(config) ? lookupIdentity(config, reference) : Effect.undefined,
                }),
          },
        }),
  };
};
