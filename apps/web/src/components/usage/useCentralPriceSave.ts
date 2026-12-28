import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CENTRAL_DEFAULTS_NAMESPACE } from "@t3tools/contracts/central";
import { useGT, useMessages } from "gt-react";

import { centralEnvironment, useCentralView, useWriteCentral } from "../../state/central";
import { centralInheritors, knownCentral } from "../../state/central.logic";
import { allEnvironmentsSave, type planUsagePriceSave } from "./usagePriceCentral";
import type {
  UsagePriceChange,
  UsagePriceTarget,
  UsagePriceWriteResult,
} from "./usagePriceTargets";

/** The last attempt's save of central's defaults. */
export interface CentralSaveStatus {
  readonly label: string;
  readonly result: UsagePriceWriteResult | { readonly status: "saving" };
}

/** What a save attempt keeps about central. */
export interface CentralSaveAttempt {
  /** Central's defaults, when "All environments" saved through a central server. */
  readonly central: CentralSaveStatus | null;
  /**
   * Kept so a retry writes the machines that inherited from central what central's save planned,
   * even one that has not yet shown again that it follows central.
   */
  readonly inherited: readonly UsagePriceChange[] | null;
  readonly inheritors: ReadonlySet<EnvironmentId>;
}

type PlannedCentral = NonNullable<ReturnType<typeof planUsagePriceSave>["central"]>;

/**
 * Where a save to "All environments" goes, the machines that inherit from central, and central's
 * write. `selectedIds` is null while the dialog applies to all environments.
 */
export function useCentralPriceSave(
  environments: readonly UsagePriceTarget[],
  selectedIds: ReadonlySet<EnvironmentId> | null,
) {
  const gt = useGT();
  const messages = useMessages();
  const view = useCentralView();
  const states = useAtomValue(centralEnvironment.environmentsAtom);
  const writeCentral = useWriteCentral();
  const allSave =
    selectedIds === null
      ? allEnvironmentsSave(
          view,
          knownCentral(
            view,
            new Map(
              environments.map((environment) => [environment.environmentId, environment.label]),
            ),
          ),
          messages,
        )
      : ({ kind: "machines" } as const);
  const inheritors =
    allSave.kind === "machines"
      ? new Set<EnvironmentId>()
      : centralInheritors(states, allSave.central.environmentId);
  /**
   * Writes central's planned defaults. When they fail, `skipped` fails each target too: written
   * without central's new defaults, a machine would keep the change as its own.
   */
  const saveCentral = async (central: PlannedCentral, targets: readonly UsagePriceTarget[]) => {
    const result: UsagePriceWriteResult =
      central.error !== null
        ? { status: "failed", error: central.error }
        : central.changes.length === 0
          ? { status: "saved" }
          : await writeCentral(CENTRAL_DEFAULTS_NAMESPACE, central.value);
    const skipped = {
      status: "failed",
      error: gt`${{ central: central.label }} defaults did not save.`,
    } as const;
    return {
      result,
      skipped: new Map(
        result.status === "failed"
          ? targets.map((target) => [target.environmentId, skipped] as const)
          : [],
      ),
    };
  };
  return { allSave, inheritors, saveCentral };
}
