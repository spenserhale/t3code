import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { useClientSettings } from "../hooks/useSettings";

export function CheckoutPoolAvailability({ groupKey }: { groupKey: string }) {
  const gt = useGT();
  const pool = useClientSettings((settings) => settings.checkoutPools?.[groupKey]);
  const [ready, setReady] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read live reservations from the owning machine each time the picker opens
  useEffect(() => {
    if (!pool) return;
    let current = true;
    void import("../lib/checkoutPool")
      .then(({ checkPool }) => checkPool(groupKey))
      .then((status) => {
        if (current) setReady(status?.rows.filter((row) => row.state === "ready").length ?? null);
      });
    return () => {
      current = false;
    };
  }, [pool, groupKey]);
  if (!pool || ready === null) return null;
  return (
    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {gt`${{ ready }}/${{ total: pool.roots.length }} ready`}
    </span>
  );
}
