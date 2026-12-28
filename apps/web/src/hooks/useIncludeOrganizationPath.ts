import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { githubForkLookup } from "../lib/cloneDestination";
import { useEnvironmentQuery } from "../state/query";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useLocalStorage } from "./useLocalStorage";

export function useIncludeOrganizationPath() {
  return useLocalStorage("t3code:include-organization-path:v1", false, Schema.Boolean);
}

// URL clones work without a GitHub login. On lookup failure keep the URL's owner.
export function useGitHubFork(environmentId: EnvironmentId | undefined, remoteUrl: string | null) {
  const input = remoteUrl ? githubForkLookup(remoteUrl) : null;
  const request =
    environmentId && input ? sourceControlEnvironment.repository({ environmentId, input }) : null;
  const lookup = useEnvironmentQuery(request);
  return {
    fork: request && lookup.data?.parentNameWithOwner ? lookup.data : null,
    forkPending: request !== null && lookup.isPending,
  };
}
