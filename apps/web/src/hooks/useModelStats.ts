import { useAtomValue } from "@effect/atom-react";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelStatsSnapshot } from "@t3tools/contracts/modelStats";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { serverEnvironment } from "~/state/server";
import { environmentSession, sessionHasScope } from "~/state/session";

export interface ModelStatsState {
  /** Null until the first answer arrives, and when the server offers no model stats. */
  readonly snapshot: ModelStatsSnapshot | null;
  readonly status: "loading" | "ready" | "unavailable";
}

/** The primary environment, when its server offers model stats and this session may read them. */
const modelStatsEnvironmentAtom = Atom.make((get): EnvironmentId | null => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  const config = get(serverEnvironment.configValueAtom(environmentId));
  if (config?.environment.capabilities.modelStats !== true) return null;
  return sessionHasScope(
    get(environmentSession.sessionStateAtom(environmentId)),
    AuthDiagnosticsReadScope,
  )
    ? environmentId
    : null;
}).pipe(Atom.withLabel("web-model-stats-environment"));

const notRequestedAtom = Atom.make(AsyncResult.initial<ModelStatsSnapshot>());

/** Whether the connected server can answer `server.getModelStats`. */
export function useModelStatsAvailable(): boolean {
  return useAtomValue(modelStatsEnvironmentAtom) !== null;
}

/** Fetches once `enabled`, so a closed popover or a switched-off setting costs no request. */
export function useModelStats(options: { readonly enabled: boolean }): ModelStatsState {
  const environmentId = useAtomValue(modelStatsEnvironmentAtom);
  const result = useAtomValue(
    options.enabled && environmentId !== null
      ? serverEnvironment.modelStats({ environmentId, input: {} })
      : notRequestedAtom,
  );
  if (environmentId === null) return { snapshot: null, status: "unavailable" };
  const snapshot = AsyncResult.getOrElse(result, () => null);
  if (snapshot !== null) return { snapshot, status: "ready" };
  return { snapshot: null, status: result._tag === "Failure" ? "unavailable" : "loading" };
}
