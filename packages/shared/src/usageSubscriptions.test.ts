import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  USAGE_CONTRACT_VERSION,
  type UsageBucket,
  type UsageDay,
  type UsageProviderKind,
  type UsageSummary,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import type { LimitPresentations } from "./usageLimits.ts";
import type { EnvironmentUsage } from "./usageMerge.ts";
import { subscriptionUsage } from "./usageSubscriptions.ts";

const home = EnvironmentId.make("home");
const work = EnvironmentId.make("work");
const drivers: Record<string, string> = { claude: "claudeAgent" };
const driverOf = (provider: UsageProviderKind) => drivers[provider] ?? provider;

function provider(driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-03T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const claude = (email: string) =>
  provider("claudeAgent", { auth: { status: "authenticated", email } });

function openCode(plans: ReadonlyArray<readonly [id: string, label: string, key: string]>) {
  return provider("opencode", {
    usageLimits: {
      checkedAt: "2026-09-03T11:00:00.000Z",
      windows: [],
      subscriptions: plans.map(([id, label, credentialFingerprint]) => ({
        id,
        label,
        credentialFingerprint,
        checkedAt: "2026-09-03T11:00:00.000Z",
        windowIds: [],
      })),
    },
  });
}

function bucket(provider: UsageProviderKind, model: string, costUsd: number): UsageBucket {
  return {
    day: "2026-08-07" as UsageDay,
    provider,
    model,
    sourcePath: `/home/${provider}`,
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    costUsd,
    cacheSavingsUsd: 0,
    costSource: "modelPriced",
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
  };
}

function usage(
  environmentId: EnvironmentId,
  buckets: readonly UsageBucket[],
  hostId: string = environmentId,
): EnvironmentUsage {
  const summary: UsageSummary = {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-08-07T00:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-08-01" as UsageDay,
    untilDay: "2026-08-31" as UsageDay,
    buckets,
    sources: [...new Set(buckets.map((entry) => entry.provider))].map((kind) => ({
      fingerprint: {
        hostId,
        provider: kind,
        resolvedHomePath: `/home/${kind}`,
        volumeId: `vol-${hostId}`,
      },
      status: "ok" as const,
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    })),
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 10 },
    scanDurationMs: 1,
  };
  return { environmentId, label: environmentId, summary };
}

function presentations(
  providers: Readonly<Record<string, readonly ServerProvider[]>>,
): LimitPresentations {
  return new Map(
    Object.entries(providers).map(([id, listed]) => [
      EnvironmentId.make(id),
      { entry: { target: { label: id } }, serverConfig: { providers: listed } },
    ]),
  );
}

const rows = (
  environments: readonly EnvironmentUsage[],
  providers: Readonly<Record<string, readonly ServerProvider[]>>,
) =>
  subscriptionUsage(
    environments,
    presentations(providers),
    driverOf,
    USAGE_CONTRACT_VERSION,
  ).subscriptions.map(({ subscription, costUsd, environments: machines }) => [
    subscription.key,
    subscription.kind,
    costUsd,
    machines.join("+"),
  ]);

