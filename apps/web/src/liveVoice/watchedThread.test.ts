import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { expect, it } from "vite-plus/test";

import { watchThreadShell } from "./watchedThread";

type RunStatus = NonNullable<EnvironmentThreadShell["latestRun"]>["status"];

const shell = (
  runtime: "idle" | "ready" | "running" | "failed",
  run: readonly [status: RunStatus, completedAt: string | null],
  hasPendingApprovals = false,
) =>
  ({
    hasPendingApprovals,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
    runtime: { status: runtime },
    latestRun: { status: run[0], completedAt: run[1] },
  }) as unknown as EnvironmentThreadShell;

const earlier = "2026-12-22T10:00:00.000Z";
const later = "2026-12-22T10:05:00.000Z";

it("reports the run that ends after the watch began, not the one before it", () => {
  const read = watchThreadShell(shell("ready", ["completed", earlier]));
  // The shell updates before the new run shows up in it.
  expect(read(shell("ready", ["completed", earlier]))).toBeNull();
  expect(read(shell("running", ["running", null]))).toBeNull();
  expect(read(shell("ready", ["completed", later]))).toBe("finished");
});

it("asks for the user once per request", () => {
  const read = watchThreadShell(shell("running", ["running", null]));
  expect(read(shell("running", ["running", null], true))).toBe("needsUser");
  expect(read(shell("running", ["running", null], true))).toBeNull();
  expect(read(shell("running", ["running", null]))).toBeNull();
  expect(read(shell("running", ["running", null], true))).toBe("needsUser");
});

it("tells a failure from a stop", () => {
  const start = shell("running", ["running", null]);
  expect(watchThreadShell(start)(shell("failed", ["failed", later]))).toBe("failed");
  expect(watchThreadShell(start)(shell("ready", ["interrupted", later]))).toBe("stopped");
});
