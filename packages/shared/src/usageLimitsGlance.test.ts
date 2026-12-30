// oxlint-disable effecttsgo/global-date -- Token days are listed from fixed epochs.
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { type LimitGroupState, NO_LIMIT_GROUPS } from "./usageLimitGroups.ts";
import { paceLabel } from "./usageLimitPace.ts";
import { type LimitAccount } from "./usageLimits.ts";
import { collectLimitGlance, formatCheckedAgo, setInLimitGlance } from "./usageLimitsGlance.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const checkedAt = "2026-09-03T11:57:00.000Z";
const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const cursor = ProviderDriverKind.make("cursor");

type Window = LimitAccount["limits"]["windows"][number];

const session = (usedPercent: number): Window => ({
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T13:05:00.000Z",
});

const weekly = (usedPercent: number): Window => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent,
  windowDurationMins: 10_080,
  resetsAt: "2026-09-10T04:00:00.000Z",
});

function account(
  overrides: Partial<Omit<LimitAccount, "limits">> & Pick<LimitAccount, "key">,
  windows: readonly Window[] = [session(40)],
  checked = checkedAt,
): LimitAccount {
  return {
    driver: codex,
    displayName: null,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: { checkedAt: checked, windows },
    ...overrides,
  };
}

const NAMES: Record<string, string> = { codex: "Codex", claudeAgent: "Claude", cursor: "Cursor" };
const nameOf = (entry: LimitAccount) => entry.displayName ?? NAMES[entry.driver] ?? entry.driver;

const glance = (accounts: readonly LimitAccount[], groups = NO_LIMIT_GROUPS) =>
  collectLimitGlance(accounts, groups, now, nameOf);

const rows = (accounts: readonly LimitAccount[]) =>
  glance(accounts).sections.flatMap((section) => section.rows);

