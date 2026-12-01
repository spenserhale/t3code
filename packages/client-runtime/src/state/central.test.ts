import { assert, it } from "@effect/vitest";
import { EMPTY_CENTRAL_STATE, EnvironmentId, type CentralState } from "@t3tools/contracts";

import { selectCentral, syncTargets } from "./central.ts";

const id = (name: string) => EnvironmentId.make(name);
const held = (patch: Partial<CentralState>): CentralState => ({ ...EMPTY_CENTRAL_STATE, ...patch });
const mini = { environmentId: id("mini"), label: "Mini" };

it("reads central itself when it is connected, and can write there", () => {
  const view = selectCentral([
    {
      environmentId: id("pro"),
      state: held({ role: "follower", central: mini, lastPulledAt: "2026-12-01T10:00:00Z" }),
    },
    { environmentId: id("mini"), state: held({ role: "central" }) },
  ]);
  assert.deepInclude(view, { source: "central", environmentId: id("mini"), writable: true });
});

it("reads the freshest copy when central is away, and cannot write", () => {
  const view = selectCentral([
    {
      environmentId: id("pro"),
      state: held({ role: "follower", central: mini, lastPulledAt: "2026-12-01T10:00:00Z" }),
    },
    {
      environmentId: id("rw"),
      state: held({ role: "follower", central: mini, lastPulledAt: "2026-12-01T12:00:00Z" }),
    },
  ]);
  assert.deepInclude(view, {
    source: "copy",
    environmentId: id("rw"),
    writable: false,
    asOf: "2026-12-01T12:00:00Z",
  });
  assert.deepStrictEqual(view.source === "copy" && view.central, mini);
});

it("has no central when no machine is set up", () => {
  assert.strictEqual(
    selectCentral([{ environmentId: id("pro"), state: EMPTY_CENTRAL_STATE }]).source,
    "none",
  );
});

it("syncs every connected machine except central after a write", () => {
  assert.deepStrictEqual(
    syncTargets(
      [
        { environmentId: id("mini"), state: held({ role: "central" }) },
        { environmentId: id("pro"), state: held({ role: "follower", central: mini }) },
        { environmentId: id("rw"), state: EMPTY_CENTRAL_STATE },
      ],
      id("mini"),
    ),
    [id("pro")],
  );
});
