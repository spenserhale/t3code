import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * `codingAgent` scores a model inside one harness; `intelligence` scores the model alone, so its
 * rows carry no `agent`. The two scales are not comparable.
 */
export const ModelStatsMetric = Schema.Literals(["codingAgent", "intelligence"]);
export type ModelStatsMetric = typeof ModelStatsMetric.Type;

export const ModelStatRow = Schema.Struct({
  /** Harness the benchmark ran in, as the source prints it ("Claude Code"). */
  agent: Schema.optional(TrimmedNonEmptyString),
  /** Model name without its effort ("GPT-6.2 Sol"). */
  model: TrimmedNonEmptyString,
  /** The source's slug for the model without its effort, when it has one. */
  modelSlug: Schema.optional(TrimmedNonEmptyString),
  /** Lab that made the model ("OpenAI"). */
  creator: Schema.optional(TrimmedNonEmptyString),
  /** Lowercase reasoning effort ("low", "xhigh"). Absent when the source row names none. */
  effort: Schema.optional(TrimmedNonEmptyString),
  /** 0 to 100. */
  score: Schema.Number,
  costPerTaskUsd: Schema.optional(Schema.Number),
  /** The effort the source shows for this model when it shows only one. */
  isDefault: Schema.optional(Schema.Boolean),
});
export type ModelStatRow = typeof ModelStatRow.Type;

/** A failed refresh keeps the rows of the last good one, so `rows` can be older than the status. */
export const ModelStatsSource = Schema.Struct({
  status: Schema.Literals(["ok", "missingKey", "failed"]),
  /** When `rows` were read. */
  fetchedAt: Schema.optional(IsoDateTime),
  rows: Schema.Array(ModelStatRow),
});
export type ModelStatsSource = typeof ModelStatsSource.Type;

export const ModelStatsSnapshot = Schema.Struct({
  codingAgent: ModelStatsSource,
  intelligence: ModelStatsSource,
});
export type ModelStatsSnapshot = typeof ModelStatsSnapshot.Type;

export const ModelStatsInput = Schema.Struct({});
export type ModelStatsInput = typeof ModelStatsInput.Type;