describe("collectLimitGlance", () => {
  it("keeps Z.ai tools out of Quick View, including the stale-window fallback", () => {
    const tools: Window = {
      id: "zai_tools_monthly",
      kind: "monthly",
      label: "Z.ai · Tools",
      usedPercent: 95,
    };
    const source = account(
      { key: "zai", displayName: "Z.ai", driver: ProviderDriverKind.make("opencode") },
      [session(1), weekly(1), tools],
    );
    expect(
      rows([source])[0]?.pools.flatMap((pool) => pool.windows.map((window) => window.id)),
    ).toEqual(["five_hour", "seven_day"]);
    expect(source.limits.windows).toContain(tools);
    expect(rows([account({ key: "tools-only" }, [tools])])).toEqual([]);
    expect(
      rows([
        account({ key: "stale" }, [{ ...session(1), resetsAt: "2026-09-03T11:00:00.000Z" }, tools]),
      ]),
    ).toMatchObject([{ resetSinceChecked: true, pools: [] }]);
  });

  it("lists the limits turned on for it and leaves out the ones turned off", () => {
    const spend: Window = {
      id: "monthly_spend",
      kind: "monthly",
      label: "Monthly spend",
      usedPercent: 20,
    };
    const fable = { ...weekly(51), id: "seven_day_fable", label: "Fable" };
    const main = account({ key: "main", driver: claude, email: "main@example.com" }, [
      weekly(33),
      fable,
      spend,
    ]);
    const old = account(
      { key: "old", email: "old@example.com" },
      [weekly(10)],
      "2026-08-28T12:00:00.000Z",
    );
    const member = (entry: LimitAccount, id: string) => ({
      account: entry,
      window: entry.limits.windows.find((window) => window.id === id)!,
    });
    const shown = (groups: LimitGroupState) =>
      glance([main, old], groups).sections.flatMap(({ rows }) =>
        rows.flatMap((row) =>
          row.pools.flatMap((pool) => pool.windows.map((window) => [pool.label, window.id])),
        ),
      );

    const picked = setInLimitGlance(
      setInLimitGlance(
        NO_LIMIT_GROUPS,
        [member(main, "seven_day_fable"), member(old, "seven_day")],
        false,
      ),
      [member(main, "monthly_spend")],
      true,
    );
    expect(shown(picked)).toEqual([
      ["Overall", "seven_day"],
      ["Monthly spend", "monthly_spend"],
    ]);
    // The account left out was the stalest, so it no longer dates the popup.
    expect(glance([main, old]).checkedAt).toBe(old.limits.checkedAt);
    expect(glance([main, old], picked).checkedAt).toBe(main.limits.checkedAt);

    const back = setInLimitGlance(
      setInLimitGlance(picked, [member(main, "monthly_spend")], false),
      [member(main, "seven_day_fable"), member(old, "seven_day")],
      true,
    );
    expect(back).toEqual(NO_LIMIT_GROUPS);
  });

  it("keeps every live reset window together without combining their balances", () => {
    const [row] = rows([account({ key: "a" }, [weekly(24), session(88)])]);
    expect(row?.pools).toMatchObject([
      {
        label: null,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            remainingPercent: 12,
            resetsIn: "resets in 1h 5m",
          },
          { id: "seven_day", kind: "weekly", label: "Weekly", remainingPercent: 76 },
        ],
      },
    ]);
  });

  it("separates Claude's overall and scoped consumption limits", () => {
    const fable = { ...weekly(51), id: "seven_day_fable", label: "Fable" };
    const spend: Window = {
      id: "monthly_spend",
      kind: "monthly",
      label: "Monthly spend",
      usedPercent: 0,
    };
    const source = account({ key: "a", driver: claude }, [fable, weekly(33), session(10), spend]);
    const pools = rows([source])[0]?.pools;
    expect(pools).toMatchObject([
      {
        label: "Overall",
        windows: [{ id: "five_hour" }, { id: "seven_day", remainingPercent: 67 }],
      },
      { label: "Fable", windows: [{ id: "seven_day_fable", remainingPercent: 49 }] },
    ]);
    expect(pools?.flatMap((pool) => pool.windows.map((window) => window.id))).toEqual([
      "five_hour",
      "seven_day",
      "seven_day_fable",
    ]);
    expect(source.limits.windows).toContain(spend);
    expect(rows([account({ key: "spend-only", driver: claude }, [spend])])).toEqual([]);
    expect(
      rows([
        account({ key: "stale", driver: claude }, [
          { ...weekly(33), resetsAt: "2026-09-03T11:00:00.000Z" },
          spend,
        ]),
      ]),
    ).toMatchObject([{ resetSinceChecked: true, pools: [] }]);
  });

  it.each([
    {
      server: "current",
      shared: ["Claude and GPT session", "Claude and GPT weekly"],
      argon: "Gemini 4 Argon weekly",
      gemini: ["Session", "Weekly"],
    },
    {
      server: "older",
      shared: ["Claude and GPT · 5-hour", "Claude and GPT · Weekly"],
      argon: "Gemini 4 Argon · Weekly",
      gemini: ["Gemini · 5-hour", "Gemini · Weekly"],
    },
  ] as const)(
    "pairs Antigravity windows by consumption identity, keeping shared and model-specific pools distinct ($server server labels)",
    ({ shared, argon, gemini }) => {
      const ag = ProviderDriverKind.make("antigravity");
      const window = (id: string, label: string, kind: Window["kind"]): Window => ({
        id,
        label,
        kind,
        usedPercent: 0,
      });
      const source = account({ key: "a", driver: ag }, [
        window("3p-weekly", shared[1], "weekly"),
        window("gemini-argon-wtu-weekly", argon, "weekly"),
        window("gemini-weekly", gemini[1], "weekly"),
        window("3p-5h", shared[0], "session"),
        window("gemini-5h", gemini[0], "session"),
      ]);
      const [row] = rows([source]);
      // Pools follow the order Limits lists them in; this checks only how windows pair up.
      const byLabel = [...(row?.pools ?? [])].sort((left, right) =>
        String(left.label).localeCompare(String(right.label)),
      );
      expect(byLabel).toMatchObject([
        { label: "Claude and GPT", windows: [{ id: "3p-5h" }, { id: "3p-weekly" }] },
        {
          label: "Gemini",
          windows: [{ id: "gemini-5h", resetsIn: null, pace: null }, { id: "gemini-weekly" }],
        },
        { label: "Gemini 4 Argon", windows: [{ id: "gemini-argon-wtu-weekly" }] },
      ]);
      expect(source.limits.windows).toHaveLength(5);
    },
  );

  it("keeps OpenCode Go's windows together under its name", () => {
    const [row] = rows([
      account({ key: "go", driver: ProviderDriverKind.make("opencode") }, [
        { ...session(10), id: "go_rolling", label: "Go session" },
        { ...weekly(20), id: "go_weekly", label: "Go weekly" },
      ]),
    ]);
    expect(row?.pools).toMatchObject([
      { label: "Go", windows: [{ id: "go_rolling" }, { id: "go_weekly" }] },
    ]);
  });

  it("names Codex's credit cap when a plan window shares its period", () => {
    const monthly = (id: string, label: string): Window => ({
      id,
      kind: "monthly",
      label,
      usedPercent: 20,
    });
    const [row] = rows([
      account({ key: "free", driver: codex }, [
        monthly("primary", "Monthly"),
        monthly("individual", "Monthly credit limit"),
      ]),
    ]);
    expect(row?.pools).toMatchObject([
      { label: "Overall", windows: [{ id: "primary" }] },
      { label: "Monthly credit limit", windows: [{ id: "individual" }] },
    ]);
  });

  it("keeps legacy Gemini quota without inventing a reset period", () => {
    const [row] = rows([
      account({ key: "legacy", driver: ProviderDriverKind.make("antigravity") }, [
        { id: "gemini-quota", kind: "other", label: "Gemini · Reported quota", usedPercent: 0 },
      ]),
    ]);
    expect(row?.pools).toMatchObject([
      {
        label: "Gemini",
        windows: [
          { kind: "other", remainingPercent: 100, resetsAt: null, resetsIn: null, pace: null },
        ],
      },
    ]);
  });

  it("orders subscriptions by their soonest current reset, leaving unknown resets last", () => {
    const { resetsAt: _reset, ...unknown } = session(10);
    expect(
      rows([
        account({ key: "unknown", driver: claude }, [unknown]),
        account({ key: "later", email: "later@example.com" }, [weekly(20)]),
        account({ key: "first", driver: cursor }, [session(30)]),
      ]).map((row) => row.account.key),
    ).toEqual(["first", "later", "unknown"]);
  });

  it("orders subscriptions by their longer window, not the session window that resets first", () => {
    const paired = (sessionResetsAt: string, weeklyResetsAt: string): Window[] => [
      { ...session(1), resetsAt: sessionResetsAt },
      { ...weekly(2), resetsAt: weeklyResetsAt },
    ];
    // Muse's session resets in 27m but its week runs for another 4d 22h;
    // Z.ai's session has 1h 17m to run but its week ends in 1d.
    expect(
      rows([
        account(
          { key: "claude-code" },
          paired("2026-09-03T12:27:00.000Z", "2026-09-08T10:00:00.000Z"),
        ),
        account({ key: "zai" }, paired("2026-09-03T13:17:00.000Z", "2026-09-04T12:00:00.000Z")),
      ]).map((row) => row.account.key),
    ).toEqual(["zai", "claude-code"]);
  });

  it("drops expired nested windows without dropping live sibling allowances", () => {
    const expired = { ...session(80), resetsAt: "2026-09-03T11:00:00.000Z" };
    expect(rows([account({ key: "a" }, [expired, weekly(30)])])[0]?.pools).toMatchObject([
      { windows: [{ id: "seven_day", remainingPercent: 70 }] },
    ]);
    expect(rows([account({ key: "a" }, [expired])])[0]?.pools).toEqual([]);
  });

  it("shows the window an account has least of left", () => {
    expect(rows([account({ key: "a" }, [session(50), weekly(16)])])).toMatchObject([
      { name: "Codex", windowLabel: "Session", remainingPercent: 50, resetsIn: "resets in 1h 5m" },
    ]);
    expect(rows([account({ key: "a" }, [session(10), weekly(45)])])).toMatchObject([
      { windowLabel: "Weekly", remainingPercent: 55, resetsIn: "resets in 6d 16h" },
    ]);
  });

  it("gives windows with the same share left to the shorter one", () => {
    expect(rows([account({ key: "a" }, [weekly(30), session(30)])])).toMatchObject([
      { windowLabel: "Session", remainingPercent: 70 },
    ]);
    // 29.6% and 30.4% used both read as 70% left.
    expect(rows([account({ key: "a" }, [weekly(30.4), session(29.6)])])).toMatchObject([
      { windowLabel: "Session", remainingPercent: 70 },
    ]);
  });

  it("leaves out Cursor's combined figure when both of its allowances are known", () => {
    const monthly = (id: string, label: string, usedPercent: number): Window => ({
      id,
      kind: "monthly",
      label,
      usedPercent,
    });
    const total = monthly("totalPercentUsed", "Total", 90);
    const auto = monthly("autoPercentUsed", "Auto", 10);
    const api = monthly("apiPercentUsed", "API", 30);

    expect(rows([account({ key: "a", driver: cursor }, [total, auto, api])])).toMatchObject([
      { name: "Cursor", windowLabel: "Other Models", remainingPercent: 70 },
    ]);
    expect(
      rows([account({ key: "a", driver: cursor }, [total, auto, api])])[0]?.pools,
    ).toMatchObject([
      {
        label: "Cursor Models",
        windows: [{ id: "autoPercentUsed", label: "Monthly", remainingPercent: 90 }],
      },
      {
        label: "Other Models",
        windows: [{ id: "apiPercentUsed", label: "Monthly", remainingPercent: 70 }],
      },
    ]);
    expect(rows([account({ key: "a", driver: cursor }, [total, auto])])).toMatchObject([
      { windowLabel: "Overall", remainingPercent: 10 },
    ]);
  });

  it("decides Cursor's hidden figure over the whole section, as the page does", () => {
    const monthly = (id: string, label: string, usedPercent: number): Window => ({
      id,
      kind: "monthly",
      label,
      usedPercent,
    });
    const total = monthly("totalPercentUsed", "Total", 90);
    const auto = monthly("autoPercentUsed", "Auto", 10);
    const api = monthly("apiPercentUsed", "API", 30);

    // Between them the two accounts report both allowances, so the page hides
    // Overall for both, though the first has no API figure of its own.
    expect(
      rows([
        account({ key: "a", driver: cursor, email: "a@example.com" }, [total, auto]),
        account({ key: "b", driver: cursor, email: "b@example.com" }, [total, api]),
      ]).map((row) => [row.account.key, row.windowLabel, row.remainingPercent]),
    ).toEqual([
      ["a", "Cursor Models", 90],
      ["b", "Other Models", 70],
    ]);
    // Alone, the first reports only Auto and Overall, so Overall stays.
    expect(
      rows([account({ key: "a", driver: cursor, email: "a@example.com" }, [total, auto])]),
    ).toMatchObject([{ windowLabel: "Overall", remainingPercent: 10 }]);
    // Groups pool separately, so the second account's allowance does not hide Overall in the first's.
    const grouped = glance(
      [
        account({ key: "a", driver: cursor, email: "a@example.com" }, [total, auto]),
        account({ key: "b", driver: cursor, email: "b@example.com" }, [total, api]),
      ],
      { enabled: true, assignments: {} },
    );
    expect(
      grouped.sections.map((entry) => entry.rows.map((row) => [row.account.key, row.windowLabel])),
    ).toEqual([[["a", "Overall"]], [["b", "Overall"]]]);
  });

  it("keeps a row for a Cursor account that reports only the hidden window", () => {
    const monthly = (id: string, label: string, usedPercent: number): Window => ({
      id,
      kind: "monthly",
      label,
      usedPercent,
    });
    const total = monthly("totalPercentUsed", "Total", 90);
    const auto = monthly("autoPercentUsed", "Auto", 10);
    const api = monthly("apiPercentUsed", "API", 30);

    // Between them the other two accounts report both allowances, so Overall is hidden.
    expect(
      rows([
        account({ key: "a", driver: cursor, email: "a@example.com" }, [auto]),
        account({ key: "b", driver: cursor, email: "b@example.com" }, [api]),
        account({ key: "c", driver: cursor, email: "c@example.com" }, [total]),
      ]).map((row) => [row.account.key, row.windowLabel, row.remainingPercent]),
    ).toEqual([
      ["a", "Cursor Models", 90],
      ["b", "Other Models", 70],
      ["c", "Overall", 10],
    ]);
  });

  it("falls back to a Cursor account's hidden window once its shown ones have reset", () => {
    const monthly = (id: string, label: string, usedPercent: number, resetsAt: string): Window => ({
      id,
      kind: "monthly",
      label,
      usedPercent,
      resetsAt,
    });
    const past = "2026-09-03T11:00:00.000Z";
    const future = "2026-09-20T00:00:00.000Z";
    const api = monthly("apiPercentUsed", "API", 30, future);
    const accounts = (total: Window) => [
      account({ key: "a", driver: cursor, email: "a@example.com" }, [
        total,
        monthly("autoPercentUsed", "Auto", 10, past),
        monthly("apiPercentUsed", "API", 30, past),
      ]),
      account({ key: "b", driver: cursor, email: "b@example.com" }, [
        monthly("autoPercentUsed", "Auto", 10, future),
        api,
      ]),
    ];

    expect(
      rows(accounts(monthly("totalPercentUsed", "Total", 90, future))).map((row) => [
        row.account.key,
        row.resetSinceChecked,
        row.windowLabel,
        row.remainingPercent,
      ]),
    ).toEqual([
      ["a", false, "Overall", 10],
      ["b", false, "Other Models", 70],
    ]);
    // With Overall reset too, every window the account reports has reset.
    expect(
      rows(accounts(monthly("totalPercentUsed", "Total", 90, past))).map((row) => [
        row.account.key,
        row.resetSinceChecked,
      ]),
    ).toEqual([
      ["b", false],
      ["a", true],
    ]);
  });

  it("passes over a window that has reset since it was read", () => {
    const expired = { ...session(80), resetsAt: "2026-09-03T11:00:00.000Z" };

    expect(rows([account({ key: "a" }, [expired, weekly(30)])])).toMatchObject([
      { windowLabel: "Weekly", remainingPercent: 70, resetSinceChecked: false },
    ]);
  });

  it("marks a row whose every window has reset, with no figure of its own", () => {
    const expired = { ...session(80), resetsAt: "2026-09-03T11:00:00.000Z" };
    const weeklyExpired = { ...weekly(30), resetsAt: "2026-09-03T11:59:59.999Z" };

    expect(rows([account({ key: "a" }, [expired, weeklyExpired])])).toEqual([
      expect.objectContaining({
        resetSinceChecked: true,
        windowLabel: null,
        remainingPercent: null,
        resetsIn: null,
      }),
    ]);
  });

  it("never treats a window without a reset time, or with an unreadable one, as reset", () => {
    const { resetsAt: _resetsAt, ...open } = session(25);
    const unreadable = { ...weekly(10), resetsAt: "soon" };

    expect(rows([account({ key: "a" }, [open])])).toMatchObject([
      { remainingPercent: 75, resetSinceChecked: false },
    ]);
    expect(rows([account({ key: "a" }, [unreadable])])).toMatchObject([
      { remainingPercent: 90, resetSinceChecked: false },
    ]);
  });

  it("keeps a window whose reset is this very moment", () => {
    const now0 = { ...session(20), resetsAt: "2026-09-03T12:00:00.000Z" };

    expect(rows([account({ key: "a" }, [now0])])).toMatchObject([
      { remainingPercent: 80, resetsIn: "resets now", resetSinceChecked: false },
    ]);
  });

  it("judges each row's pace against its account's schedule", () => {
    // Monday noon, 3.5 days into a week that began on Thursday: 62% of the calendar week
    // has passed, but only 47% of the Monday to Friday time in it.
    const monday = Date.parse("2026-09-07T12:00:00.000Z");
    const paced = (groups: Parameters<typeof collectLimitGlance>[1]) =>
      collectLimitGlance([account({ key: "a" }, [weekly(30)])], groups, monday, nameOf).sections[0]!
        .rows[0]!.pools[0]!.windows[0]!.pace;
    expect(paceLabel(paced(NO_LIMIT_GROUPS)!)).toBe("32% in reserve");
    expect(
      paceLabel(
        paced({
          enabled: false,
          assignments: {},
          schedules: { other: { days: [1, 2, 3, 4, 5], timeZone: "UTC" } },
        })!,
      ),
    ).toBe("17% in reserve");
  });

  it("judges pace from a recorded clearing and against the usual pattern when it knows them", () => {
    const monday = Date.parse("2026-09-07T12:00:00.000Z");
    const entry = account({ key: "a" }, [weekly(30)]);
    const withExtras = (extras: Parameters<typeof collectLimitGlance>[4]) =>
      collectLimitGlance([entry], NO_LIMIT_GROUPS, monday, nameOf, extras).sections[0]!.rows[0]!
        .pools[0]!.windows[0]!.pace;
    // A reset credit on Sunday noon: 30% in the day since is spending ahead of what remained.
    const credit = Date.parse("2026-09-06T12:00:00.000Z");
    const cleared = {
      "a|weekly": [
        {
          resetsAt: Date.parse("2026-09-10T04:00:00.000Z"),
          from: credit,
          baseline: [credit, 0] as const,
          readings: [[credit, 0] as const],
        },
      ],
    };
    expect(paceLabel(withExtras({ history: cleared })!)).toBe("3% in deficit");
    // A pattern that puts everything on Thursday: nothing is expected before then.
    const thursdaysOnly = Array.from({ length: 31 }, (_, offset) => {
      const day = new Date(Date.UTC(2026, 7, 4 + offset));
      return { day: day.toISOString().slice(0, 10), tokens: day.getUTCDay() === 4 ? 100 : 0 };
    });
    const pace = withExtras({ dailyTokens: () => thursdaysOnly })!;
    expect(pace.reference).toBe("pattern");
    expect(paceLabel(pace)).not.toBe(paceLabel(withExtras({})!));
  });

  it("has no pace for a row whose window has no clock", () => {
    const { resetsAt: _resetsAt, ...open } = session(25);
    expect(rows([account({ key: "a" }, [open])])[0]!.pace).toBeNull();
  });

  it("says nothing of a reset the window does not report", () => {
    const { resetsAt: _resetsAt, ...open } = session(25);

    expect(rows([account({ key: "a" }, [open])])).toMatchObject([
      { windowLabel: "Session", remainingPercent: 75, resetsIn: null },
    ]);
  });

  it("lists every account once, by provider, when groups are off", () => {
    const { sections } = glance([
      account({ key: "codex-work", email: "me@acme.dev" }),
      account({ key: "claude", driver: claude, email: "me@home.dev" }),
      account({ key: "codex-home", email: "me@home.dev" }),
    ]);

    expect(sections.map((section) => section.group)).toEqual([null]);
    expect(sections[0]?.rows.map((row) => [row.account.key, row.name])).toEqual([
      ["codex-work", "Codex 1"],
      ["codex-home", "Codex 2"],
      ["claude", "Claude"],
    ]);
  });

  it("puts accounts under their groups, named groups first, when groups are on", () => {
    const { sections } = glance(
      [
        account({ key: "codex-work", email: "me@acme.dev" }),
        account({ key: "claude-home", driver: claude, email: "me@home.dev" }),
        account({ key: "codex-home", email: "me@home.dev" }),
        account({ key: "claude-work", driver: claude, email: "ops@acme.dev" }),
        account({ key: "api-key" }),
      ],
      {
        enabled: true,
        assignments: { "codex:me@acme.dev": "Work", "claudeAgent:ops@acme.dev": "Work" },
      },
    );

    expect(
      sections.map((section) => [
        section.group?.kind,
        section.group?.name,
        section.rows.map((row) => [row.account.key, row.name]),
      ]),
    ).toEqual([
      [
        "named",
        "Work",
        [
          ["codex-work", "Codex"],
          ["claude-work", "Claude"],
        ],
      ],
      [
        "email",
        "me@home.dev",
        [
          ["claude-home", "Claude"],
          ["codex-home", "Codex"],
        ],
      ],
      ["other", "Other accounts", [["api-key", "Codex"]]],
    ]);
  });

  it("keeps an instance's own name and numbers only the names a section repeats", () => {
    const accounts = [
      account({ key: "b", email: "b@example.com" }),
      account({ key: "named", displayName: "Team", email: "team@example.com" }),
      account({ key: "a", email: "a@example.com" }),
    ];
    const grouped = glance(accounts, {
      enabled: true,
      assignments: { "codex:a@example.com": "Mine", "codex:team@example.com": "Mine" },
    });

    expect(rows(accounts).map((row) => [row.account.key, row.name])).toEqual([
      ["a", "Codex 1"],
      ["b", "Codex 2"],
      ["named", "Team"],
    ]);
    expect(
      grouped.sections.map((section) => section.rows.map((row) => [row.account.key, row.name])),
    ).toEqual([
      [
        ["a", "Codex"],
        ["named", "Team"],
      ],
      [["b", "Codex"]],
    ]);
  });

  it("reports the oldest read, whichever account it belongs to", () => {
    const stale = "2026-09-03T11:20:00.000Z";

    expect(
      glance([
        account({ key: "a", email: "a@example.com" }),
        account({ key: "b", driver: claude }, [session(40)], stale),
        account({ key: "c", email: "c@example.com" }, [session(40)], "2026-09-03T11:59:00.000Z"),
      ]).checkedAt,
    ).toBe(stale);
  });

  it("ignores a read it cannot date when finding the oldest", () => {
    expect(
      glance([
        account({ key: "a", email: "a@example.com" }, [session(40)], "not a date"),
        account({ key: "b", driver: claude }, [session(40)], "2026-09-03T11:30:00.000Z"),
        account({ key: "c", email: "c@example.com" }, [session(40)], ""),
      ]).checkedAt,
    ).toBe("2026-09-03T11:30:00.000Z");
    expect(glance([account({ key: "a" }, [session(40)], "not a date")]).checkedAt).toBeNull();
  });

  it("hides shorter periodic windows when an enclosing window in the same pool is exhausted", () => {
    const monthly = (usedPercent: number): Window => ({
      id: "go_monthly",
      kind: "monthly",
      label: "Monthly",
      usedPercent,
      windowDurationMins: 43_200,
      resetsAt: "2026-09-25T04:00:00.000Z",
    });

    const zai = account(
      { key: "zai", displayName: "OpenCode · Z.ai", driver: ProviderDriverKind.make("opencode") },
      [session(0), weekly(100)],
    );
    const zaiRow = rows([zai])[0]!;
    expect(zaiRow.pools).toMatchObject([
      { windows: [{ id: "seven_day", kind: "weekly", remainingPercent: 0 }] },
    ]);
    expect(zaiRow.exhausted).toBe(true);

    // OpenCode Go with weekly exhausted hides 5h, keeps weekly (0%) and monthly (80%).
    const goWeeklyOut = account(
      { key: "go-w", displayName: "OpenCode Go", driver: ProviderDriverKind.make("opencode") },
      [session(0), weekly(100), monthly(20)],
    );
    const goWeeklyRow = rows([goWeeklyOut])[0]!;
    expect(goWeeklyRow.pools[0]?.windows.map((w) => [w.id, w.remainingPercent])).toEqual([
      ["seven_day", 0],
      ["go_monthly", 80],
    ]);
    expect(goWeeklyRow.exhausted).toBe(true);

    // Monthly exhausted hides both 5h and weekly.
    const goMonthlyOut = account(
      { key: "go-m", displayName: "OpenCode Go", driver: ProviderDriverKind.make("opencode") },
      [session(0), weekly(10), monthly(100)],
    );
    expect(rows([goMonthlyOut])[0]?.pools[0]?.windows.map((w) => w.id)).toEqual(["go_monthly"]);
    expect(rows([goMonthlyOut])[0]?.exhausted).toBe(true);

    // Partial exhaustion: Claude Overall still active (37% left) while Fable is 0%.
    const claudePartial = account({ key: "claude-partial", driver: claude }, [
      weekly(63),
      { ...weekly(100), id: "seven_day_fable", label: "Weekly · Fable" },
    ]);
    const claudePartialRow = rows([claudePartial])[0]!;
    expect(claudePartialRow.exhausted).toBe(false);
    expect(claudePartialRow.pools).toMatchObject([
      { label: "Overall", windows: [{ id: "seven_day", remainingPercent: 37 }] },
      { label: "Fable", windows: [{ id: "seven_day_fable", remainingPercent: 0 }] },
    ]);

    // Claude Overall exhausted blocks the whole row even if Fable still has balance.
    const claudeAllOut = account({ key: "claude-out", driver: claude }, [
      session(0),
      weekly(100),
      { ...weekly(51), id: "seven_day_fable", label: "Weekly · Fable" },
    ]);
    const claudeAllOutRow = rows([claudeAllOut])[0]!;
    expect(claudeAllOutRow.exhausted).toBe(true);
    expect(claudeAllOutRow.pools[0]?.windows.map((w) => w.id)).toEqual(["seven_day"]);
  });

  it("has nothing to show without accounts", () => {
    const empty = { sections: [], checkedAt: null };

    expect(glance([])).toEqual(empty);
    expect(glance([], { enabled: true, assignments: { "codex:a@example.com": "Mine" } })).toEqual(
      empty,
    );
  });
});

describe("formatCheckedAgo", () => {
  it("counts from the read to the moment given", () => {
    expect(formatCheckedAgo(checkedAt, now)).toBe("checked 3m ago");
    expect(formatCheckedAgo("2026-09-03T10:55:00.000Z", now)).toBe("checked 1h 5m ago");
  });

  it("says nothing of a read that is not a date", () => {
    expect(formatCheckedAgo("not a date", now)).toBeNull();
    expect(formatCheckedAgo("", now)).toBeNull();
  });

  it("calls a read from the last minute, or from a clock ahead of this one, just now", () => {
    expect(formatCheckedAgo("2026-09-03T11:59:01.000Z", now)).toBe("checked just now");
    expect(formatCheckedAgo("2026-09-03T12:00:30.000Z", now)).toBe("checked just now");
  });
});
