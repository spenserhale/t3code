import { mSource, msg, part, plural } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** This close is a wait rather than a day: "tomorrow" at 11:30 PM for 12:15 AM understates it. */
const SHORT_WAIT = 6 * HOUR;

/** Days between two instants by their calendar dates here, so a 23- or 25-hour day is still one. */
function calendarDays(from: number, to: number): number {
  const start = new Date(from);
  const end = new Date(to);
  return (
    (Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()) -
      Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) /
    (24 * HOUR)
  );
}

/**
 * `Runs out in ~3h`, `Runs out tomorrow` or `Runs out in ~2 days`: when a window due to run out
 * `inMs` from `now` is expected to.
 */
export function formatRunOut(
  inMs: number,
  now: number,
  resolve: MessageResolver = mSource,
): string {
  const days = calendarDays(now, now + inMs);
  if (days > 0 && inMs >= SHORT_WAIT) {
    return resolve(
      msg`Runs out ${plural({ days }, { "=1": "tomorrow", other: part`in ~${{ days }} days` })}`,
    );
  }
  const hours = inMs < HOUR ? 0 : Math.min(23, Math.round(inMs / HOUR));
  if (hours > 0) return resolve(msg`Runs out in ~${{ hours }}h`);
  // Under a minute reads as a minute, as every countdown on this card does.
  return resolve(msg`Runs out in ~${{ minutes: Math.max(1, Math.floor(inMs / MINUTE)) }}m`);
}
