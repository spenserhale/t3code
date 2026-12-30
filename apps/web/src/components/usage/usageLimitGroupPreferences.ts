import {
  NO_LIMIT_GROUPS,
  normalizeLimitAccountMerges,
  type LimitGroupState,
} from "@t3tools/shared/usageLimitGroups";
import { normalizeLimitSchedule, type LimitSchedule } from "@t3tools/shared/usageLimitSchedule";
import * as Schema from "effect/Schema";

import {
  dispatchLocalStorageChange,
  getLocalStorageItem,
  setLocalStorageItem,
  useLocalStorage,
} from "../../hooks/useLocalStorage";

const STORAGE_KEY = "t3code:usage-limit-groups:v1";
const UsageLimitGroupsSchema = Schema.Struct({
  enabled: Schema.Boolean,
  assignments: Schema.Record(Schema.String, Schema.String),
  schedules: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  migrated: Schema.optional(Schema.Array(Schema.String)),
  merges: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  glance: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
});
type StoredGroups = typeof UsageLimitGroupsSchema.Type;

/** Keeps valid schedules and merges; bad entries never cost the assignments beside them. */
function withNormalizedExtras(stored: StoredGroups): LimitGroupState {
  const schedules: Record<string, LimitSchedule> = {};
  for (const [key, value] of Object.entries(stored.schedules ?? {})) {
    const schedule = normalizeLimitSchedule(value);
    if (schedule) schedules[key] = schedule;
  }
  const merges = normalizeLimitAccountMerges(stored.merges);
  const { schedules: _storedSchedules, merges: _storedMerges, ...rest } = stored;
  return {
    ...rest,
    ...(Object.keys(schedules).length > 0 ? { schedules } : {}),
    ...(merges ? { merges } : {}),
  };
}

export function readUsageLimitGroups(): LimitGroupState {
  try {
    const stored = getLocalStorageItem(STORAGE_KEY, UsageLimitGroupsSchema);
    return stored === null ? NO_LIMIT_GROUPS : withNormalizedExtras(stored);
  } catch (error) {
    console.error("Could not read Limits groups.", error);
    return NO_LIMIT_GROUPS;
  }
}

/**
 * Applies a change to the groups as they are stored now, not as this window
 * last saw them, so a change made in another window is never written over.
 * Invalid stored groups are replaced.
 */
export function updateUsageLimitGroups(change: (groups: LimitGroupState) => LimitGroupState): void {
  try {
    setLocalStorageItem(STORAGE_KEY, change(readUsageLimitGroups()), UsageLimitGroupsSchema);
    dispatchLocalStorageChange(STORAGE_KEY);
  } catch (error) {
    console.error("Could not save Limits groups.", error);
  }
}

/** The saved groups, following changes made in this or any other window. */
export function useUsageLimitGroups() {
  const [groups] = useLocalStorage(STORAGE_KEY, NO_LIMIT_GROUPS, UsageLimitGroupsSchema);
  return [withNormalizedExtras(groups), updateUsageLimitGroups] as const;
}

export const USAGE_LIMIT_GROUPS_STORAGE_KEY = STORAGE_KEY;
