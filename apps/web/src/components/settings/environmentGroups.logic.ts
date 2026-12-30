import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";

import {
  type CompareEnvironment,
  type CompareItem,
  compareItemKey,
  compareItems,
  compareItemValue,
  copyBlockedReason,
  planSettingsCopy,
  sameItem,
} from "./settingsCompare.logic";

/** Environments that share their model lists, led by the one that keeps the group. */
export interface EnvironmentGroup {
  readonly name: string;
  readonly mainId: EnvironmentId;
  /** The leading environment first, then the members. */
  readonly environmentIds: readonly EnvironmentId[];
}

/**
 * Two clients can put an environment in two groups at once. One that leads a group stays with it,
 * and any other follows the first group that names it, in an order every client agrees on.
 */
export function resolveEnvironmentGroups(
  environments: Iterable<{
    readonly environmentId: EnvironmentId;
    readonly settings: Pick<ServerSettings, "environmentGroup">;
  }>,
): EnvironmentGroup[] {
  const leading = [...environments]
    .flatMap(({ environmentId, settings }) =>
      settings.environmentGroup
        ? [{ mainId: environmentId, group: settings.environmentGroup }]
        : [],
    )
    .toSorted((a, b) => (a.mainId < b.mainId ? -1 : 1));
  const taken = new Set(leading.map(({ mainId }) => mainId));
  return leading.map(({ mainId, group }) => {
    const members = [...new Set(group.members)].filter((member) => !taken.has(member));
    for (const member of members) taken.add(member);
    return { name: group.name, mainId, environmentIds: [mainId, ...members] };
  });
}

/** One write to one environment that brings some of its lists in step with its group. */
export interface GroupSyncWrite {
  readonly group: EnvironmentGroup;
  readonly source: CompareEnvironment;
  readonly destination: CompareEnvironment;
  /** The destination's settings as it reported them when this was planned. */
  readonly reported: ServerSettings;
  readonly items: readonly CompareItem[];
  readonly patch: ServerSettingsPatch;
}

interface Settled {
  readonly main: unknown;
  readonly member: unknown;
}

/**
 * Keeps each group's members in step with the environment leading it. A list that changed on a
 * member while the leader's stayed put goes to the leader, and from there to the rest. In every
 * other case the leader's list wins, which includes a member seen for the first time or again.
 */
export function createEnvironmentGroupSync() {
  /** What each side held when they last matched, by member and item. */
  const settled = new Map<string, Settled>();
  /** Members already compared with their leader: a slider new to both was made since. */
  const compared = new Map<string, true>();
  /** The last value sent each way and not seen to match yet, so a refused write is not repeated. */
  const sent = new Map<string, unknown>();
  /** Settings as an accepted write left them, until that environment reports its own. */
  const written = new Map<
    EnvironmentId,
    { readonly over: ServerSettings; readonly settings: ServerSettings }
  >();
  const currentSettings = ({ environmentId, settings }: CompareEnvironment) => {
    const after = written.get(environmentId);
    return after?.over === settings ? after.settings : settings;
  };
  const keyOf = (mainId: EnvironmentId, memberId: EnvironmentId, item: CompareItem) =>
    `${memberId}\n${mainId}\n${compareItemKey(item)}`;

  return {
    /** Forgets members that are gone, so they take the leader's lists when they are back. */
    plan(
      groups: readonly EnvironmentGroup[],
      environments: readonly CompareEnvironment[],
    ): GroupSyncWrite[] {
      const reported = new Map(environments.map((entry) => [entry.environmentId, entry.settings]));
      const byId = new Map(
        environments.map((environment) => [
          environment.environmentId,
          { ...environment, settings: currentSettings(environment) },
        ]),
      );
      for (const [id, { over }] of written) if (reported.get(id) !== over) written.delete(id);
      for (const memory of [settled, sent, compared]) {
        for (const key of memory.keys()) {
          const [memberId, mainId] = key.split("\n") as [EnvironmentId, EnvironmentId];
          // What a leader refused as it went away is worth sending again.
          if (!byId.has(memberId) || (memory === sent && !byId.has(mainId))) memory.delete(key);
        }
      }
      return groups.flatMap((group) => {
        const [main, ...members] = group.environmentIds.map((id) => byId.get(id));
        if (!main) return [];
        // One member at a time may change a list of the leader; the next round sees the result.
        const changedOnMain = new Set<string>();
        return members.flatMap((member) => {
          if (!member) return [];
          const pair = `${member.environmentId}\n${main.environmentId}`;
          const toMain: CompareItem[] = [];
          const toMember: CompareItem[] = [];
          for (const item of compareItems([main, member])) {
            const key = keyOf(main.environmentId, member.environmentId, item);
            const now: Settled = {
              main: compareItemValue(main.settings, item),
              member: compareItemValue(member.settings, item),
            };
            if (sameItem(main, member, item)) {
              settled.set(key, now);
              sent.delete(key);
              continue;
            }
            const unset = compareItemValue(DEFAULT_SERVER_SETTINGS, item);
            const last =
              settled.get(key) ??
              (compared.has(pair) && !sent.has(key) ? { main: unset, member: unset } : undefined);
            const memberChanged =
              last !== undefined &&
              Equal.equals(last.main, now.main) &&
              !Equal.equals(last.member, now.member);
            const [source, destination] = memberChanged ? [member, main] : [main, member];
            if (copyBlockedReason(source, destination, item) !== null) continue;
            if (memberChanged && changedOnMain.has(compareItemKey(item))) continue;
            if (sent.has(key) && Equal.equals(sent.get(key), now)) continue;
            sent.set(key, now);
            if (memberChanged) {
              changedOnMain.add(compareItemKey(item));
              toMain.push(item);
            } else {
              toMember.push(item);
            }
          }
          compared.set(pair, true);
          return [
            { source: member, destination: main, items: toMain },
            { source: main, destination: member, items: toMember },
          ].flatMap(({ source, destination, items }) =>
            planSettingsCopy(source, [destination], items).serverWrites.map(({ patch }) => ({
              group,
              source,
              destination,
              reported: reported.get(destination.environmentId)!,
              items,
              patch,
            })),
          );
        });
      });
    },

    /**
     * Records a write the destination accepted. A second edit on the member can arrive before the
     * leader reports the first, and must still count as the member's change.
     */
    accepted({ group, source, destination, reported, items, patch }: GroupSyncWrite) {
      const { environmentId } = destination;
      const after = applyServerSettingsPatch(
        currentSettings({ ...destination, settings: reported }),
        patch,
      );
      written.set(environmentId, { over: reported, settings: after });
      const toMain = environmentId === group.mainId;
      const memberId = toMain ? source.environmentId : environmentId;
      for (const item of items) {
        const from = compareItemValue(source.settings, item);
        const to = compareItemValue(after, item);
        settled.set(keyOf(group.mainId, memberId, item), {
          main: toMain ? to : from,
          member: toMain ? from : to,
        });
      }
    },
  };
}
