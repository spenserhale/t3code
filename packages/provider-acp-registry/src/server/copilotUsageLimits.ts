import type {
  ServerProviderUsageLimits,
  ServerProviderUsageSubscription,
} from "@t3tools/contracts/providerUsageLimits";
import {
  makeGitHubCopilotUsageLimitsReader,
  resolveGitHubEndpoints,
  type GitHubCopilotCredentialCandidate,
  type GitHubCopilotUsageLimits,
} from "@t3tools/provider-core/server/copilotUsageLimits";
import {
  makeUnavailableUsageLimits,
  resolveUsageLimitsAfterProbe,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);
const decodeJsonRecord = Schema.decodeOption(Schema.fromJsonString(JsonRecord));

const CopilotUserRef = Schema.Struct({
  host: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  oauth_token: Schema.optionalKey(Schema.String),
  token: Schema.optionalKey(Schema.String),
});
const CopilotConfig = Schema.Struct({
  last_logged_in_user: Schema.optionalKey(CopilotUserRef),
  logged_in_users: Schema.optionalKey(Schema.Array(CopilotUserRef)),
  oauth_token: Schema.optionalKey(Schema.String),
  token: Schema.optionalKey(Schema.String),
});
const decodeCopilotConfig = Schema.decodeUnknownOption(CopilotConfig);

const CopilotAppEntry = Schema.Struct({
  user: Schema.optionalKey(Schema.String),
  oauth_token: Schema.optionalKey(Schema.String),
});
const decodeCopilotAppEntry = Schema.decodeUnknownOption(CopilotAppEntry);

function stripJsoncLineComments(text: string): string {
  return text.replace(/^\s*\/\/.*$/gm, "");
}

function normalizeHost(raw: string | undefined): string | undefined {
  return raw?.trim() ? resolveGitHubEndpoints(raw)?.host : undefined;
}

function hostFromAppKey(key: string): string | undefined {
  const trimmed = key.trim();
  if (!trimmed) return undefined;
  const colon = trimmed.indexOf(":");
  return normalizeHost(colon > 0 ? trimmed.slice(0, colon) : trimmed);
}

const readFileIfPresent = Effect.fn("acpCopilot.readFileIfPresent")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(filePath).pipe(
    Effect.asSome,
    Effect.catchTags({
      PlatformError: () => Effect.succeed(Option.none<string>()),
    }),
  );
});

const readCopilotCliConfig = Effect.fn("acpCopilot.readCopilotCliConfig")(function* (
  env: NodeJS.ProcessEnv,
  home: string,
) {
  const path = yield* Path.Path;
  const copilotHome = env.COPILOT_HOME?.trim() || path.join(home, ".copilot");
  const raw = yield* readFileIfPresent(path.join(copilotHome, "config.json"));
  if (Option.isNone(raw)) {
    return {
      preferredHost: undefined as string | undefined,
      preferredLogin: undefined as string | undefined,
      candidates: [] as readonly GitHubCopilotCredentialCandidate[],
    };
  }
  const parsed = decodeJsonRecord(stripJsoncLineComments(raw.value));
  const config = Option.flatMap(parsed, decodeCopilotConfig);
  if (Option.isNone(config)) {
    return {
      preferredHost: undefined as string | undefined,
      preferredLogin: undefined as string | undefined,
      candidates: [] as readonly GitHubCopilotCredentialCandidate[],
    };
  }
  const value = config.value;
  const preferred = value.last_logged_in_user ?? value.logged_in_users?.[0];
  const preferredHost = normalizeHost(preferred?.host);
  const preferredLogin = preferred?.login?.trim() || undefined;
  const candidates: GitHubCopilotCredentialCandidate[] = [];
  const push = (token: string | undefined, host: string | undefined) => {
    const trimmed = token?.trim();
    const normalizedHost = normalizeHost(host);
    if (trimmed)
      candidates.push({ token: trimmed, ...(normalizedHost ? { host: normalizedHost } : {}) });
  };
  push(value.last_logged_in_user?.oauth_token ?? value.last_logged_in_user?.token, preferredHost);
  push(value.oauth_token ?? value.token, preferredHost);
  for (const user of value.logged_in_users ?? []) {
    push(user.oauth_token ?? user.token, user.host?.trim() || preferredHost);
  }
  return { preferredHost, preferredLogin, candidates };
});

