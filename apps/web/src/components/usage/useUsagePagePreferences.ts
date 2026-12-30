import { useEffect, useState } from "react";

import { useCentralNamespace, useWriteCentral } from "~/state/central";
import {
  decodeUsagePagePreferences,
  readUsagePagePreferences,
  saveUsagePagePreferences,
  USAGE_PAGE_NAMESPACE,
  type UsagePagePreferences,
} from "./usagePagePreferences";

/**
 * This device's preferences until central's arrive, then central's until one changes here. A
 * change is saved on this device, and on central while central is connected; nothing is queued.
 */
export function useUsagePagePreferences() {
  const [device] = useState(readUsagePagePreferences);
  const [changed, setChanged] = useState<UsagePagePreferences | null>(null);
  const central = useCentralNamespace(USAGE_PAGE_NAMESPACE);
  const writeCentral = useWriteCentral();
  // The page opens before central's set arrives, so keep the stored copy in step with it; the next
  // open then starts from central's last-seen set.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes to localStorage, outside React
  useEffect(() => {
    if (changed !== null) return;
    const fromCentral = decodeUsagePagePreferences(central.value);
    if (fromCentral !== null) saveUsagePagePreferences(fromCentral);
  }, [changed, central.value]);
  const preferences = changed ?? decodeUsagePagePreferences(central.value) ?? device;
  const update = (patch: Partial<UsagePagePreferences>) => {
    const next = { ...preferences, ...patch };
    setChanged(next);
    saveUsagePagePreferences(next);
    if (!central.writable) return;
    // Every click would otherwise make every follower pull; they catch up at their next sync.
    // Central's own set is the base, so keys or values this build cannot read survive the click.
    const value = central.value === null ? next : { ...central.value, ...patch };
    void writeCentral(USAGE_PAGE_NAMESPACE, value, { syncOthers: false }).then((result) => {
      if (result.status === "failed") {
        console.error("Could not save Usage page preferences on the central server.", result.error);
      }
    });
  };
  return [preferences, update] as const;
}
