import { useGT } from "gt-react";

import type { CentralSaveStatus } from "./useCentralPriceSave";

/** Central's row in a save's status list, above the machines' rows. */
export function UsagePriceCentralRow({ central }: { readonly central: CentralSaveStatus | null }) {
  const gt = useGT();
  if (central === null) return null;
  const { result } = central;
  return (
    <div className="flex justify-between gap-3">
      <span className="truncate text-muted-foreground">
        {gt("{central} defaults", { central: central.label })}
      </span>
      <span
        className={
          result.status === "failed" ? "text-right text-destructive" : "text-muted-foreground"
        }
      >
        {result.status === "failed"
          ? gt("Not saved · {error}", { error: result.error })
          : result.status === "saved"
            ? gt("Saved")
            : gt("Saving…")}
      </span>
    </div>
  );
}

/** Once central saved, a machine left to retry still takes its new prices at its next sync. */
export function UsagePriceCentralNote({
  central,
  retrying,
}: {
  readonly central: CentralSaveStatus | null;
  readonly retrying: boolean;
}) {
  const gt = useGT();
  if (central?.result.status !== "saved" || !retrying) return null;
  return (
    <p className="text-muted-foreground">
      {gt(
        "Machines that follow {central} get the new prices at their next sync, unless they have their own.",
        { central: central.label },
      )}
    </p>
  );
}
