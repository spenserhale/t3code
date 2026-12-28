import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** How long the server waits before it retries a failed fetch. Its own cache makes a re-ask cheap. */
export const MODEL_STATS_STALE_TIME_MS = 15 * 60_000;
const MODEL_STATS_IDLE_TTL_MS = 6 * 60 * 60_000;

/**
 * Older servers lack the method: read only where `capabilities.modelStats` is true.
 *
 * `sourceKey` changes when the source's API key is set or removed, which changes the answer.
 */
export function createModelStatsQueryAtomFamily<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
  sourceKey?: (environmentId: EnvironmentId) => Atom.Atom<unknown>,
) {
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:model-stats",
    tag: WS_METHODS.serverGetModelStats,
    staleTimeMs: MODEL_STATS_STALE_TIME_MS,
    idleTtlMs: MODEL_STATS_IDLE_TTL_MS,
    refreshTrigger: ({ environmentId }) => sourceKey?.(environmentId),
  });
}
