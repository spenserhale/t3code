import { useAtomValue } from "@effect/atom-react";
import {
  createCentralEnvironmentAtoms,
  selectCentral,
  syncTargets,
  type CentralView,
} from "@t3tools/client-runtime/state/central";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { CentralValue } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { m } from "../i18n/messages";
import { environmentPresentations } from "./presentation";
import { useAtomCommand } from "./use-atom-command";

export const centralEnvironment = createCentralEnvironmentAtoms(
  connectionAtomRuntime,
  environmentPresentations.serverConfigsAtom,
);

const centralViewAtom = Atom.make((get) =>
  selectCentral(get(centralEnvironment.environmentsAtom)),
).pipe(Atom.withLabel("central:view"));

/** Central's own data while it is connected, else the freshest copy of a central that has not answered. */
export function useCentralView(): CentralView {
  return useAtomValue(centralViewAtom);
}

export type CentralWriteResult =
  | { readonly status: "saved" }
  | { readonly status: "failed"; readonly error: string };

/** Saves one namespace on central, then asks every other connected machine to pull it. */
export function useWriteCentral() {
  const view = useCentralView();
  const environments = useAtomValue(centralEnvironment.environmentsAtom);
  const write = useAtomCommand(centralEnvironment.write, { reportFailure: false });
  const syncNow = useAtomCommand(centralEnvironment.syncNow, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (namespace: string, value: CentralValue): Promise<CentralWriteResult> => {
    if (view.source !== "central") {
      return {
        status: "failed",
        error:
          view.source === "copy"
            ? m(msg("Connect to {central} to change this.", { central: view.central.label }))
            : m(msg("No central server is set.")),
      };
    }
    const result = await write({ environmentId: view.environmentId, input: { namespace, value } });
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      return {
        status: "failed",
        error: thrownErrorMessage(error, m) ?? m(msg("Could not save. Try again.")),
      };
    }
    // A machine that misses this pull catches up at its next start or daily pull.
    for (const environmentId of syncTargets(environments, view.environmentId)) {
      void syncNow({ environmentId, input: {} });
    }
    return { status: "saved" };
  };
}
