import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BROWSER_PROFILE_MAX_COUNT } from "@t3tools/contracts/browserProfile";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  migratePersistedRightPanelState,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import {
  appendDuetProfile,
  duetAccountsFromProfiles,
  duetProfileIdOfRuntimeTab,
  duetRuntimeTabId,
  nextDuetAccountLabel,
  resolveActiveDuetAccount,
} from "./duetAccounts";

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));

describe("Duet accounts", () => {
  it("adds accounts as their own persistent browser profiles", () => {
    const first = appendDuetProfile(
      [{ id: "profile-1", name: "Work browser", kind: "persistent" }],
      "Work",
      "a",
    );
    const second = appendDuetProfile(first!.profiles, "Work", "b");
    expect(second!.profiles).toEqual([
      { id: "profile-1", name: "Work browser", kind: "persistent" },
      { id: "duet-a", name: "Duet: Work", kind: "persistent" },
      { id: "duet-b", name: "Duet: Work 2", kind: "persistent" },
    ]);
    expect(duetAccountsFromProfiles(second!.profiles)).toEqual([
      { profileId: "duet-a", label: "Work" },
      { profileId: "duet-b", label: "Work 2" },
    ]);
  });

  it("refuses a profile past the browser profile limit", () => {
    const full = Array.from({ length: BROWSER_PROFILE_MAX_COUNT }, (_, index) => ({
      id: `profile-${index}`,
      name: `P${index}`,
      kind: "persistent" as const,
    }));
    expect(appendDuetProfile(full, "Work", "a")).toBeNull();
  });

  it("falls back to the first account when the remembered one is gone", () => {
    const accounts = [
      { profileId: "duet-a", label: "Work" },
      { profileId: "duet-b", label: "Home" },
    ];
    expect(resolveActiveDuetAccount(accounts, "duet-b")?.profileId).toBe("duet-b");
    expect(resolveActiveDuetAccount(accounts, "duet-gone")?.profileId).toBe("duet-a");
    expect(resolveActiveDuetAccount([], "duet-a")).toBeNull();
    expect(nextDuetAccountLabel(accounts)).toBe("Account 3");
  });

  it("keeps its desktop tab ids apart from thread tab ids", () => {
    expect(duetProfileIdOfRuntimeTab(duetRuntimeTabId("duet-a"))).toBe("duet-a");
    expect(duetProfileIdOfRuntimeTab(JSON.stringify(["env", "thread", null, "tab"]))).toBeNull();
  });
});

describe("Duet panel surface", () => {
  beforeEach(() => {
    useRightPanelStore.setState({ byThreadKey: {} });
  });

  it("opens once per thread and survives a reload", () => {
    useRightPanelStore.getState().open(ref, "duet");
    useRightPanelStore.getState().open(ref, "duet");
    const saved = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
    expect(saved.surfaces).toEqual([{ id: "duet", kind: "duet" }]);
    expect(saved.activeSurfaceId).toBe("duet");

    const migrated = migratePersistedRightPanelState({
      byThreadKey: useRightPanelStore.getState().byThreadKey,
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, ref).surfaces).toEqual([
      { id: "duet", kind: "duet" },
    ]);
  });
});
