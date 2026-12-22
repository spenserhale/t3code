import { creditAppliesToWindow, creditSummary } from "@t3tools/shared/usageCredit";
import type { LimitPoolWindow } from "@t3tools/shared/usageLimits";

/** Credit pool and per-window notes for accounts in a pooled window. */
export function CreditLines({ pool }: { readonly pool: LimitPoolWindow }) {
  const rows = pool.members.flatMap(({ account }) => {
    const parts = [
      ...(account.credit && creditAppliesToWindow(account.credit, pool.id)
        ? creditSummary(account.credit)
        : []),
      ...(account.windowNotes?.[pool.id] ? [account.windowNotes[pool.id]!] : []),
    ];
    return parts.length > 0
      ? [{ key: account.key, name: account.displayName ?? account.email, text: parts.join(" · ") }]
      : [];
  });
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums md:col-span-2">
      {rows.map(({ key, name, text }) => (
        <p key={key}>
          {rows.length > 1 && name ? (
            <span className="font-medium text-foreground">{name}: </span>
          ) : null}
          {text}
        </p>
      ))}
    </div>
  );
}
