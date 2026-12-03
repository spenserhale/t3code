import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { CentralRef, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { centralEnvironment, useCentralView } from "~/state/central";
import { knownCentral } from "~/state/central.logic";
import { useEnvironments } from "~/state/environments";
import {
  offersLinkedEnvironmentsAtom,
  peerLinkEnvironment,
  useLinkedEnvironments,
} from "~/state/peerLinks";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  centralRow,
  configureInput,
  minuteMs,
  type CentralRow,
  type CentralRowAction,
  type CentralRowStatus,
} from "./CentralServerSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { LinkEnvironmentDialog } from "./LinkedEnvironmentsSettings";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type GT = ReturnType<typeof useGT>;

/** Link opens a dialog, so it never runs. */
type RunningKind = Exclude<CentralRowAction["kind"], "link">;

/** Shown once any connected environment can take part, so servers without the capability hide it. */
export function CentralServerSettings() {
  const searchableSetting = useSearchableSetting();
  const { environments } = useEnvironments();
  const centralEnvironments = useAtomValue(centralEnvironment.environmentsAtom);
  const view = useCentralView();
  if (centralEnvironments.length === 0) return null;
  const central = knownCentral(
    view,
    new Map(environments.map((environment) => [environment.environmentId, environment.label])),
  );
  return (
    <SettingsSection {...searchableSetting("central-server")}>
      {environments.map((environment) => (
        <CentralServerEnvironment
          key={environment.environmentId}
          environmentId={environment.environmentId}
          label={environment.label}
          connected={environment.connection.phase === "connected"}
          central={central}
        />
      ))}
    </SettingsSection>
  );
}

function CentralServerEnvironment({
  environmentId,
  label,
  connected,
  central,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly central: CentralRef | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const supported = useAtomValue(centralEnvironment.supported(environmentId));
  const state = useAtomValue(centralEnvironment.state(environmentId));
  const linksOn = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const linked = useLinkedEnvironments(
    connected && supported ? environmentId : null,
    central !== null && central.environmentId !== environmentId ? central.environmentId : undefined,
  );
  const configure = useAtomCommand(centralEnvironment.configure, { reportFailure: false });
  const syncNow = useAtomCommand(centralEnvironment.syncNow, { reportFailure: false });
  const [running, setRunning] = useState<RunningKind | null>(null);
  const [linking, setLinking] = useState<CentralRef | null>(null);
  const canWrite = useAtomValue(centralEnvironment.configure.permissionAtom(environmentId));
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  const row = centralRow(
    {
      environmentId,
      connected,
      supported,
      state,
      linksOn,
      linkedTo: new Set(linked.keys()),
      canWrite,
      canLink,
    },
    central,
  );
  const run = async (action: CentralRowAction) => {
    if (action.kind === "link") {
      setLinking(action.central);
      return;
    }
    setRunning(action.kind);
    const result =
      action.kind === "sync-now"
        ? await syncNow({ environmentId, input: {} })
        : await configure({ environmentId, input: configureInput(action) });
    setRunning(null);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title:
          action.kind === "sync-now"
            ? gt("Could not sync with the central server")
            : gt("Could not change the central server"),
        description: thrownErrorMessage(error, messages) ?? String(error),
      }),
    );
  };
  return (
    <>
      <CentralServerRow
        label={label}
        row={row}
        running={running}
        nowMs={minuteMs(nowMinute)}
        onAction={(action) => void run(action)}
      />
      {linking !== null ? (
        <LinkEnvironmentDialog
          environmentId={environmentId}
          open
          prefill={{ choice: linking.environmentId }}
          onOpenChange={(open) => {
            if (!open) setLinking(null);
          }}
        />
      ) : null}
    </>
  );
}

export function CentralServerRow({
  label,
  row,
  running,
  nowMs,
  onAction,
}: {
  readonly label: string;
  readonly row: CentralRow;
  readonly running: RunningKind | null;
  readonly nowMs: number;
  readonly onAction: (action: CentralRowAction) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = statusText(row.status, gt, (iso) => formatRelativeTimeLabel(iso, nowMs, m));
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-medium text-foreground">{label}</h3>
          <p className="text-xs text-muted-foreground">{status}</p>
          {row.status.kind === "follower" && row.status.lastError !== null ? (
            <p className="text-xs text-destructive">{row.status.lastError}</p>
          ) : null}
          {row.linksOff ? (
            <p className="text-xs text-warning">
              {gt(
                "Turn on Settings → Labs → Linked environments here. The central server and every machine that follows it need it.",
              )}
            </p>
          ) : null}
        </div>
        {row.actions.length > 0 ? (
          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
            {row.actions.map((action) => (
              <Button
                key={action.kind}
                size="xs"
                variant={
                  action.kind === "stop-central" || action.kind === "stop-following"
                    ? "destructive-outline"
                    : "outline"
                }
                disabled={running !== null}
                onClick={() => onAction(action)}
              >
                {running === action.kind
                  ? runningText(running, gt)
                  : actionText(action, row.status, gt)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function statusText(status: CentralRowStatus, gt: GT, ago: (iso: string) => string): string {
  switch (status.kind) {
    case "offline":
      return gt("Not connected");
    case "unsupported":
      return gt("Cannot use a central server");
    case "checking":
      return gt("Checking…");
    case "central":
      return gt("Central server");
    case "none":
      return gt("Not following a central server");
    case "follower":
      return status.lastPulledAt === null
        ? gt("Follows {central} · not synced yet", { central: status.central.label })
        : gt("Follows {central} · synced {ago}", {
            central: status.central.label,
            ago: ago(status.lastPulledAt),
          });
  }
}

function actionText(action: CentralRowAction, status: CentralRowStatus, gt: GT): string {
  switch (action.kind) {
    case "become-central":
      return gt("Make central");
    case "stop-central":
      return gt("Stop being central");
    case "follow":
      return gt("Follow {central}", { central: action.central.label });
    case "link":
      return status.kind === "follower" &&
        status.central.environmentId === action.central.environmentId
        ? gt("Link again")
        : gt("Link to {central}", { central: action.central.label });
    case "sync-now":
      return gt("Sync now");
    case "stop-following":
      return gt("Stop following");
  }
}

function runningText(kind: RunningKind, gt: GT): string {
  switch (kind) {
    case "become-central":
      return gt("Making central…");
    case "stop-central":
    case "stop-following":
      return gt("Stopping…");
    case "follow":
      return gt("Following…");
    case "sync-now":
      return gt("Syncing…");
  }
}
