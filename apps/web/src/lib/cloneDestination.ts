import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
} from "@t3tools/client-runtime/operations/projects";
import type { ServerSettings } from "@t3tools/contracts";
import { cloneUrlRepositoryPath } from "@t3tools/shared/cloneUrl";

export function getCloneSuggestion(input: {
  readonly remoteUrl: string;
  readonly repository?: string | undefined;
  readonly settings: Pick<ServerSettings, "ghqCloneLayout" | "addProjectBaseDirectory"> | undefined;
  readonly includeOrganization: boolean;
  readonly newProjectsRoot?: string;
}) {
  // Use the same validated segments as ghq, omitting the host and keeping nested groups.
  const segments = cloneUrlRepositoryPath(input.remoteUrl)?.split("/").slice(1) ?? [];
  const hasOrganization = segments.length > 1;
  const grouped = input.includeOrganization && hasOrganization;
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
