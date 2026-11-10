import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";

import { browserLoginsWrite, clearBrowserProfileData } from "./IntegrationsSettings";

const environmentId = "environment-a" as EnvironmentId;
const secondEnvironmentId = "environment-b" as EnvironmentId;

describe("clearBrowserProfileData with server browsers", () => {
  it("clears server-hosted profiles without a desktop bridge", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    await clearBrowserProfileData(null, [environmentId, secondEnvironmentId], "profile-a", {
      environmentIds: [secondEnvironmentId],
      clear,
    });
    expect(clear).toHaveBeenCalledExactlyOnceWith(secondEnvironmentId, "profile-a");
  });

  it("clears both copies and fails when the server copy fails", async () => {
    const bridge = {
      clearCookies: vi.fn().mockResolvedValue(undefined),
      clearCache: vi.fn().mockResolvedValue(undefined),
    };
    const failure = new Error("server failed");
    await expect(
      clearBrowserProfileData(bridge, [environmentId], "profile-a", {
        environmentIds: [environmentId],
        clear: vi.fn().mockRejectedValue(failure),
      }),
    ).rejects.toBe(failure);
    expect(bridge.clearCookies).toHaveBeenCalledWith(environmentId, "profile-a");
  });
});

describe("browserLoginsWrite", () => {
  const work = "work" as SecretProviderId;
  // The approvals are no longer read, but older builds still decode them.
  const current = {
    secretProviderIds: [work],
    approval: "thread",
    identityReadApproval: "never",
    escalation: "refuse",
  } as const;

  it("keeps every other browser login setting, since the server replaces them whole", () => {
    expect(browserLoginsWrite(current, { escalation: "device" })).toEqual({
      ...current,
      escalation: "device",
    });
    // No provider turns logins off; the rest stays for when one is chosen again.
    expect(browserLoginsWrite(current, { secretProviderIds: [] })).toEqual({
      approval: "thread",
      identityReadApproval: "never",
      escalation: "refuse",
    });
    // The single provider saved before several could be chosen carries over.
    expect(browserLoginsWrite({ secretProviderId: work, approval: "thread" }, {})).toEqual({
      secretProviderIds: [work],
      approval: "thread",
    });
  });

  it("keeps where new logins are saved through other changes, until it is turned off", () => {
    const saving = { ...current, newLogins: { secretProviderId: work, vault: "Sign-ups" } };
    expect(browserLoginsWrite(current, { newLogins: saving.newLogins })).toEqual(saving);
    expect(browserLoginsWrite(saving, { escalation: "device" })).toEqual({
      ...saving,
      escalation: "device",
    });
    expect(browserLoginsWrite(saving, { newLogins: null })).toEqual(current);
  });
});
