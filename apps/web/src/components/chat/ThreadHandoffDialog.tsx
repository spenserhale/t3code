import { useAtomValue } from "@effect/atom-react";
import { HANDOFF_LINK_DEFAULT_ACCESS } from "@t3tools/client-runtime/handoff-request";
import { linkBatchBlockLabel } from "@t3tools/client-runtime/link-batch";
import { linkRequestFailureMessage } from "@t3tools/client-runtime/link-request";
import { defaultHandoffTarget } from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { useEnvironmentMachines } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { threadHandoffDialog, threadHandoffEnvironment } from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { LinkAccessPicker } from "../settings/LinkAccessPicker";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { HANDOFF_LINK_INTERRUPTED, useHandoffLink } from "./useHandoffLink";
import { useHandoffProject } from "./useHandoffProject";
import { stackedThreadToast, toastManager } from "../ui/toast";

export function ThreadHandoffDialogHost() {
  const request = useAtomValue(threadHandoffDialog.atom);
  if (request === null) return null;
  const close = () => threadHandoffDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ThreadHandoffDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function ThreadHandoffDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const machines = useEnvironmentMachines();
  const targets = useEnvironmentQuery(
    threadHandoffEnvironment.options({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const [access, setAccess] = useState<AuthMcpClientAccess>(HANDOFF_LINK_DEFAULT_ACCESS);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(false);
  const options = targets.data?.options ?? [];
  const { linkable, blocked, linkTo } = useHandoffLink(
    threadRef.environmentId,
    targets.data?.options,
  );
  const toLink = linkable.find((machine) => machine.environmentId === picked);
  const chosen = toLink === undefined ? defaultHandoffTarget(options, picked) : undefined;
  const target = toLink ?? chosen;
  const needsProject =
    toLink !== undefined
      ? targets.data?.scratch !== true
      : chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    threadRef,
    target?.environmentId,
    needsProject,
    linking,
    chosen?.projectChoices,
  );

  // The move outlasts the dialog: the thread's own notice shows how it goes.
  const move = (projectId?: ProjectId) => {
    if (target === undefined) return;
    onClose();
    void start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        environmentId: target.environmentId,
        ...(projectId === undefined ? {} : { projectId }),
      },
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not move the thread to ${{ machine: target.label }}`,
          ...(error instanceof Error ? { description: error.message } : {}),
        }),
      );
    });
  };

  /** Links to a machine this app is connected to first; a failed link keeps the dialog open. */
  const linkAndMove = async (projectId?: ProjectId) => {
    if (toLink === undefined) return move(projectId);
    if (inFlight.current) return;
    inFlight.current = true;
    setLinking(true);
    setLinkError(null);
    const failure = await linkTo(toLink, access);
    inFlight.current = false;
    setLinking(false);
    if (failure === null) move(projectId);
    else if (failure !== HANDOFF_LINK_INTERRUPTED) {
      setLinkError(linkRequestFailureMessage(failure, m));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !linking) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Continue on another machine</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The thread moves with its conversation and its code, including commits you have not
              pushed and uncommitted changes. This copy becomes read-only.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {targets.data === null && targets.error === null ? (
            <p className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="sm" />
              <T>Asking linked machines…</T>
            </p>
          ) : targets.data === null ? (
            <p role="alert" className="text-destructive text-sm">
              {targets.error}
            </p>
          ) : options.length === 0 && linkable.length === 0 && blocked.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {gt`This machine has no linked machines.`}{" "}
              <Link
                to="/settings/connections"
                className="underline"
                onClick={() => {
                  if (view !== window) void window.desktopBridge?.revealWindow();
                  onClose();
                }}
              >
                {gt`Link one in Settings`}
              </Link>
            </p>
          ) : (
            <RadioGroup
              aria-label={gt`Machine to continue on`}
              value={target?.environmentId ?? ""}
              disabled={linking}
              onValueChange={(value) => {
                setPicked(value as EnvironmentId);
                setLinkError(null);
              }}
            >
              {options.map((option) => (
                <label
                  key={option.environmentId}
                  className="flex items-start gap-2.5 text-sm has-data-disabled:text-muted-foreground"
                >
                  <Radio
                    className="mt-0.5"
                    value={option.environmentId}
                    disabled={option.reason !== null && !option.projectSelectionRequired}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      <EnvironmentMachineIcon
                        kind={machines.get(option.environmentId) ?? "server"}
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">
                        <Var>{option.label}</Var>
                      </span>
                    </span>
                    {option.reason === null ? null : (
                      <span className="text-muted-foreground text-xs">{option.reason}</span>
                    )}
                  </span>
                </label>
              ))}
              {linkable.map((machine) => (
                <label
                  key={machine.environmentId}
                  className="flex items-start gap-2.5 text-sm has-data-disabled:text-muted-foreground"
                >
                  <Radio className="mt-0.5" value={machine.environmentId} />
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">
                    <EnvironmentMachineIcon kind={machine.machine} className="size-3.5 shrink-0" />
                    <span className="truncate">
                      {gt`${{ machine: machine.label }} (not linked yet)`}
                    </span>
                  </span>
                </label>
              ))}
              {blocked.map(({ machine, reason }) => (
                <label
                  key={machine.environmentId}
                  className="flex items-start gap-2.5 text-sm has-data-disabled:text-muted-foreground"
                >
                  <Radio className="mt-0.5" value={machine.environmentId} disabled />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      <EnvironmentMachineIcon
                        kind={machine.machine}
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">
                        {gt`${{ machine: machine.label }} (not linked yet)`}
                      </span>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {linkBatchBlockLabel(reason, m)}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          )}
          {toLink === undefined ? null : (
            <div className="flex flex-col gap-2">
              <p className="text-muted-foreground text-xs">
                {gt`This machine is not linked to ${{ machine: toLink.label }} yet. Moving the thread links them first, with a code this device creates there. Choose what agents here may do there.`}
              </p>
              <LinkAccessPicker value={access} onChange={setAccess} disabled={linking} forWriting />
            </div>
          )}
          {project.picker}
          {toLink !== undefined &&
          needsProject &&
          project.picker === null &&
          project.clone === undefined ? (
            <p className="text-muted-foreground text-xs">
              {gt`No project is available on this machine.`}
            </p>
          ) : null}
          {linkError === null ? null : (
            <p role="alert" className="text-destructive text-sm">
              {linkError}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={linking} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (project.clone) project.clone((projectId) => void linkAndMove(projectId));
              else void linkAndMove(project.projectId);
            }}
            disabled={
              linking ||
              target === undefined ||
              (needsProject && !project.projectId && !project.clone)
            }
          >
            {project.clone ? (
              gt`Add project and move`
            ) : target === undefined ? (
              gt`Move thread`
            ) : toLink === undefined ? (
              gt`Move to ${{ machine: target.label }}`
            ) : (
              <T>Link and move</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
