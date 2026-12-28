import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { normalizeProjectPathForComparison as key } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

interface Lease {
  readonly threadId: ThreadId;
  readonly until: number;
}

export const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  const fs = yield* FileSystem.FileSystem;
  const lock = yield* Semaphore.make(1);
  const leases = new Map<string, Lease>();
  const order = new Map<string, number>();
  let sequence = 0;

  const select = Effect.fn("CheckoutPool.select")(function* (
    input: {
      readonly projectIds: readonly ProjectId[];
      readonly reserveFor?: ThreadId;
    },
    launchingRoot?: string,
  ) {
    const rows = yield* projects.listShells();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const occupants = yield* threads.listCheckoutOccupants();
    const busy = new Map<string, string[]>();
    for (const thread of occupants) {
      const project = byId.get(thread.projectId);
      const paths =
        thread.worktreePath != null
          ? [thread.worktreePath]
          : project
            ? [
                project.workspaceRoot,
                project.repositoryIdentity?.rootPath,
                ...(project.trackedFolders ?? []).map((folder) => folder.path),
              ]
            : [];
      for (const root of new Set(paths.filter((path) => path != null).map(key))) {
        const titles = busy.get(root) ?? [];
        titles.push(thread.title);
        busy.set(root, titles);
      }
    }
    const now = yield* Clock.currentTimeMillis;
    for (const [root, lease] of leases) {
      if (lease.until <= now) leases.delete(root);
    }
    const owner = input.reserveFor;
    const candidates = yield* Effect.forEach(
      [...new Set(input.projectIds)],
      (projectId) =>
        Effect.gen(function* () {
          const project = byId.get(projectId);
          const root = project && key(project.workspaceRoot);
          if (
            !project ||
            !root ||
            (project.repositoryIdentity?.rootPath != null &&
              key(project.repositoryIdentity.rootPath) !== root) ||
            project.archivedAt != null ||
            (launchingRoot !== undefined && key(launchingRoot) !== root) ||
            !(yield* fs.stat(project.workspaceRoot).pipe(
              Effect.map((stat) => stat.type === "Directory"),
              Effect.orElseSucceed(() => false),
            ))
          ) {
            return { projectId, root, state: "unavailable" as const, titles: [] };
          }
          const lease = leases.get(root);
          const titles = busy.get(root) ?? [];
          const state = titles.length
            ? ("busy" as const)
            : lease && (lease.threadId !== owner || lease.until === Infinity)
              ? ("reserved" as const)
              : ("ready" as const);
          return { projectId, root, state, titles };
        }),
      { concurrency: 8 },
    );
    const checkouts = candidates.map(({ projectId, state, titles }) => ({
      projectId,
      state,
      titles,
    }));
    if (!owner) return { selected: null, checkouts };

    // The last assignment among the current members is the cursor, even if it's busy now.
    const sorted = candidates
      .filter((row) => row.root !== undefined)
      .sort((a, b) => a.root!.localeCompare(b.root!));
    const last = sorted.reduce(
      (best, row, i) =>
        (order.get(row.root!) ?? 0) > (order.get(sorted[best]?.root ?? "") ?? 0) ? i : best,
      -1,
    );
    const ready = [...sorted.slice(last + 1), ...sorted.slice(0, last + 1)].filter(
      (row) => row.state === "ready",
    );
    const next = ready.find((row) => leases.get(row.root!)?.threadId === owner) ?? ready[0];
    if (!next?.root) return { selected: null, checkouts };
    if (leases.get(next.root)?.threadId !== owner) order.set(next.root, ++sequence);
    leases.set(next.root, { threadId: owner, until: launchingRoot ? Infinity : now + 5 * 60_000 });
    return { selected: next.projectId, checkouts };
  });
  const serialized = lock.withPermits(1);
  return {
    reserve: (input: Parameters<typeof select>[0]) => serialized(select(input)),
    // Hold the checkout, not the allocator lock, until the thread is visible to other clients.
    claim: (projectId: ProjectId, threadId: ThreadId, root: string) =>
      serialized(select({ projectIds: [projectId], reserveFor: threadId }, root)).pipe(
        Effect.map(({ selected }) =>
          selected
            ? serialized(
                Effect.sync(() => {
                  leases.delete(key(root));
                }),
              )
            : null,
        ),
      ),
  };
});
