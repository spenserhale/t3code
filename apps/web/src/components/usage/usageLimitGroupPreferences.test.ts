import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  assignLimitGroup,
  carryOverLimitGroups,
  mergeLimitAccountIds,
  setLimitGroupsEnabled,
  setLimitSchedule,
  unmergeLimitAccountId,
} from "@t3tools/shared/usageLimitGroups";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { WEEKDAYS, WORK_HOURS } from "@t3tools/shared/usageLimitSchedule";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readUsageLimitGroups, updateUsageLimitGroups } from "./usageLimitGroupPreferences";

const key = "t3code:usage-limit-groups:v1";
const ungrouped = { enabled: false, assignments: {} };
const grouped = { enabled: true, assignments: { "codex:me@example.com": "Work" } };
let values: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem">;
let dispatchEvent: ReturnType<typeof vi.fn>;

beforeEach(() => {
  values = new Map();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  dispatchEvent = vi.fn();
  vi.stubGlobal("window", { localStorage: storage, dispatchEvent });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Limits group preferences", () => {
  it("leaves Limits ungrouped until groups have been saved", () => {
    expect(readUsageLimitGroups()).toEqual(ungrouped);
  });

  it("round-trips assignments, including while the grouped view is off", () => {
    updateUsageLimitGroups(() => grouped);
    expect(readUsageLimitGroups()).toEqual(grouped);
    updateUsageLimitGroups((groups) => setLimitGroupsEnabled(groups, false));
    expect(readUsageLimitGroups()).toEqual({ ...grouped, enabled: false });
  });

  it("applies a change to the groups stored now, not to an older snapshot", () => {
    // Another window saves an assignment after this one read its snapshot.
    const staleSnapshot = readUsageLimitGroups();
    updateUsageLimitGroups((groups) => assignLimitGroup(groups, "codex:a@example.com", "Work"));

    updateUsageLimitGroups((groups) => assignLimitGroup(groups, "claude:b@example.com", "Home"));
    updateUsageLimitGroups((groups) => setLimitGroupsEnabled(groups, false));

    expect(staleSnapshot).toEqual(ungrouped);
    expect(readUsageLimitGroups()).toEqual({
      enabled: false,
      assignments: { "codex:a@example.com": "Work", "claude:b@example.com": "Home" },
    });
  });

  it("carries a group over once, so another window never undoes a choice made since", () => {
    // OpenCode's server began to name the workspace, so the account left its machine's key.
    const workspace: LimitAccount = {
      key: "laptop:opencode",
      driver: ProviderDriverKind.make("opencode"),
      displayName: null,
      email: undefined,
      plan: undefined,
      accentColor: undefined,
      environments: [],
      sourceLabel: null,
      redeem: null,
      limits: { checkedAt: "2026-09-03T11:00:00.000Z", windows: [], credentialFingerprint: "w" },
    };
    const id = "opencode:credential:w";
    updateUsageLimitGroups(() => ({
      enabled: true,
      assignments: { "laptop:opencode": "Personal" },
    }));
    const otherWindow = readUsageLimitGroups();
    updateUsageLimitGroups((groups) => carryOverLimitGroups(groups, [workspace]));
    expect(readUsageLimitGroups()).toEqual({
      enabled: true,
      assignments: { "laptop:opencode": "Personal", [id]: "Personal" },
      migrated: [id],
    });

    // The other window, still on its older read, takes the group away; this one looks again.
    expect(carryOverLimitGroups(otherWindow, [workspace]).assignments[id]).toBe("Personal");
    updateUsageLimitGroups((groups) =>
      assignLimitGroup(carryOverLimitGroups(groups, [workspace]), id, ""),
    );
    updateUsageLimitGroups((groups) => carryOverLimitGroups(groups, [workspace]));
    expect(readUsageLimitGroups()).toEqual({
      enabled: true,
      assignments: { "laptop:opencode": "Personal" },
      migrated: [id],
    });
  });

  it("tells subscribed windows about a save", () => {
    updateUsageLimitGroups(() => grouped);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent.mock.calls[0]?.[0].detail).toEqual({ key });
  });

  it.each(["not-json", '{"enabled":"yes","assignments":{}}', '{"enabled":true,"assignments":[1]}'])(
    "replaces invalid groups on the next change: %s",
    (value) => {
      values.set(key, value);
      expect(readUsageLimitGroups()).toEqual(ungrouped);
      updateUsageLimitGroups((groups) => assignLimitGroup(groups, "codex:me@example.com", "Work"));
      expect(readUsageLimitGroups()).toEqual(grouped);
    },
  );

  it("keeps schedules, and the workspaces already migrated, beside the assignments", () => {
    updateUsageLimitGroups(() => ({ ...grouped, migrated: ["codex:me@example.com:ws-1"] }));
    updateUsageLimitGroups((groups) => setLimitSchedule(groups, "named:Work", WORK_HOURS));
    updateUsageLimitGroups((groups) => assignLimitGroup(groups, "claude:me@example.com", "Home"));
    expect(readUsageLimitGroups()).toEqual({
      enabled: true,
      assignments: { "codex:me@example.com": "Work", "claude:me@example.com": "Home" },
      schedules: { "named:Work": WORK_HOURS },
      migrated: ["codex:me@example.com:ws-1"],
    });
  });

  it("drops a stored schedule it cannot use without losing the assignments beside it", () => {
    values.set(
      key,
      JSON.stringify({
        enabled: true,
        assignments: { "codex:me@example.com": "Work" },
        schedules: {
          "named:Work": { days: [5, 1, 1], timeZone: "Not/AZone" },
          "named:Home": { days: [] },
          other: "weekdays",
        },
      }),
    );
    expect(readUsageLimitGroups()).toEqual({
      enabled: true,
      assignments: { "codex:me@example.com": "Work" },
      schedules: { "named:Work": { days: [1, 5] } },
    });
    updateUsageLimitGroups((groups) => setLimitSchedule(groups, "other", WEEKDAYS));
    expect(JSON.parse(values.get(key)!).schedules).toEqual({
      "named:Work": { days: [1, 5] },
      other: WEEKDAYS,
    });
  });

  it("round-trips and normalizes stored account merges without losing assignments or schedules", () => {
    values.set(
      key,
      JSON.stringify({
        enabled: true,
        assignments: { "opencode:credential:a": "Personal" },
        merges: {
          "opencode:credential:c": "opencode:credential:b",
          "opencode:credential:b": "opencode:credential:a",
          "opencode:credential:a": "opencode:credential:a",
        },
      }),
    );
    expect(readUsageLimitGroups()).toEqual({
      enabled: true,
      assignments: { "opencode:credential:a": "Personal" },
      merges: {
        "opencode:credential:b": "opencode:credential:a",
        "opencode:credential:c": "opencode:credential:a",
      },
    });
    updateUsageLimitGroups((groups) =>
      mergeLimitAccountIds(groups, "opencode:credential:d", "opencode:credential:a"),
    );
    updateUsageLimitGroups((groups) => unmergeLimitAccountId(groups, "opencode:credential:c"));
    expect(readUsageLimitGroups().merges).toEqual({
      "opencode:credential:b": "opencode:credential:a",
      "opencode:credential:d": "opencode:credential:a",
    });
  });

  it("contains failures when the browser blocks storage access", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("SecurityError");
      },
    });
    expect(readUsageLimitGroups()).toEqual(ungrouped);
    expect(() => updateUsageLimitGroups(() => grouped)).not.toThrow();
  });
});
