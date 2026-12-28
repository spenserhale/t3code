import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CentralState } from "@t3tools/contracts/central";
import { describe, expect, it } from "vite-plus/test";

import {
  centralRow,
  configureInput,
  minuteMs,
  type CentralRowInput,
} from "./CentralServerSettings.logic";

const STUDIO = EnvironmentId.make("studio");
const DESKTOP = EnvironmentId.make("desktop");
const central = { environmentId: STUDIO, label: "Studio" };
const state = (overrides: Partial<CentralState> = {}): CentralState => ({
  role: "none",
  central: null,
  lastPulledAt: null,
  lastError: null,
  documents: {},
  ...overrides,
});
const input = (overrides: Partial<CentralRowInput> = {}): CentralRowInput => ({
  environmentId: DESKTOP,
  connected: true,
  supported: true,
  state: state(),
  linksOn: true,
  linkedTo: new Set([STUDIO]),
  canWrite: true,
  canLink: true,
  ...overrides,
});

describe("central server rows", () => {
  it.each([
    ["offline", input({ connected: false }), "offline"],
    ["without support", input({ supported: false }), "unsupported"],
    ["before it answers", input({ state: null }), "checking"],
  ] as const)("offers nothing while %s", (_name, row, kind) => {
    expect(centralRow(row, central)).toEqual({ status: { kind }, actions: [], linksOff: false });
  });

  it("lets the first machine become central", () => {
    expect(centralRow(input(), null)).toEqual({
      status: { kind: "none" },
      actions: [{ kind: "become-central" }],
      linksOff: false,
    });
  });

  it("offers to follow a known central the machine links to, else to link to it", () => {
    expect(centralRow(input(), central).actions).toEqual([{ kind: "follow", central }]);
    expect(centralRow(input({ linkedTo: new Set() }), central).actions).toEqual([
      { kind: "link", central },
    ]);
  });

  it("offers no central to follow while linked environments are off", () => {
    expect(centralRow(input({ linksOn: false }), central)).toEqual({
      status: { kind: "none" },
      actions: [],
      linksOff: true,
    });
  });

  it("offers Make central when the central it would join is this machine", () => {
    expect(centralRow(input({ environmentId: STUDIO }), central).actions).toEqual([
      { kind: "become-central" },
    ]);
  });

  it("lets central stop, and warns while its linked environments are off", () => {
    expect(
      centralRow(input({ state: state({ role: "central" }), linksOn: false }), central),
    ).toEqual({ status: { kind: "central" }, actions: [{ kind: "stop-central" }], linksOff: true });
  });

  it("shows a follower's last sync and offers Sync now and Stop following", () => {
    const follower = state({ role: "follower", central, lastPulledAt: "2026-12-02T09:55:00.000Z" });
    expect(centralRow(input({ state: follower }), central)).toEqual({
      status: {
        kind: "follower",
        central,
        lastPulledAt: "2026-12-02T09:55:00.000Z",
        lastError: null,
      },
      actions: [{ kind: "sync-now" }, { kind: "stop-following" }],
      linksOff: false,
    });
  });

  it("offers Link again to a follower whose last sync failed", () => {
    const follower = state({
      role: "follower",
      central,
      lastError: "This machine is no longer linked to Studio.",
    });
    expect(centralRow(input({ state: follower }), central).actions).toEqual([
      { kind: "sync-now" },
      { kind: "link", central },
      { kind: "stop-following" },
    ]);
  });

  it("leaves Link again out for a follower that may not link", () => {
    const follower = state({ role: "follower", central, lastError: "No link." });
    expect(centralRow(input({ state: follower, canLink: false }), central).actions).toEqual([
      { kind: "sync-now" },
      { kind: "stop-following" },
    ]);
  });

  it("offers a follower of an earlier central the current one", () => {
    const earlier = { environmentId: EnvironmentId.make("server"), label: "Server" };
    const follower = state({
      role: "follower",
      central: earlier,
      lastError: "Server is not central.",
    });
    expect(centralRow(input({ state: follower }), central).actions).toEqual([
      { kind: "sync-now" },
      { kind: "follow", central },
      { kind: "stop-following" },
    ]);
  });

  it("keeps the status but offers nothing without settings access", () => {
    expect(centralRow(input({ canWrite: false }), null)).toEqual({
      status: { kind: "none" },
      actions: [],
      linksOff: false,
    });
  });

  it("does not offer a follower a link to itself", () => {
    const server = { environmentId: EnvironmentId.make("server"), label: "Server" };
    const follower = state({ role: "follower", central: server });
    expect(
      centralRow(input({ environmentId: DESKTOP, state: follower }), {
        environmentId: DESKTOP,
        label: "Desktop",
      }).actions,
    ).toEqual([{ kind: "sync-now" }, { kind: "stop-following" }]);
  });

  it("names the central as this app does, not as the link does", () => {
    const follower = state({
      role: "follower",
      central: { environmentId: STUDIO, label: "studio.local" },
    });
    expect(centralRow(input({ state: follower }), central).status).toMatchObject({
      kind: "follower",
      central,
    });
  });

  it("offers a failed follower no new link while linked environments are off", () => {
    const follower = state({ role: "follower", central, lastError: "Not linked." });
    expect(centralRow(input({ state: follower, linksOn: false }), central)).toMatchObject({
      actions: [{ kind: "sync-now" }, { kind: "stop-following" }],
      linksOff: true,
    });
  });

  it("keeps a follower's status but offers nothing without settings access", () => {
    const follower = state({
      role: "follower",
      central,
      lastPulledAt: "2026-12-02T09:55:00.000Z",
      lastError: "Offline.",
    });
    expect(centralRow(input({ state: follower, canWrite: false }), central)).toEqual({
      status: {
        kind: "follower",
        central,
        lastPulledAt: "2026-12-02T09:55:00.000Z",
        lastError: "Offline.",
      },
      actions: [],
      linksOff: false,
    });
  });

  it("offers a follower to link to a central it has no link to", () => {
    const earlier = { environmentId: EnvironmentId.make("server"), label: "Server" };
    const follower = state({ role: "follower", central: earlier });
    expect(centralRow(input({ state: follower, linkedTo: new Set() }), central).actions).toEqual([
      { kind: "sync-now" },
      { kind: "link", central },
      { kind: "stop-following" },
    ]);
  });
});

describe("configureInput", () => {
  it("maps each action to what the server is asked to do", () => {
    expect(configureInput({ kind: "become-central" })).toEqual({ action: "become-central" });
    expect(configureInput({ kind: "follow", central })).toEqual({
      action: "follow",
      environmentId: STUDIO,
    });
    expect(configureInput({ kind: "stop-central" })).toEqual({ action: "stop" });
    expect(configureInput({ kind: "stop-following" })).toEqual({ action: "stop" });
  });
});

describe("minuteMs", () => {
  it("reads the zoneless minute tick as UTC", () => {
    expect(minuteMs("2026-12-02T10:05")).toBe(Date.UTC(2026, 11, 2, 10, 5));
  });
});
