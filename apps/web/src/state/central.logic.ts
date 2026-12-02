import type { CentralView } from "@t3tools/client-runtime/state/central";
import type { CentralRef, EnvironmentId } from "@t3tools/contracts";

/** The central server this app knows of, under the name this app gives it when it has one. */
export function knownCentral(
  view: CentralView,
  labels: ReadonlyMap<EnvironmentId, string>,
): CentralRef | null {
  if (view.source === "none") return null;
  const environmentId = view.source === "central" ? view.environmentId : view.central.environmentId;
  const fallback = view.source === "central" ? view.environmentId : view.central.label;
  return { environmentId, label: labels.get(environmentId) ?? fallback };
}
