import { requiredScopesForServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { createEnvironmentGroupSync, resolveEnvironmentGroups } from "./environmentGroups.logic";
import { isConnectedWithConfig } from "./scopedSettings";
import { type CompareEnvironment, compareItemLabel, listLabels } from "./settingsCompare.logic";

/** Long enough for a run of edits, and for each environment to report itself after a reconnect. */
const SETTLE_MS = 1_000;

/**
 * Connected environments whose settings are this session's own. `waiting` says that one still
 * shows the copy kept from the last session.
 */
function readLiveEnvironments() {
  let waiting = false;
  const environments = [...appAtomRegistry.get(environmentPresentations.presentationsAtom)].flatMap(
    ([environmentId, presentation]): CompareEnvironment[] => {
      const { serverConfig } = presentation;
      if (!isConnectedWithConfig(presentation) || !serverConfig) return [];
      const projection = AsyncResult.getOrElse(
        appAtomRegistry.get(serverEnvironment.configProjection({ environmentId, input: {} })),
        () => null,
      );
      if (projection?.source !== "live") {
        waiting = true;
        return [];
      }
      return [
        {
          environmentId,
          label: presentation.entry.target.label,
          serverVersion: serverConfig.environment.serverVersion,
          settings: serverConfig.settings,
          capabilities: serverConfig.environment.capabilities,
        },
      ];
    },
  );
  return { environments, waiting };
}

/** Keeps the model lists of grouped environments in step for as long as the app is open. */
export function EnvironmentGroupSync() {
  const gt = useGT();
  const persist = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const reportFailure = useEffectEvent((from: string, to: string, what: string, error: unknown) =>
    toastManager.add({
      type: "error",
      title: gt`${{ environment: to }} is out of step with its group`,
      description: gt`Could not copy ${{ settings: what }} from ${{ environment: from }}: ${{
        error: error instanceof Error ? error.message : String(error),
      }}`,
    }),
  );
  const write = useEffectEvent((request: Parameters<typeof persist>[0]) => persist(request));

  useEffect(() => {
    const sync = createEnvironmentGroupSync();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let stopped = false;

    const run = async () => {
      running = true;
      const { environments, waiting } = readLiveEnvironments();
      const writes = sync.plan(resolveEnvironmentGroups(environments), environments);
      for (const planned of writes) {
        if (stopped) return;
        const { source, destination, items, patch } = planned;
        const allowed = requiredScopesForServerSettingsPatch(patch).every((scope) =>
          readEnvironmentScope(destination.environmentId, scope),
        );
        if (!allowed) continue;
        const result = await write({
          environmentId: destination.environmentId,
          input: { patch },
        });
        if (result._tag === "Success") sync.accepted(planned);
        else if (!isAtomCommandInterrupted(result)) {
          reportFailure(
            source.label,
            destination.label,
            listLabels(items.map(compareItemLabel), 2),
            squashAtomCommandFailure(result),
          );
        }
      }
      running = false;
      if (waiting || writes.length > 0) schedule();
    };
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => (running ? schedule() : void run()), SETTLE_MS);
    };

    const unsubscribe = appAtomRegistry.subscribe(
      environmentPresentations.presentationsAtom,
      schedule,
      { immediate: true },
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  return null;
}
