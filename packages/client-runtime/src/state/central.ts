/**
 * Central server (fork): one environment holds data and setting defaults for all of them. Gate
 * every read and write on `supportsCentral`; `createCentralEnvironmentAtoms` already does.
 */
import {
  CENTRAL_WS_METHODS,
  type CentralRef,
  type CentralState,
  type EnvironmentId,
  EMPTY_CENTRAL_STATE,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

interface CentralCapabilityConfig {
  readonly environment: { readonly capabilities: { readonly central?: boolean | undefined } };
}

/**
 * Whether the environment serves `central.*`. Official servers never do.
 * @public
 */
export const supportsCentral = (config: CentralCapabilityConfig | null | undefined) =>
  config?.environment.capabilities.central === true;

export interface EnvironmentCentral {
  readonly environmentId: EnvironmentId;
  readonly state: CentralState;
}

export type CentralView =
  | {
      readonly source: "central";
      readonly environmentId: EnvironmentId;
      readonly state: CentralState;
      readonly writable: true;
    }
  | {
      /** A follower's pulled copy, while central is not connected. */
      readonly source: "copy";
      readonly environmentId: EnvironmentId;
      readonly central: CentralRef;
      readonly state: CentralState;
      readonly asOf: string;
      readonly writable: false;
    }
  | { readonly source: "none"; readonly writable: false };

/** Central's own data when it is connected, else the freshest copy a connected machine holds. */
export function selectCentral(environments: ReadonlyArray<EnvironmentCentral>): CentralView {
  const central = environments.find(({ state }) => state.role === "central");
  if (central !== undefined) {
    return {
      source: "central",
      environmentId: central.environmentId,
      state: central.state,
      writable: true,
    };
  }
  const copies = environments
    .flatMap(({ environmentId, state }) =>
      state.role === "follower" && state.central !== null
        ? [{ environmentId, state, central: state.central, asOf: state.lastPulledAt ?? "" }]
        : [],
    )
    .sort((a, b) => b.asOf.localeCompare(a.asOf));
  const [freshest] = copies;
  return freshest === undefined
    ? { source: "none", writable: false }
    : { source: "copy", writable: false, ...freshest };
}

/** The connected machines that should pull after a write to central. */
export const syncTargets = (
  environments: ReadonlyArray<EnvironmentCentral>,
  centralId: EnvironmentId,
): ReadonlyArray<EnvironmentId> =>
  environments
    .filter(({ environmentId, state }) => environmentId !== centralId && state.role === "follower")
    .map(({ environmentId }) => environmentId);

/**
 * `state` is the empty state while unsupported or still loading.
 * @public
 */
export function createCentralEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, CentralCapabilityConfig>>,
) {
  const states = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:central:subscribe",
    tag: CENTRAL_WS_METHODS.subscribe,
  });
  const supported = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => supportsCentral(get(serverConfigsAtom).get(environmentId))).pipe(
      Atom.withLabel(`central:supported:${environmentId}`),
    ),
  );
  const state = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): CentralState => {
      if (!get(supported(environmentId))) return EMPTY_CENTRAL_STATE;
      const current = AsyncResult.value(get(states({ environmentId, input: {} })));
      return Option.getOrElse(current, () => EMPTY_CENTRAL_STATE);
    }).pipe(Atom.withLabel(`central:state:${environmentId}`)),
  );
  return {
    supported,
    state,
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
