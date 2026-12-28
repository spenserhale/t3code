import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadListStatus,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";

export type WatchedThreadNews = "finished" | "failed" | "stopped" | "needsUser";

/** Follows one thread's shell and says when it has something worth telling the user. */
export function watchThreadShell(initial: EnvironmentThreadShell | null) {
  const previousRunEnd = initial?.latestRun?.completedAt ?? null;
  const readRequest = (shell: EnvironmentThreadShell) => {
    const request = resolveThreadRequest(shell);
    return request === "request" ? null : request;
  };
  let request = initial && readRequest(initial);
  return (shell: EnvironmentThreadShell): WatchedThreadNews | null => {
    const previousRequest = request;
    request = readRequest(shell);
    if (request !== null) return request === previousRequest ? null : "needsUser";
    const status = resolveThreadListStatus(shell);
    if (status !== "ready" && status !== "failed" && status !== "limited") return null;
    const { latestRun } = shell;
    if (latestRun === null || latestRun.completedAt === null) return null;
    if (latestRun.completedAt === previousRunEnd) return null;
    if (latestRun.status === "interrupted" || latestRun.status === "cancelled") return "stopped";
    return status === "ready" ? "finished" : "failed";
  };
}
