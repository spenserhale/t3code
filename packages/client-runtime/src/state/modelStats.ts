import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export const MODEL_STATS_STALE_TIME_MS = 6 * 60 * 60_000;

/** Older servers lack the method: read only where `capabilities.modelStats` is true. */
export function createModelStatsQueryAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:model-stats",
    tag: WS_METHODS.serverGetModelStats,
    staleTimeMs: MODEL_STATS_STALE_TIME_MS,
    idleTtlMs: MODEL_STATS_STALE_TIME_MS,
  });
}