const readCopilotAppsTokens = Effect.fn("acpCopilot.readCopilotAppsTokens")(function* (input: {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly preferredHost: string | undefined;
  readonly preferredLogin: string | undefined;
}) {
  const path = yield* Path.Path;
  const configDirs = [
    ...(input.env.XDG_CONFIG_HOME?.trim()
      ? [path.join(input.env.XDG_CONFIG_HOME.trim(), "github-copilot")]
      : []),
    path.join(input.home, ".config", "github-copilot"),
    ...(input.env.LOCALAPPDATA?.trim()
      ? [path.join(input.env.LOCALAPPDATA.trim(), "github-copilot")]
      : []),
  ];
  const ranked: Array<{
    readonly rank: number;
    readonly candidate: GitHubCopilotCredentialCandidate;
  }> = [];
  for (const dir of new Set(configDirs)) {
    for (const file of ["apps.json", "hosts.json"]) {
      const raw = yield* readFileIfPresent(path.join(dir, file));
      if (Option.isNone(raw)) continue;
      const parsed = decodeJsonRecord(raw.value);
      if (Option.isNone(parsed)) continue;
      for (const [key, entry] of Object.entries(parsed.value)) {
        const decoded = decodeCopilotAppEntry(entry);
        if (Option.isNone(decoded)) continue;
        const token = decoded.value.oauth_token?.trim();
        if (!token) continue;
        const host = hostFromAppKey(key);
        const login = decoded.value.user?.trim();
        const matchesHost =
          !input.preferredHost || !host || host.toLowerCase() === input.preferredHost.toLowerCase();
        const matchesLogin =
          Boolean(input.preferredLogin) &&
          Boolean(login) &&
          login!.toLowerCase() === input.preferredLogin!.toLowerCase();
        // Long-lived gho_ OAuth tokens outrank short-lived ghu_ tokens within the same match tier.
        const rank =
          (matchesLogin && matchesHost ? 0 : matchesHost ? 2 : 4) +
          (token.startsWith("gho_") ? 0 : 1);
        ranked.push({ rank, candidate: { token, ...(host ? { host } : {}) } });
      }
    }
  }
  return ranked.toSorted((left, right) => left.rank - right.rank).map((entry) => entry.candidate);
});

