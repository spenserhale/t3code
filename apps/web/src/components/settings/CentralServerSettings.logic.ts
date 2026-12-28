import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CentralConfigureInput, CentralRef, CentralState } from "@t3tools/contracts/central";

export interface CentralRowInput {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly supported: boolean;
  /** Null until the environment answers. */
  readonly state: CentralState | null;
  /** No managed policy turns linked environments off there. Central and every follower need them. */
  readonly linksOn: boolean;
  /** The machines it holds a link to. */
  readonly linkedTo: ReadonlySet<EnvironmentId>;
  readonly canWrite: boolean;
  /** May link machines there; Link actions are dropped without it. */
  readonly canLink: boolean;
}

export type CentralRowStatus =
  | { readonly kind: "offline" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "checking" }
  | { readonly kind: "central" }
  | {
      readonly kind: "follower";
      readonly central: CentralRef;
      readonly lastPulledAt: string | null;
      readonly lastError: string | null;
    }
  | { readonly kind: "none" };

export type CentralRowAction =
  | { readonly kind: "become-central" }
  | { readonly kind: "stop-central" }
  | { readonly kind: "follow"; readonly central: CentralRef }
  | { readonly kind: "link"; readonly central: CentralRef }
  | { readonly kind: "sync-now" }
  | { readonly kind: "stop-following" };

export interface CentralRow {
  readonly status: CentralRowStatus;
  readonly actions: readonly CentralRowAction[];
  /** A managed policy turns linked environments off where this machine's role needs them. */
  readonly linksOff: boolean;
}

/** What one environment's row shows and offers, given the central server this app knows of. */
export function centralRow(input: CentralRowInput, central: CentralRef | null): CentralRow {
  const quiet = (kind: "offline" | "unsupported" | "checking"): CentralRow => ({
    status: { kind },
    actions: [],
    linksOff: false,
  });
  if (!input.connected) return quiet("offline");
  if (!input.supported) return quiet("unsupported");
  const { state } = input;
  if (state === null) return quiet("checking");
  const allowed = (actions: readonly CentralRowAction[]) =>
    input.canWrite ? actions.filter((action) => action.kind !== "link" || input.canLink) : [];
  if (state.role === "central") {
    return {
      status: { kind: "central" },
      actions: allowed([{ kind: "stop-central" }]),
      linksOff: !input.linksOn,
    };
  }
  if (state.role === "follower" && state.central !== null) {
    const followed =
      central?.environmentId === state.central.environmentId ? central : state.central;
    const current =
      central !== null &&
      central.environmentId !== followed.environmentId &&
      central.environmentId !== input.environmentId
        ? central
        : null;
    const repair: readonly CentralRowAction[] = !input.linksOn
      ? []
      : current !== null
        ? [joinCentral(input, current)]
        : state.lastError !== null
          ? [{ kind: "link", central: followed }]
          : [];
    return {
      status: {
        kind: "follower",
        central: followed,
        lastPulledAt: state.lastPulledAt,
        lastError: state.lastError,
      },
      actions: allowed([{ kind: "sync-now" }, ...repair, { kind: "stop-following" }]),
      linksOff: !input.linksOn,
    };
  }
  // One central at a time: a second machine is offered to follow it, not to become one.
  if (central === null || central.environmentId === input.environmentId) {
    return {
      status: { kind: "none" },
      actions: allowed([{ kind: "become-central" }]),
      linksOff: false,
    };
  }
  if (!input.linksOn) return { status: { kind: "none" }, actions: [], linksOff: true };
  return {
    status: { kind: "none" },
    actions: allowed([joinCentral(input, central)]),
    linksOff: false,
  };
}

const joinCentral = (input: CentralRowInput, central: CentralRef): CentralRowAction =>
  input.linkedTo.has(central.environmentId)
    ? { kind: "follow", central }
    : { kind: "link", central };

export function configureInput(
  action: Exclude<CentralRowAction, { readonly kind: "link" | "sync-now" }>,
): CentralConfigureInput {
  switch (action.kind) {
    case "become-central":
      return { action: "become-central" };
    case "follow":
      return { action: "follow", environmentId: action.central.environmentId };
    case "stop-central":
    case "stop-following":
      return { action: "stop" };
  }
}

/** `useNowMinute()` is a zoneless UTC minute, so read it as UTC, not local time. */
export const minuteMs = (nowMinute: string): number => Date.parse(`${nowMinute}:00.000Z`);
