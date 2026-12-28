import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { mergeSubscriptions } from "./usageLimitSubscriptions.ts";
import { type LimitAccount, collectLimitAccounts, collectLimitPools } from "./usageLimits.ts";
import { collectLimitNotices } from "./usageLimitsCopy.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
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

describe("subscriptions of one provider account", () => {
  const earlier = "2026-09-03T11:00:00.000Z";
  const later = "2026-09-03T11:30:00.000Z";
  const zaiWindow = { ...window, id: "zai_five_hour", label: "Z.ai · 5 hours" };
  const ollamaWindow = {
    id: "ollama_monthly",
    kind: "monthly",
    label: "Ollama · Monthly",
    usedPercent: 20,
  } as const;
  const goWindow = { ...window, id: "go_rolling", label: "Go · Session" };
  const zai = {
    id: "zai-coding-plan",
    label: "Z.ai",
    credentialFingerprint: "zai-key",
    checkedAt: earlier,
    windowIds: ["zai_five_hour"],
  };
  const ollama = {
    id: "ollama-cloud",
    label: "Ollama Cloud",
    credentialFingerprint: "ollama-key",
    checkedAt: earlier,
    windowIds: ["ollama_monthly"],
  };
  const instance = {
    driver: ProviderDriverKind.make("opencode"),
    instanceId: ProviderInstanceId.make("opencode"),
  };
  const opencode = (
    usageLimits: Partial<NonNullable<ServerProvider["usageLimits"]>>,
    overrides: Partial<ServerProvider> = {},
  ) =>
    provider({
      ...instance,
      // The account as a whole is named by its set of credentials and is as old as its oldest read.
      usageLimits: {
        checkedAt: earlier,
        windows: [zaiWindow, ollamaWindow],
        credentialFingerprint: "zai-key+ollama-key",
        subscriptions: [zai, ollama],
        ...usageLimits,
      },
      ...overrides,
    });
  /** What a server that does not list subscriptions publishes: one account under one identity. */
  const unlisted = (
    credentialFingerprint: string,
    windows: NonNullable<ServerProvider["usageLimits"]>["windows"],
    overrides: Partial<ServerProvider> = {},
  ) =>
    provider({
      ...instance,
      usageLimits: { checkedAt: earlier, windows, credentialFingerprint },
      ...overrides,
    });
  const zaiOnly = opencode({
    windows: [zaiWindow],
    credentialFingerprint: "zai-key",
    subscriptions: [zai],
  });
  const environments = (providers: Record<string, ServerProvider>) =>
    new Map(
      Object.entries(providers).map(([label, entry]) => [
        EnvironmentId.make(label),
        { entry: { target: { label } }, serverConfig: { providers: [entry] } },
      ]),
    );
  const signedIn = (account: LimitAccount) => account.environments.map(({ label }) => label);
  const columns = (accounts: readonly LimitAccount[]) =>
    Object.fromEntries(
      collectLimitPools(accounts, now)[0]!.windows.map((row) => [
        row.id,
        row.columns.map((column) => (column.window ? column.account.displayName : null)),
      ]),
    );

  it("counts a subscription once, whatever else each environment is signed in to", () => {
    const accounts = collectLimitAccounts(
      environments({ A: opencode({}), B: opencode({}), C: zaiOnly }),
    );
    expect(
      accounts.map((account) => [account.displayName, account.subscription, signedIn(account)]),
    ).toEqual([
      ["Z.ai", "zai-coding-plan", ["A", "B", "C"]],
      ["Ollama Cloud", "ollama-cloud", ["A", "B"]],
    ]);
    expect(accounts.map((account) => account.limits.windows)).toEqual([
      [zaiWindow],
      [ollamaWindow],
    ]);
    const [pool] = collectLimitPools(accounts, now);
    expect(pool!.windows.map((row) => [row.id, row.members.length, row.usedPercent])).toEqual([
      ["zai_five_hour", 1, 40],
      ["ollama_monthly", 1, 20],
    ]);
  });

  it("takes each subscription from the environment that read it last", () => {
    const accounts = collectLimitAccounts(
      environments({
        A: opencode({
          windows: [
            { ...zaiWindow, usedPercent: 50 },
            { ...ollamaWindow, usedPercent: 10 },
          ],
          subscriptions: [{ ...zai, checkedAt: later }, ollama],
        }),
        B: opencode({
          windows: [
            { ...zaiWindow, usedPercent: 45 },
            { ...ollamaWindow, usedPercent: 30 },
          ],
          subscriptions: [zai, { ...ollama, checkedAt: later }],
        }),
      }),
    );
    expect(
      accounts.map(({ limits }) => [limits.checkedAt, limits.windows[0]?.usedPercent]),
    ).toEqual([
      [later, 50],
      [later, 30],
    ]);
  });

  it("gives a subscription's credit to its account, from the environment that read it last", () => {
    const credit = {
      allowanceUsd: 60,
      balanceUsd: 50,
      periodStart: "2026-08-15T09:30:00.000Z",
      periodEnd: "2026-09-15T09:30:00.000Z",
    };
    const fresher = { ...credit, balanceUsd: 30, openRouterValueUsd: 4 };
    const creditOf = (fleet: Record<string, ServerProvider>) =>
      collectLimitAccounts(environments(fleet)).map((account) => [
        account.displayName,
        account.credit,
      ]);

    expect(
      creditOf({
        A: opencode({ subscriptions: [zai, { ...ollama, credit }] }),
        B: opencode({ subscriptions: [zai, { ...ollama, checkedAt: later, credit: fresher }] }),
      }),
    ).toEqual([
      ["Z.ai", undefined],
      ["Ollama Cloud", fresher],
    ]);
    // The newest read had no credit to report, so the last one that did stands.
    expect(
      creditOf({
        A: opencode({ subscriptions: [zai, { ...ollama, credit }] }),
        B: opencode({ subscriptions: [zai, { ...ollama, checkedAt: later }] }),
      })[1],
    ).toEqual(["Ollama Cloud", credit]);

    // The freshest credit stands wherever it sits among the reads, even past a newer read with none.
    const midway = "2026-09-03T11:15:00.000Z";
    const reads = {
      A: opencode({ subscriptions: [zai, { ...ollama, credit }] }),
      B: opencode({ subscriptions: [zai, { ...ollama, checkedAt: later }] }),
      C: opencode({ subscriptions: [zai, { ...ollama, checkedAt: midway, credit: fresher }] }),
    } as const;
    const orders = [
      ["A", "B", "C"],
      ["A", "C", "B"],
      ["B", "A", "C"],
      ["B", "C", "A"],
      ["C", "A", "B"],
      ["C", "B", "A"],
    ] as const;
    for (const order of orders) {
      const fleet = Object.fromEntries(order.map((label) => [label, reads[label]]));
      expect(creditOf(fleet)[1], order.join("")).toEqual(["Ollama Cloud", fresher]);
    }
  });

  it("offers reset credits on the subscription that banks them", () => {
    const resetCredits = { availableCount: 1, nextCreditId: "WEEK:22" };
    const accounts = collectLimitAccounts(
      environments({
        // A's reset list was down, so only B knows of the credit.
        A: opencode({ subscriptions: [{ ...zai, checkedAt: later }, ollama] }),
        B: opencode({ resetCredits, subscriptions: [{ ...zai, resetCredits }, ollama] }),
      }),
    );
    expect(accounts.map(({ redeem, limits }) => [redeem, limits.resetCredits])).toEqual([
      [{ environmentId: "B", input: { instanceId: "opencode" } }, resetCredits],
      [null, undefined],
    ]);
  });

  it("names each account by its subscription, after the instance's own name", () => {
    const accounts = collectLimitAccounts(
      environments({ A: opencode({}, { displayName: " Work " }) }),
    );
    expect(accounts.map((account) => [account.key, account.displayName])).toEqual([
      ["A:opencode:zai-key", "Work · Z.ai"],
      ["A:opencode:ollama-key", "Work · Ollama Cloud"],
    ]);
  });

  it("keeps windows no subscription claims on an account for the instance", () => {
    const accounts = collectLimitAccounts(
      environments({
        A: opencode({
          windows: [goWindow, zaiWindow],
          credentialFingerprint: "zai-key",
          // Ollama answered with no window this client can draw.
          subscriptions: [zai, ollama],
        }),
      }),
    );
    expect(
      accounts.map((account) => [account.key, account.subscription, account.limits.windows]),
    ).toEqual([
      ["A:opencode:zai-key", "zai-coding-plan", [zaiWindow]],
      ["A:opencode", undefined, [goWindow]],
    ]);
  });

  it("gives a window to the first subscription that claims it", () => {
    const accounts = collectLimitAccounts(
      environments({
        A: opencode({
          windows: [zaiWindow],
          subscriptions: [zai, { ...ollama, windowIds: ["zai_five_hour", "ollama_monthly"] }],
        }),
      }),
    );
    expect(accounts.map((account) => [account.displayName, account.limits.windows])).toEqual([
      ["Z.ai", [zaiWindow]],
    ]);
  });

  it("keeps two keys of one plan apart", () => {
    const otherZai = {
      ...zai,
      credentialFingerprint: "other-zai-key",
      windowIds: ["zai_weekly"],
    };
    const zaiWeekly = {
      ...zaiWindow,
      id: "zai_weekly",
      kind: "weekly",
      label: "Z.ai · Weekly",
    } as const;
    const accounts = collectLimitAccounts(
      environments({
        A: opencode({ windows: [zaiWindow, zaiWeekly], subscriptions: [zai, otherZai] }),
      }),
    );
    expect(
      accounts.map((account) => [account.key, account.limits.windows.map(({ id }) => id)]),
    ).toEqual([
      ["A:opencode:zai-key", ["zai_five_hour"]],
      ["A:opencode:other-zai-key", ["zai_weekly"]],
    ]);
  });

  it("keeps the first of two subscriptions with one credential", () => {
    const accounts = collectLimitAccounts(
      environments({
        A: opencode({
          subscriptions: [zai, { ...ollama, credentialFingerprint: "zai-key" }],
        }),
      }),
    );
    // The later entry is dropped, so its window is left for the instance.
    expect(
      accounts.map((account) => [account.key, account.subscription, account.limits.windows]),
    ).toEqual([
      ["A:opencode:zai-key", "zai-coding-plan", [zaiWindow]],
      ["A:opencode", undefined, [ollamaWindow]],
    ]);
  });

  it("keeps reset credits no subscription carries on the account for the instance", () => {
    const resetCredits = { availableCount: 1, nextCreditId: "WEEK:22" };
    const redeem = { environmentId: "A", input: { instanceId: "opencode" } };
    const fleet = (subscriptions: NonNullable<ServerProvider["usageLimits"]>["subscriptions"]) =>
      collectLimitAccounts(
        environments({
          A: opencode({ windows: [zaiWindow, goWindow], resetCredits, subscriptions }),
        }),
      ).map(({ key, redeem: target, limits }) => [key, target, limits.resetCredits]);
    expect(fleet([zai])).toEqual([
      ["A:opencode:zai-key", null, undefined],
      ["A:opencode", redeem, resetCredits],
    ]);
    expect(fleet([{ ...zai, resetCredits }])).toEqual([
      ["A:opencode:zai-key", redeem, resetCredits],
      ["A:opencode", null, undefined],
    ]);
  });

  it("offers a reset credit once when one environment skips the entry that carries it", () => {
    const resetCredits = { availableCount: 1, nextCreditId: "WEEK:22" };
    const repeat = { ...ollama, credentialFingerprint: "zai-key", resetCredits };
    const accounts = collectLimitAccounts(
      environments({
        // The credit sits on an entry A skips for repeating a credential; B lists that entry alone.
        A: opencode({ resetCredits, subscriptions: [zai, repeat] }),
        B: opencode({
          windows: [ollamaWindow],
          resetCredits,
          credentialFingerprint: "zai-key",
          subscriptions: [repeat],
        }),
      }),
    );
    expect(accounts.filter(({ redeem }) => redeem)).toHaveLength(1);
    expect(accounts.filter(({ limits }) => limits.resetCredits)).toHaveLength(1);
  });

  it("matches a server that reports the same credential as one plain account", () => {
    const older = unlisted("zai-key", [zaiWindow]);
    for (const fleet of [
      { Old: older, New: zaiOnly },
      { New: zaiOnly, Old: older },
    ]) {
      const accounts = collectLimitAccounts(environments(fleet));
      expect(
        accounts.map((account) => [account.displayName, account.subscription, signedIn(account)]),
      ).toEqual([["Z.ai", "zai-coding-plan", Object.keys(fleet)]]);
    }
  });

  it("counts a Console workspace once across environments and keeps two workspaces apart", () => {
    const workspace = (id: string, overrides: Partial<ServerProvider> = {}) => {
      const credentialFingerprint = `opencode-workspace:${id}`;
      return opencode(
        {
          windows: [goWindow],
          credentialFingerprint,
          subscriptions: [
            {
              id: "opencode-go",
              label: "OpenCode Go",
              credentialFingerprint,
              checkedAt: earlier,
              windowIds: ["go_rolling"],
            },
          ],
        },
        overrides,
      );
    };
    const accounts = collectLimitAccounts(
      environments({
        A: workspace("wrk_home"),
        B: workspace("wrk_home"),
        C: workspace("wrk_team", { displayName: "Team" }),
      }),
    );
    expect(accounts.map((account) => [account.displayName, signedIn(account)])).toEqual([
      ["OpenCode Go", ["A", "B"]],
      ["Team · OpenCode Go", ["C"]],
    ]);
    expect(columns(accounts)).toEqual({ go_rolling: ["OpenCode Go", "Team · OpenCode Go"] });
  });

  it("gives a window a column for each account on its plan and no other", () => {
    const otherZai = opencode({
      windows: [{ ...zaiWindow, usedPercent: 60 }],
      credentialFingerprint: "other-zai-key",
      subscriptions: [{ ...zai, label: "Z.ai (other)", credentialFingerprint: "other-zai-key" }],
    });
    expect(columns(collectLimitAccounts(environments({ A: opencode({}), B: otherZai })))).toEqual({
      zai_five_hour: ["Z.ai", "Z.ai (other)"],
      ollama_monthly: ["Ollama Cloud"],
    });
  });

  it("keeps a gap for an account that could report the window", () => {
    const weeklyWindow = { ...goWindow, id: "go_weekly", kind: "weekly" } as const;
    const accounts = collectLimitAccounts(
      environments({
        A: zaiOnly,
        B: unlisted("go-key", [goWindow, weeklyWindow], { displayName: "both" }),
        C: unlisted("other-go-key", [weeklyWindow], { displayName: "weekly" }),
      }),
    );
    expect(columns(accounts)).toEqual({
      zai_five_hour: ["Z.ai"],
      go_rolling: ["both", null],
      go_weekly: ["both", "weekly"],
    });
  });

  const rejectedOllama = {
    ...ollama,
    windowIds: [],
    unavailableMessage: "Ollama rejected the key.",
  };
  const ollamaRejected = opencode({ windows: [zaiWindow], subscriptions: [zai, rejectedOllama] });

  it("says why a subscription reads nothing, beside the ones that answered", () => {
    expect(collectLimitNotices(environments({ A: ollamaRejected }))).toEqual([
      "Ollama Cloud: Ollama rejected the key.",
    ]);
    expect(
      collectLimitAccounts(environments({ A: ollamaRejected })).map(
        (account) => account.subscription,
      ),
    ).toEqual(["zai-coding-plan"]);
    const named = { ...ollamaRejected, displayName: "Work" };
    expect(collectLimitNotices(environments({ A: named, B: zaiOnly }))).toEqual([
      "A · Work · Ollama Cloud: Ollama rejected the key.",
    ]);
    expect(collectLimitNotices(environments({ A: opencode({}) }))).toEqual([]);
  });

  it("says nothing of a subscription another environment reads with the same key", () => {
    expect(collectLimitNotices(environments({ A: ollamaRejected, B: opencode({}) }))).toEqual([]);
    const otherKey = opencode({
      subscriptions: [zai, { ...ollama, credentialFingerprint: "new-ollama-key" }],
    });
    expect(collectLimitNotices(environments({ A: ollamaRejected, B: otherKey }))).toEqual([
      "A · Ollama Cloud: Ollama rejected the key.",
    ]);
  });

  it("lists each subscription once when none could be read", () => {
    const downZai = { ...zai, windowIds: [], unavailableMessage: "Z.ai is down." };
    const nothing = opencode({
      windows: [],
      subscriptions: [downZai, rejectedOllama],
      unavailable: { reason: "probeFailed", message: "Z.ai is down." },
    });
    expect(collectLimitNotices(environments({ A: nothing }))).toEqual([
      "Z.ai: Z.ai is down.",
      "Ollama Cloud: Ollama rejected the key.",
    ]);
    // A failure no subscription reports stays the account's own.
    const unlistedFailure = opencode({
      windows: [],
      subscriptions: [rejectedOllama],
      unavailable: { reason: "probeFailed", message: "OpenCode could not read workspace usage." },
    });
    expect(collectLimitNotices(environments({ A: unlistedFailure }))).toEqual([
      "Ollama Cloud: Ollama rejected the key.",
      "opencode: OpenCode could not read workspace usage.",
    ]);
  });

  describe("balance-only subscriptions", () => {
    const balance = { balanceUsd: 4.99, heldUsd: 0.01, monthSpendUsd: 14.82 };
    const unlid = {
      id: "unlid",
      label: "Unlid",
      credentialFingerprint: "fp1",
      checkedAt: earlier,
      windowIds: [],
    };
    const merged = (subscriptions: NonNullable<ServerProvider["usageLimits"]>["subscriptions"]) => {
      const entries: Array<readonly [string, LimitAccount]> = [];
      mergeSubscriptions(
        (key, account) => entries.push([key, account]),
        { environmentId: EnvironmentId.make("A"), label: "A" },
        provider({ ...instance, usageLimits: { checkedAt: earlier, windows: [], subscriptions } }),
        () => null,
      );
      return entries;
    };

    it("shows a subscription whose balance is its only holding", () => {
      expect(
        merged([{ ...unlid, balance }]).map(([key, { balance: accountBalance, limits }]) => [
          key,
          accountBalance,
          limits.windows,
        ]),
      ).toEqual([["opencode:credential:fp1", balance, []]]);
    });

    it("still drops a subscription with neither window nor balance", () => {
      expect(merged([unlid])).toEqual([]);
    });

    it("merges the same balance-only credential of two environments into one account", () => {
      const reads = (checkedAt: string) =>
        provider({
          ...instance,
          usageLimits: {
            checkedAt,
            windows: [zaiWindow],
            subscriptions: [zai, { ...unlid, checkedAt, balance }],
          },
        });
      const accounts = collectLimitAccounts(environments({ A: reads(earlier), B: reads(later) }));
      expect(
        accounts.map(
          ({ key, subscription, balance: accountBalance, limits }) =>
            [key, subscription, accountBalance, limits.windows] as const,
        ),
      ).toEqual([
        ["A:opencode:zai-key", "zai-coding-plan", undefined, [zaiWindow]],
        ["A:opencode:fp1", "unlid", balance, []],
      ]);
    });

    it("keeps a balance a fresher read does not report", () => {
      const accounts = collectLimitAccounts(
        environments({
          A: provider({
            ...instance,
            usageLimits: {
              checkedAt: earlier,
              windows: [zaiWindow],
              subscriptions: [zai, { ...unlid, balance }],
            },
          }),
          B: provider({
            ...instance,
            usageLimits: {
              checkedAt: later,
              windows: [zaiWindow],
              subscriptions: [zai, { ...unlid, checkedAt: later }],
            },
          }),
        }),
      );
      expect(accounts.map(({ key, balance: accountBalance }) => [key, accountBalance])).toEqual([
        ["A:opencode:zai-key", undefined],
        ["A:opencode:fp1", balance],
      ]);
    });

    it("changes no pooled percentage, for a balance adds no window", () => {
      const withoutIt = collectLimitAccounts(environments({ A: opencode({}) }));
      const withIt = collectLimitAccounts(
        environments({ A: opencode({ subscriptions: [zai, ollama, { ...unlid, balance }] }) }),
      );
      expect(collectLimitPools(withIt, now)[0]!.windows).toEqual(
        collectLimitPools(withoutIt, now)[0]!.windows,
      );
    });

    it("reaches a fully windowless provider's balance through the provider gate", () => {
      const accounts = collectLimitAccounts(
        environments({
          A: provider({
            ...instance,
            usageLimits: {
              checkedAt: earlier,
              windows: [],
              subscriptions: [{ ...unlid, balance }],
            },
          }),
        }),
      );
      expect(accounts.map((account) => account.key)).toEqual(["A:opencode:fp1"]);
      expect(accounts[0]?.subscription).toBe("unlid");
      expect(accounts[0]?.balance?.balanceUsd).toBe(4.99);
      expect(accounts[0]?.limits.windows).toEqual([]);
    });

    it.each([
      ["no subscriptions at all", { checkedAt: earlier, windows: [] }],
      [
        "a subscription with neither window nor balance",
        { checkedAt: earlier, windows: [], subscriptions: [unlid] },
      ],
      [
        "a subscription with reset credits but no drawable window",
        {
          checkedAt: earlier,
          windows: [],
          subscriptions: [
            { ...unlid, resetCredits: { availableCount: 1, nextCreditId: "WEEK:22" } },
          ],
        },
      ],
    ] as const)("still yields nothing for %s", (_name, usageLimits) => {
      expect(
        collectLimitAccounts(environments({ A: provider({ ...instance, usageLimits }) })),
      ).toEqual([]);
    });

    it("does not duplicate an instance name already repeated in a subscription label", () => {
      const copilotWindow = {
        id: "copilot_monthly",
        kind: "monthly",
        label: "GitHub Copilot · Monthly",
        usedPercent: 4,
      } as const;
      const accounts = collectLimitAccounts(
        environments({
          A: provider({
            driver: ProviderDriverKind.make("acpRegistry"),
            instanceId: ProviderInstanceId.make("acpRegistry_copilot"),
            displayName: "GitHub Copilot",
            usageLimits: {
              checkedAt: earlier,
              windows: [copilotWindow],
              credentialFingerprint: "copilot-user",
              subscriptions: [
                {
                  id: "github-copilot",
                  label: "GitHub Copilot · alice",
                  credentialFingerprint: "copilot-user",
                  checkedAt: earlier,
                  windowIds: ["copilot_monthly"],
                },
              ],
            },
          }),
        }),
      );
      expect(accounts.map((account) => account.displayName)).toEqual(["GitHub Copilot · alice"]);
    });
  });
});
