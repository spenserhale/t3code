import { ModelStatRow } from "@t3tools/contracts/modelStats";
import * as Schema from "effect/Schema";

const EFFORTS: ReadonlySet<string> = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
const TRAILING_PARENTHETICAL = /^(.*\S)\s*\(([^()]*)\)$/;

/**
 * "GPT-6.2 Sol (Xhigh)" is the model "GPT-6.2 Sol" at effort "xhigh". The source appends notes
 * after the effort ("Max, Default Fallback"), which are dropped with it; a parenthetical that does
 * not start with an effort ("0902", "Preview", "Non-reasoning") is part of the name.
 */
export function splitModelEffort(name: string): {
  readonly model: string;
  readonly effort?: string;
} {
  const trimmed = name.trim();
  const match = TRAILING_PARENTHETICAL.exec(trimmed);
  const effort = match?.[2]?.split(",")[0]?.trim().toLowerCase();
  return match?.[1] !== undefined && effort !== undefined && EFFORTS.has(effort)
    ? { model: match[1], effort }
    : { model: trimmed };
}

export function nonBlank(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export const finiteNumber = (value: number | null | undefined): number | undefined =>
  value !== null && value !== undefined && Number.isFinite(value) ? value : undefined;

/** Rows are sent to clients as decoded here, so one the contract rejects must not fail the reply. */
export const isModelStatRow = Schema.is(ModelStatRow);
