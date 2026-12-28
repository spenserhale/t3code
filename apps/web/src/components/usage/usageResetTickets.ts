import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";

const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1_000;

export function resetTicketExpiry(value: string | undefined): number | null {
  const expiry = value === undefined ? NaN : Date.parse(value);
  return Number.isFinite(expiry) ? expiry : null;
}

export function reportedResetTicketExpiries(
  credits: ServerProviderResetCredits | undefined,
): readonly number[] {
  if (!credits?.availableCount) return [];
  const expiries = [
    credits.nextExpiresAt,
    ...(credits.options ?? []).flatMap((option) =>
      option.availableCount > 0 ? [option.expiresAt] : [],
    ),
  ];
  return [...new Set(expiries.map(resetTicketExpiry).filter((expiry) => expiry !== null))].sort(
    (left, right) => left - right,
  );
}

export function resetTicketExpiresSoon(expiry: number, now: number): boolean {
  return expiry > now && expiry <= now + EXPIRY_WARNING_MS;
}
