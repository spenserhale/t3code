import type { LinkableMachine } from "@t3tools/client-runtime/link-request";
import { handoffLinkCandidates } from "@t3tools/client-runtime/handoff-request";
import { linkBatchCandidates } from "@t3tools/client-runtime/link-batch";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope, type AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as Result from "effect/Result";

import { mintPairingCodeOn } from "~/state/peerPairingCode";
import { peerLinkEnvironment, useLinkableMachines } from "~/state/peerLinks";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

/** A link attempt the user interrupted: nothing to show. */
export const HANDOFF_LINK_INTERRUPTED = "interrupted";

/**
 * The connected machines a thread could move to once linked, those that cannot be linked and why,
 * and how to link one. Empty until `options` loads, so a linked machine never shows as unlinked.
 */
export function useHandoffLink(
  environmentId: EnvironmentId,
  options: ReadonlyArray<{ readonly environmentId: EnvironmentId }> | undefined,
) {
  const link = useAtomCommand(peerLinkEnvironment.link, {
    // The failure cause holds the request, and with it the code; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const machines = useLinkableMachines(environmentId, true);
  const connected = machines.filter((machine) => machine.connected);
  const mayLink = useEnvironmentsWithScope(connected, AuthAccessWriteScope);
  // Linking is changed on this thread's machine too, which this session may not be allowed to.
  const mayLinkHere = useAtomValue(peerLinkEnvironment.link.permissionAtom(environmentId));
  const unlinked =
    options !== undefined && mayLinkHere
      ? connected.filter(
          (machine) => !options.some((option) => option.environmentId === machine.environmentId),
        )
      : [];
  const linkable = handoffLinkCandidates(unlinked).filter((machine) =>
    mayLink.has(machine.environmentId),
  );
  const blocked = linkBatchCandidates(unlinked, mayLink, "loaded").flatMap((candidate) =>
    candidate.blocked === null || candidate.blocked === "linked"
      ? []
      : [{ machine: candidate.machine, reason: candidate.blocked }],
  );

  /** Links the thread's environment to `machine`; resolves to what went wrong, or null. */
  const linkTo = async (
    machine: LinkableMachine,
    access: AuthMcpClientAccess,
  ): Promise<unknown> => {
    const [url, ...alternateUrls] = machine.urls;
    if (url === undefined) return HANDOFF_LINK_INTERRUPTED;
    const code = await mintPairingCodeOn(machine.environmentId, access);
    if (Result.isFailure(code)) return code.failure;
    const linked = await link({
      environmentId,
      input: {
        url,
        ...(alternateUrls.length === 0 ? {} : { alternateUrls }),
        pairingCode: code.success,
        access,
        expectedEnvironmentId: machine.environmentId,
        expectedLabel: machine.label,
      },
    });
    if (linked._tag !== "Failure") return null;
    return isAtomCommandInterrupted(linked)
      ? HANDOFF_LINK_INTERRUPTED
      : squashAtomCommandFailure(linked);
  };

  return { linkable, blocked, linkTo };
}
