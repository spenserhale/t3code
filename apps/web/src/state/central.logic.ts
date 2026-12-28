import type { CentralView, EnvironmentCentral } from "@t3tools/client-runtime/state/central";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CentralRef, CentralValue } from "@t3tools/contracts/central";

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

/**
 * Central itself and the machines that follow it. Their servers drop a stored value equal to
 * central's default, so a value written to them as central's new default becomes inherited.
 */
export function centralInheritors(
  environments: ReadonlyArray<EnvironmentCentral>,
  centralId: EnvironmentId,
): ReadonlySet<EnvironmentId> {
  return new Set(
    environments
      .filter(({ environmentId, state }) =>
        state?.role === "central"
          ? environmentId === centralId
          : state?.role === "follower" && state.central?.environmentId === centralId,
      )
      .map(({ environmentId }) => environmentId),
  );
}

export interface CentralNamespaceView {
  /** Only central itself takes writes, so only while it is connected and this client may write. */
  readonly writable: boolean;
  /** Null while central holds nothing under the namespace. */
  readonly value: CentralValue | null;
}

export function centralNamespace(
  view: CentralView,
  namespace: string,
  canWrite: boolean,
): CentralNamespaceView {
  if (view.source === "none") return { writable: false, value: null };
  return {
    writable: view.source === "central" && canWrite,
    value: view.state.documents[namespace]?.value ?? null,
  };
}
