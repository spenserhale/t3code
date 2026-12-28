import { createOpenRouterEnvironmentAtoms } from "@t3tools/client-runtime/state/open-router";

import { connectionAtomRuntime } from "../connection/runtime";

export const openRouterEnvironment = createOpenRouterEnvironmentAtoms(connectionAtomRuntime);
