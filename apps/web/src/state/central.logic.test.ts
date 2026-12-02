import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { knownCentral } from "./central.logic";

const MINI = EnvironmentId.make("mini");
const LAPTOP = EnvironmentId.make("laptop");
const empty = { central: null, lastPulledAt: null, lastError: null, documents: {} };
const linkName = { environmentId: MINI, label: "mini.local" };

describe("the known central server", () => {
  it("is none while no connected machine names one", () => {
    expect(knownCentral({ source: "none" }, new Map())).toBeNull();
  });

  it("is named as this app names it", () => {
    expect(
      knownCentral(
        { source: "central", environmentId: MINI, state: { ...empty, role: "central" } },
        new Map([[MINI, "LinkMini"]]),
      ),
    ).toEqual({ environmentId: MINI, label: "LinkMini" });
  });

  it("falls back to the follower's link name for a machine this app has not saved", () => {
    const copy = {
      source: "copy",
      environmentId: LAPTOP,
      central: linkName,
      state: { ...empty, role: "follower", central: linkName },
      asOf: null,
    } as const;
    expect(knownCentral(copy, new Map([[MINI, "LinkMini"]]))).toEqual({
      environmentId: MINI,
      label: "LinkMini",
    });
    expect(knownCentral(copy, new Map())).toEqual(linkName);
  });
});
