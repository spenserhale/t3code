import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  createInboxChangeTracker,
  sortInboxThreadsByOrder,
} from "@t3tools/client-runtime/state/inbox-thread-order";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import type { SidebarInboxThreadOrder } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { applySidebarThreadDrop } from "./Sidebar.logic";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

// Threads that need the user lead, then broken runs, then running work, then
// idle threads.
const STATUS_RANK: Record<ThreadListStatus, number> = {
  approval: 0,
  input: 0,
  action: 0,
  request: 0,
  failed: 1,
  limited: 1,
  offline: 1,
  connecting: 2,
  reconnecting: 2,
  preparing: 2,
  working: 2,
  waiting: 2,
  ready: 3,
};

const INBOX_CHANGES_STORAGE_KEY = "t3code:sidebar:inbox-status-changes:v1";
const InboxChangesSchema = Schema.Record(Schema.String, Schema.Finite);

export const inboxChanges = createInboxChangeTracker({
  store: {
    load: () => {
      try {
        return getLocalStorageItem(INBOX_CHANGES_STORAGE_KEY, InboxChangesSchema) ?? {};
      } catch (error) {
        console.error("Could not read the inbox status changes.", error);
        return {};
      }
    },
    save: (changes) => {
      try {
        setLocalStorageItem(INBOX_CHANGES_STORAGE_KEY, changes, InboxChangesSchema);
      } catch (error) {
        console.error("Could not save the inbox status changes.", error);
      }
    },
  },
});

export function isSidebarInboxTimeOrdered(order: SidebarInboxThreadOrder): boolean {
  return order !== "default";
}

/** These orders read status changes, so the tracker must be observing. */
export function isSidebarInboxStatusOrdered(order: SidebarInboxThreadOrder): boolean {
  return order === "last_status_change" || order === "status";
}

/** Thread groups list above ungrouped threads, as in the default order, each at its first member's place. */
export function sortSidebarInboxThreads(
  threads: readonly EnvironmentThreadShell[],
  order: Exclude<SidebarInboxThreadOrder, "default">,
  now: string,
): readonly EnvironmentThreadShell[] {
  return adjacentGroupMembers(
    sortInboxThreadsByOrder(threads, order, {
      now,
      statusRank: (thread) => STATUS_RANK[resolveThreadListStatus(thread)],
      changedAt: inboxChanges.changedAt,
    }),
    true,
  );
}

/** The inbox's row keys after a drop, with each group's heading before its first member. */
export function previewSidebarInboxRows(input: {
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly dragged: EnvironmentThreadShell;
  /** The group the drop leaves the thread in. */
  readonly group: EnvironmentThreadShell["group"];
  readonly order: Exclude<SidebarInboxThreadOrder, "default">;
  readonly now: string;
  readonly headingKey: (groupId: string) => string | undefined;
}): string[] {
  const { dragged, now } = input;
  const rest = input.activeThreads.filter(
    (thread) => thread.id !== dragged.id || thread.environmentId !== dragged.environmentId,
  );
  const dropped = { ...projectSidebarInboxDrop(dragged, now), group: input.group };
  const rows = sortSidebarInboxThreads([...rest, dropped], input.order, now);
  return rows.flatMap((thread, index) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const groupId = thread.group?.id;
    if (groupId === undefined || rows[index - 1]?.group?.id === groupId) return [key];
    const heading = input.headingKey(groupId);
    return heading === undefined ? [key] : [heading, key];
  });
}

/**
 * A drop out of Snoozed reads as a snooze that ended at the drop, which the sort counts as a wake.
 * It keeps snoozedAt, so a failure from before the snooze does not read as a raised hand.
 */
export function projectSidebarInboxDrop<
  T extends Parameters<typeof applySidebarThreadDrop>[0] & ThreadSnoozeShell,
>(thread: T, now: string): T {
  const dropped = applySidebarThreadDrop(thread, "active", now);
  return effectiveSnoozed(thread, { now })
    ? { ...dropped, snoozedAt: thread.snoozedAt, snoozedUntil: now }
    : dropped;
}