describe("subscriptionUsage", () => {
  it("credits a provider's usage to the login its machine has, one row per login", () => {
    expect(
      rows(
        [
          usage(home, [bucket("claude", "claude-fable-5", 10)]),
          usage(work, [bucket("claude", "claude-fable-5", 4)]),
          usage(EnvironmentId.make("mini"), [bucket("claude", "claude-fable-5", 2)]),
        ],
        {
          home: [claude("Me@Home.dev")],
          work: [claude("me@work.dev")],
          mini: [claude("me@home.dev")],
        },
      ),
    ).toEqual([
      ["claudeAgent:me@home.dev", "account", 12, "home+mini"],
      ["claudeAgent:me@work.dev", "account", 4, "work"],
    ]);
  });

  it("credits OpenCode usage to the plan of the provider that answered", () => {
    const zai = ["zai-coding-plan", "Z.ai", "key-zai"] as const;
    const result = subscriptionUsage(
      [
        usage(home, [
          bucket("opencode", "zai-coding-plan/glm-5.3", 5),
          bucket("opencode", "ollama-cloud/glm-5.3", 3),
          bucket("opencode", "github-copilot/gpt-6.1", 2),
          bucket("opencode", "glm-5.3", 1),
        ]),
        // This machine lost its Ollama Cloud key; what it recorded was still that plan's.
        usage(work, [
          bucket("opencode", "zai-coding-plan/glm-5.3", 7),
          bucket("opencode", "ollama-cloud/glm-5.3", 6),
        ]),
      ],
      presentations({
        home: [openCode([zai, ["ollama-cloud", "Ollama Cloud", "key-ollama"]])],
        work: [openCode([zai])],
      }),
      driverOf,
      USAGE_CONTRACT_VERSION,
    );
    expect(
      result.subscriptions.map(({ subscription, costUsd }) => [
        subscription.key,
        subscription.kind,
        subscription.name,
        costUsd,
      ]),
    ).toEqual([
      ["opencode:credential:key-zai", "plan", "Z.ai", 12],
      ["opencode:credential:key-ollama", "plan", "Ollama Cloud", 9],
      ["opencode:route:github-copilot", "route", null, 2],
      ["opencode:unknown", "unknown", null, 1],
    ]);
    expect([...result.daily[0]!.byProvider].map(([key, entry]) => [key, entry.costUsd])).toEqual([
      ["opencode:credential:key-zai", 12],
      ["opencode:credential:key-ollama", 9],
      ["opencode:route:github-copilot", 2],
      ["opencode:unknown", 1],
    ]);
    expect(result.daily[0]!.costUsd).toBe(24);
  });

  it("names no login where a machine has two of one provider, or none", () => {
    expect(
      rows(
        [
          usage(home, [bucket("claude", "claude-fable-5", 10), bucket("pi", "glm-5.3", 1)]),
          usage(work, [bucket("claude", "claude-fable-5", 4)]),
        ],
        {
          home: [
            claude("me@home.dev"),
            { ...claude("me@work.dev"), instanceId: ProviderInstanceId.make("claude_work") },
          ],
          work: [claude("me@work.dev")],
        },
      ),
    ).toEqual([
      ["claude:unknown", "unknown", 10, "home"],
      ["claudeAgent:me@work.dev", "account", 4, "work"],
      ["pi:unknown", "unknown", 1, "home"],
    ]);
  });

  it("counts a directory two servers on one machine both read once", () => {
    expect(
      rows(
        [
          usage(home, [bucket("claude", "claude-fable-5", 10)], "host"),
          usage(work, [bucket("claude", "claude-fable-5", 10)], "host"),
        ],
        { home: [claude("me@home.dev")], work: [claude("me@home.dev")] },
      ).map(([key, , costUsd]) => [key, costUsd]),
    ).toEqual([["claudeAgent:me@home.dev", 10]]);
  });

  it("attributes OpenCode github-copilot usage to each machine's GitHub Copilot subscription", () => {
    const mini = EnvironmentId.make("mini");
    const result = subscriptionUsage(
      [
        usage(home, [bucket("opencode", "github-copilot/claude-fable-5.2", 8)]),
        usage(mini, [bucket("opencode", "github-copilot/gpt-5", 3)]),
        usage(work, [bucket("opencode", "github-copilot/claude-fable-5.2", 5)]),
      ],
      presentations({
        home: [openCode([["github-copilot", "GitHub Copilot · spenserhale", "user-personal"]])],
        mini: [openCode([["github-copilot", "GitHub Copilot · spenserhale", "user-personal"]])],
        work: [openCode([["github-copilot", "GitHub Copilot · spenserhale-rw", "user-work"]])],
      }),
      driverOf,
      USAGE_CONTRACT_VERSION,
    );
    expect(
      result.subscriptions.map(({ subscription, costUsd, environments: machines }) => [
        subscription.key,
        subscription.kind,
        subscription.name,
        costUsd,
        machines.join("+"),
      ]),
    ).toEqual([
      [
        "opencode:credential:user-personal",
        "plan",
        "GitHub Copilot · spenserhale",
        11,
        "home+mini",
      ],
      ["opencode:credential:user-work", "plan", "GitHub Copilot · spenserhale-rw", 5, "work"],
    ]);
  });

  it("attributes OpenCode openrouter usage to its OpenRouter subscription", () => {
    const result = subscriptionUsage(
      [
        usage(home, [
          bucket("opencode", "openrouter/anthropic/claude-sonnet-4", 4),
          bucket("opencode", "openrouter/meta-llama/llama-4-maverick:free", 0),
        ]),
      ],
      presentations({
        home: [openCode([["openrouter", "OpenRouter", "or-key-fp"]])],
      }),
      driverOf,
      USAGE_CONTRACT_VERSION,
    );
    expect(
      result.subscriptions.map(({ subscription, costUsd }) => [
        subscription.key,
        subscription.kind,
        subscription.name,
        costUsd,
      ]),
    ).toEqual([["opencode:credential:or-key-fp", "plan", "OpenRouter", 4]]);
  });
});
