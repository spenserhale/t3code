import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
} from "@t3tools/client-runtime/operations/projects";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  SourceControlProviderKind,
  type SourceControlRepositoryLookupInput,
} from "@t3tools/contracts/sourceControl";
import { cloneUrlRepositoryPath } from "@t3tools/shared/cloneUrl";

function githubRepositoryPath(remoteUrl: string) {
  const path = cloneUrlRepositoryPath(remoteUrl);
  return path && /^github\.com\/[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(path) ? path : null;
}

// Only send the host and repository path to lookup, never credentials from a pasted URL.
export function githubForkLookup(remoteUrl: string): SourceControlRepositoryLookupInput | null {
  const repository = githubRepositoryPath(remoteUrl);
  if (!repository) return null;
  return {
    provider: SourceControlProviderKind.make("github"),
    repository,
    includeForkParent: true,
  };
}

export function getCloneSuggestion(input: {
  readonly remoteUrl: string;
  readonly repository?: string | undefined;
  readonly parentNameWithOwner?: string | undefined;
  readonly settings: Pick<ServerSettings, "ghqCloneLayout" | "addProjectBaseDirectory"> | undefined;
  readonly includeOrganization: boolean;
  readonly newProjectsRoot?: string;
}) {
  // Use the same validated segments as ghq, omitting the host and keeping nested groups.
  const segments = cloneUrlRepositoryPath(input.remoteUrl)?.split("/").slice(1) ?? [];
  const hasOrganization = segments.length > 1;
  const grouped = input.includeOrganization && hasOrganization;
  // A renamed fork still checks out under its own name. Validate parent paths like clone URLs.
  if (grouped && input.parentNameWithOwner) {
    const parentOwner = githubRepositoryPath(
      `https://github.com/${input.parentNameWithOwner}`,
    )?.split("/")[1];
    if (parentOwner) segments[0] = parentOwner.toLowerCase();
  }
  const ghq = input.settings?.ghqCloneLayout === true;
  const base = getAddProjectInitialQuery(input.settings?.addProjectBaseDirectory);
  const directory = grouped
    ? segments.join("/")
    : getCloneDirectoryPath(input.remoteUrl, ghq, input.repository);
  const leafName = directory.split("/").at(-1) ?? "";
  const owner = segments.slice(0, -1).join("/");
  const alreadyGrouped = grouped && base.replaceAll("\\", "/").endsWith(`/${owner}/`);
  // Links normally use the new-projects folder. Explicit layouts use the clone base.
  const root = grouped || ghq ? base : (input.newProjectsRoot ?? base);
  return {
    path: getCloneDestinationPath(root, alreadyGrouped ? leafName : directory),
    hasOrganization,
    leafName,
  };
}