const readGhCliToken = Effect.fn("acpCopilot.readGhCliToken")(function* (input: {
  readonly env: NodeJS.ProcessEnv;
  readonly host: string | undefined;
  readonly login: string | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const args = ["auth", "token"];
  if (input.host) args.push("--hostname", input.host);
  if (input.login) args.push("--user", input.login);
  const env: NodeJS.ProcessEnv = {
    ...input.env,
    GH_PROMPT_DISABLED: "1",
    // Prevent godbus from autolaunching an orphaned dbus-launch daemon on headless Linux hosts.
    ...(platform === "linux" && !input.env.DBUS_SESSION_BUS_ADDRESS
      ? { DBUS_SESSION_BUS_ADDRESS: "disabled:" }
      : {}),
  };
  return yield* spawner.string(ChildProcess.make("gh", args, { env })).pipe(
    Effect.timeout("3 seconds"),
    Effect.map((output) => {
      const token = output.trim();
      return token
        ? Option.some<GitHubCopilotCredentialCandidate>({
            token,
            ...(input.host ? { host: input.host } : {}),
          })
        : Option.none<GitHubCopilotCredentialCandidate>();
    }),
    Effect.orElseSucceed(() => Option.none<GitHubCopilotCredentialCandidate>()),
  );
});

const readDirectCopilotCliCandidates = Effect.fn("acpCopilot.readDirectCopilotCliCandidates")(
  function* (env: NodeJS.ProcessEnv) {
    const home = env.HOME || env.USERPROFILE || (yield* HostProcess.HomeDirectory);
    const envHost = normalizeHost(env.GH_HOST);
    const envCandidates: GitHubCopilotCredentialCandidate[] = [];
    for (const name of ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const) {
      const token = env[name]?.trim();
      if (token) envCandidates.push({ token, ...(envHost ? { host: envHost } : {}) });
    }
    if (envHost && envHost.toLowerCase() !== "github.com") {
      for (const name of ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const) {
        const token = env[name]?.trim();
        if (token) envCandidates.push({ token, host: envHost });
      }
    }

    const config = yield* readCopilotCliConfig(env, home);
    const preferredHost = envHost ?? config.preferredHost;
    const appsCandidates = yield* readCopilotAppsTokens({
      env,
      home,
      preferredHost,
      preferredLogin: config.preferredLogin,
    });
    return {
      candidates: [...envCandidates, ...config.candidates, ...appsCandidates],
      preferredHost,
      preferredLogin: config.preferredLogin,
    };
  },
);

function toServerUsageLimits(probed: GitHubCopilotUsageLimits): ServerProviderUsageLimits {
  const { credit, subscriptionLabel, planLabel: _planLabel, ...base } = probed;
  if (!base.credentialFingerprint) return base;
  const hasContent = base.unavailable ? Boolean(base.unavailable.message) : base.windows.length > 0;
  if (!hasContent) return base;
  const subscription: ServerProviderUsageSubscription = {
    id: "github-copilot",
    label: subscriptionLabel ?? "GitHub Copilot",
    credentialFingerprint: base.credentialFingerprint,
    checkedAt: base.checkedAt,
    windowIds: base.windows.map((window) => window.id),
    ...(base.unavailable?.message ? { unavailableMessage: base.unavailable.message } : {}),
    ...(credit ? { credit } : {}),
  };
  return { ...base, subscriptions: [subscription] };
}

export interface AcpCopilotUsageProbeResult {
  readonly usageLimits: ServerProviderUsageLimits;
  readonly auth?: { readonly label?: string | undefined };
}

/**
 * Stateful GitHub Copilot limits probe for ACP Registry Copilot CLI instances.
 * Retains the last good reading across transient probe failures for the same account.
 */
export const makeAcpCopilotUsageLimits = Effect.fn("makeAcpCopilotUsageLimits")(function* (input: {
  readonly enabled: boolean;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const reader = yield* makeGitHubCopilotUsageLimitsReader();
  const lastGood = yield* Ref.make<
    | { readonly limits: ServerProviderUsageLimits; readonly planLabel: string | undefined }
    | undefined
  >(undefined);

  const probe = Effect.fn("readAcpCopilotUsageLimits")(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const unsupported = makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    if (!input.enabled) return { usageLimits: unsupported } satisfies AcpCopilotUsageProbeResult;

    const probed = yield* Effect.gen(function* () {
      const { candidates, preferredHost, preferredLogin } = yield* readDirectCopilotCliCandidates(
        input.environment,
      );
      if (candidates.length > 0) {
        const direct = yield* reader.read({ candidates });
        const allRejected =
          direct.unavailable?.reason === "unsupported" &&
          direct.unavailable.message === "GitHub rejected the Copilot token.";
        if (!allRejected) return direct;
      }
      // Fall back to `gh auth token` only when direct env/config tokens are absent or all rejected.
      const ghToken = yield* readGhCliToken({
        env: input.environment,
        host: preferredHost,
        login: preferredLogin,
      });
      if (Option.isNone(ghToken)) {
        return candidates.length > 0
          ? ({
              ...makeUnavailableUsageLimits({
                checkedAt,
                reason: "unsupported",
                message: "GitHub rejected the Copilot token.",
              }),
            } satisfies GitHubCopilotUsageLimits)
          : (unsupported as GitHubCopilotUsageLimits);
      }
      return yield* reader.read({ candidates: [ghToken.value] });
    }).pipe(
      Effect.orElseSucceed((): GitHubCopilotUsageLimits =>
        makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "GitHub Copilot could not read usage.",
        }),
      ),
    );

    const packaged = toServerUsageLimits(probed);
    const resolved = yield* Ref.modify(lastGood, (previous) => {
      const otherAccount =
        packaged.credentialFingerprint !== undefined &&
        packaged.credentialFingerprint !== previous?.limits.credentialFingerprint;
      const nextLimits = otherAccount
        ? packaged
        : (resolveUsageLimitsAfterProbe({ published: previous?.limits, probed: packaged }) ??
          packaged);
      const planLabel = nextLimits === previous?.limits ? previous.planLabel : probed.planLabel;
      return [
        { limits: nextLimits, planLabel },
        { limits: nextLimits, planLabel },
      ] as const;
    });

    return {
      usageLimits: resolved.limits,
      ...(resolved.planLabel ? { auth: { label: resolved.planLabel } } : {}),
    } satisfies AcpCopilotUsageProbeResult;
  });

  return probe();
});
