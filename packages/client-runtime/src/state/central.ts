/**
 * Central server: one environment holds data and setting defaults for all of them. Reads here
 * reach only connected environments that serve `central.*`; the commands check neither, so send
 * them only to an environment in `environmentsAtom`.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CENTRAL_WS_METHODS, type CentralRef, type CentralState } from "@t3tools/contracts/central";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  environmentConnectionAtom,
} from "./runtime.ts";

interface CentralCapabilityConfig {
  readonly environment: { readonly capabilities: { readonly central?: boolean | undefined } };
}

/**
 * Whether the environment serves `central.*`. Older servers do not know it.
 * @public
 */
export const supportsCentral = (config: CentralCapabilityConfig | null | undefined) =>
  config?.environment.capabilities.central === true;

/** A connected environment that serves `central.*`; its state is null until it answers. */
export interface EnvironmentCentral {
  readonly environmentId: EnvironmentId;
  readonly state: CentralState | null;
}

export type CentralView =
  | {
      /** The environment to write to. */
      readonly source: "central";
      readonly environmentId: EnvironmentId;
      readonly state: CentralState;
    }
  | {
      /** A follower's pulled copy, while central is not connected: nothing can be written. */
      readonly source: "copy";
      readonly environmentId: EnvironmentId;
      readonly central: CentralRef;
      readonly state: CentralState;
      /** Null before its first pull. */
      readonly asOf: string | null;
    }
  | { readonly source: "none" };

/** Central's own data when it is connected, else the freshest copy of a central that has not answered. */
export function selectCentral(environments: ReadonlyArray<EnvironmentCentral>): CentralView {
  const answered = environments.flatMap(({ environmentId, state }) =>
    state === null ? [] : [{ environmentId, state }],
  );
  const central = answered.find(({ state }) => state.role === "central");
  if (central !== undefined) return { source: "central", ...central };
  // Here none answered central, so a named machine that answered has stopped being it.
  const [freshest] = answered
    .flatMap(({ environmentId, state }) =>
      state.role === "follower" &&
      state.central !== null &&
      !answered.some((other) => other.environmentId === state.central?.environmentId)
        ? [{ environmentId, state, central: state.central, asOf: state.lastPulledAt }]
        : [],
    )
    .sort((a, b) => (b.asOf ?? "").localeCompare(a.asOf ?? ""));
  return freshest === undefined ? { source: "none" } : { source: "copy", ...freshest };
}

/** The machines to send `syncNow` after a write to central; one that does not follow ignores it. */
export const syncTargets = (
  environments: ReadonlyArray<EnvironmentCentral>,
  centralId: EnvironmentId,
): ReadonlyArray<EnvironmentId> =>
  environments
    .map(({ environmentId }) => environmentId)
    .filter((environmentId) => environmentId !== centralId);

/** @public */
export function createCentralEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, CentralCapabilityConfig>>,
) {
  const states = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:central:subscribe",
    tag: CENTRAL_WS_METHODS.subscribe,
    // Ends with its last reader: the next server at this address may not serve it.
    idleTtlMs: 0,
  });
  const supported = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => supportsCentral(get(serverConfigsAtom).get(environmentId))).pipe(
      Atom.withLabel(`central:supported:${environmentId}`),
    ),
  );
  const connected = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      if (!get(supported(environmentId))) return false;
      const connection = AsyncResult.getOrElse(
        get(environmentConnectionAtom(runtime, environmentId)),
        () => null,
      );
      return (
        connection !== null && connection[0].phase === "connected" && Option.isSome(connection[1])
      );
    }).pipe(Atom.withLabel(`central:connected:${environmentId}`)),
  );
  /** Null unless the environment is connected and has answered. */
  const state = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): CentralState | null =>
      get(connected(environmentId))
        ? Option.getOrNull(AsyncResult.value(get(states({ environmentId, input: {} }))))
        : null,
    ).pipe(Atom.withLabel(`central:state:${environmentId}`)),
  );
  /** Every connected environment that serves `central.*`, for `selectCentral` and `syncTargets`. */
  const environmentsAtom = Atom.make((get): ReadonlyArray<EnvironmentCentral> =>
    [...get(serverConfigsAtom).keys()]
      .filter((environmentId) => get(connected(environmentId)))
      .map((environmentId) => ({ environmentId, state: get(state(environmentId)) })),
  ).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("central:environments"));
  return {
    supported,
    state,
    environmentsAtom,
    write: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:central:write",
      tag: CENTRAL_WS_METHODS.write,
    }),
    syncNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:central:sync-now",
      tag: CENTRAL_WS_METHODS.syncNow,
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:central:configure",
      tag: CENTRAL_WS_METHODS.configure,
    }),
  };
}
