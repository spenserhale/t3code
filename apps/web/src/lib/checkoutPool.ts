import { buildProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects } from "../state/entities";
import { readEnvironment } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { stackedThreadToast, toastManager } from "../components/ui/toast";

export async function checkPool(groupKey: string, reserveFor?: ThreadId) {
  const settings = getClientSettings();
  const pool = settings.checkoutPools?.[groupKey];
  if (!pool) return null;
  const machine = readEnvironment(pool.environmentId);
  if (machine?.connection.phase !== "connected" || !machine.serverConfig?.checkoutPools)
    return null;
  const group = buildProjectGroups({ projects: readProjects(), settings }).find(
    (row) => row.key === groupKey,
  );
  const members =
    group?.members
      .map(({ project }) => project)
      .filter(
        (project) =>
          project.environmentId === pool.environmentId &&
          project.archivedAt == null &&
          pool.roots.includes(project.workspaceRoot),
      ) ?? [];
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.checkoutPool,
    {
      environmentId: pool.environmentId,
      input: {
        projectIds: members.map((member) => member.id),
        ...(reserveFor ? { reserveFor } : {}),
      },
    },
    { label: "Check checkout pool", reportFailure: false },
  );
  if (result._tag === "Failure" || getClientSettings().checkoutPools?.[groupKey] !== pool)
    return null;
  return {
    label: group?.label ?? groupKey,
    selected: members.find((member) => member.id === result.value.selected),
    rows: result.value.checkouts.flatMap((row) => {
      const project = members.find((member) => member.id === row.projectId);
      return project ? [{ ...row, project }] : [];
    }),
    total: pool.roots.length,
  };
}

type Status = NonNullable<Awaited<ReturnType<typeof checkPool>>>;
type Choice = { project: EnvironmentProject; manual: boolean };
export const usePoolDialog = create<{
  request: {
    status: Status;
    resolve: (choice: Choice | null) => void;
  } | null;
}>(() => ({ request: null }));

export function closePoolDialog(project?: EnvironmentProject) {
  const { request } = usePoolDialog.getState();
  usePoolDialog.setState({ request: null });
  request?.resolve(project ? { project, manual: true } : null);
}

export async function reservePoolProject(
  groupKey: string,
  threadId: ThreadId,
): Promise<Choice | null> {
  const status = await checkPool(groupKey, threadId);
  if (!status) {
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(
          msg("Cannot check checkout availability. Connect to a server with checkout pools."),
        ),
      }),
    );
    return null;
  }
  if (status.selected) return { project: status.selected, manual: false };
  closePoolDialog();
  return new Promise((resolve) => usePoolDialog.setState({ request: { status, resolve } }));
}
