import { useAtomValue } from "@effect/atom-react";
import {
  createCentralEnvironmentAtoms,
  selectCentral,
  type CentralView,
} from "@t3tools/client-runtime/state/central";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";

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
