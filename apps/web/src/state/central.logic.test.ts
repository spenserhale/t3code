import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { centralInheritors, centralNamespace, knownCentral } from "./central.logic";

const STUDIO = EnvironmentId.make("studio");
const LAPTOP = EnvironmentId.make("laptop");
const empty = { central: null, lastPulledAt: null, lastError: null, documents: {} };
const linkName = { environmentId: STUDIO, label: "studio.local" };

describe("the known central server", () => {
  it("is none while no connected machine names one", () => {
    expect(knownCentral({ source: "none" }, new Map())).toBeNull();
  });

  it("is named as this app names it", () => {
    expect(
      knownCentral(
        { source: "central", environmentId: STUDIO, state: { ...empty, role: "central" } },
        new Map([[STUDIO, "Studio"]]),
      ),
    ).toEqual({ environmentId: STUDIO, label: "Studio" });
  });

  it("falls back to the follower's link name for a machine this app has not saved", () => {
    const copy = {
      source: "copy",
      environmentId: LAPTOP,
      central: linkName,
      state: { ...empty, role: "follower", central: linkName },
      asOf: null,
    } as const;
    expect(knownCentral(copy, new Map([[STUDIO, "Studio"]]))).toEqual({
      environmentId: STUDIO,
      label: "Studio",
    });
    expect(knownCentral(copy, new Map())).toEqual(linkName);
  });
});

describe("the machines that inherit from a central server", () => {
  const DESK = EnvironmentId.make("desk");
  const SPARE = EnvironmentId.make("spare");
  const FRESH = EnvironmentId.make("fresh");
  const office = { environmentId: EnvironmentId.make("office"), label: "Office" };

  it("are central itself and the machines that follow it", () => {
    const environments = [
      { environmentId: STUDIO, state: { ...empty, role: "central" } },
      { environmentId: LAPTOP, state: { ...empty, role: "follower", central: linkName } },
      { environmentId: DESK, state: { ...empty, role: "follower", central: office } },
      { environmentId: SPARE, state: { ...empty, role: "none" } },
      { environmentId: FRESH, state: null },
    ] as const;
    expect(centralInheritors(environments, STUDIO)).toEqual(new Set([STUDIO, LAPTOP]));
    expect(centralInheritors(environments, SPARE)).toEqual(new Set());
  });
});

describe("a central namespace", () => {
  const documents = {
    usagePage: { revision: 1, updatedAt: "2026-12-02T10:00:00.000Z", value: { metric: "cost" } },
  };

  it("is unset without a central server", () => {
    expect(centralNamespace({ source: "none" }, "usagePage", true)).toEqual({
      writable: false,
      value: null,
    });
  });

  it("is writable from central itself", () => {
    const view = {
      source: "central",
      environmentId: STUDIO,
      state: { ...empty, role: "central", documents },
    } as const;
    expect(centralNamespace(view, "usagePage", true)).toEqual({
      writable: true,
      value: { metric: "cost" },
    });
  });

  it("is read-only from central itself when this client may not write", () => {
    const view = {
      source: "central",
      environmentId: STUDIO,
      state: { ...empty, role: "central", documents },
    } as const;
    expect(centralNamespace(view, "usagePage", false)).toEqual({
      writable: false,
      value: { metric: "cost" },
    });
  });

  it("is read-only from a copy, and empty where central holds nothing", () => {
    const view = {
      source: "copy",
      environmentId: LAPTOP,
      central: linkName,
      state: { ...empty, role: "follower", central: linkName, documents },
      asOf: null,
    } as const;
    expect(centralNamespace(view, "usagePage", true)).toEqual({
      writable: false,
      value: { metric: "cost" },
    });
    expect(centralNamespace(view, "plans", true)).toEqual({ writable: false, value: null });
  });
});
