import { effortChoices, selectedEffort } from "@t3tools/client-runtime/effort-slider";
import type { ModelStatRow, ModelStatsMetric } from "@t3tools/contracts/modelStats";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import {
  formatModelStatRange,
  formatModelStatScore,
  indexModelStats,
  matchModelStats,
  modelStatForEffort,
  type ModelStatsMatch,
} from "@t3tools/shared/modelStats";

export interface ModelStatDisplay {
  /** "37–50", "48", or "~58" when the numbers were measured in another harness. */
  readonly text: string;
  readonly metric: ModelStatsMetric;
  readonly borrowedAgent: string | undefined;
}

export interface ModelStatModel {
  readonly driver: string;
  readonly slug: string;
  readonly name: string;
  readonly aliases?: ReadonlyArray<string> | undefined;
}

export interface ModelPickerStats {
  readonly metric: ModelStatsMetric;
  readonly match: (model: ModelStatModel) => ModelStatsMatch | undefined;
}

const statsByRows = new WeakMap<
  ReadonlyArray<ModelStatRow>,
  Partial<Record<ModelStatsMetric, ModelPickerStats>>
>();

/** One index per snapshot and metric, and one match per model, however often rows render. */
export function modelPickerStats(
  rows: ReadonlyArray<ModelStatRow>,
  metric: ModelStatsMetric,
): ModelPickerStats {
  const byMetric = statsByRows.get(rows) ?? {};
  const cached = byMetric[metric];
  if (cached) return cached;
  const index = indexModelStats(rows);
  const matches = new Map<string, ModelStatsMatch | null>();
  const stats: ModelPickerStats = {
    metric,
    match: (model) => {
      const names = [model.name, model.slug, ...(model.aliases ?? [])];
      const key = [model.driver, ...names].join("\n");
      let found = matches.get(key);
      if (found === undefined) {
        found = matchModelStats(index, { driver: model.driver, names }) ?? null;
        matches.set(key, found);
      }
      return found ?? undefined;
    },
  };
  statsByRows.set(rows, { ...byMetric, [metric]: stats });
  return stats;
}

function display(stats: ModelPickerStats, match: ModelStatsMatch, text: string): ModelStatDisplay {
  return {
    text: match.borrowedAgent === undefined ? text : `~${text}`,
    metric: stats.metric,
    borrowedAgent: match.borrowedAgent,
  };
}

export function modelStatRangeDisplay(
  stats: ModelPickerStats,
  model: ModelStatModel,
): ModelStatDisplay | null {
  const match = stats.match(model);
  const text = match && formatModelStatRange(match.rows);
  return match && text ? display(stats, match, text) : null;
}

/** Null for an effort nobody measured: no dash, no zero. */
export function modelStatEffortDisplay(
  stats: ModelPickerStats,
  model: ModelStatModel,
  effort: string | null | undefined,
  efforts: ReadonlyArray<string>,
): ModelStatDisplay | null {
  if (!effort) return null;
  const match = stats.match(model);
  const row = match && modelStatForEffort(match.rows, effort, efforts);
  return match && row ? display(stats, match, formatModelStatScore(row.score)) : null;
}

/** A favorite or a slider stop fixes the effort, so it shows that score, else the range. */
export function modelStatPickDisplay(
  stats: ModelPickerStats,
  model: ModelStatModel,
  effort: string | null | undefined,
  efforts: ReadonlyArray<string>,
): ModelStatDisplay | null {
  return (
    modelStatEffortDisplay(stats, model, effort, efforts) ?? modelStatRangeDisplay(stats, model)
  );
}

export function modelStatEfforts(
  model: Pick<ServerProviderModel, "capabilities"> | undefined,
): ReadonlyArray<string> {
  return effortChoices(model)?.choices.map((choice) => choice.id) ?? [];
}

/** The level a favorite opens at, from the label its row shows, else the model's default. */
export function modelStatPickEffort(
  model: Pick<ServerProviderModel, "capabilities"> | undefined,
  effortLabel: string | null | undefined,
): string | undefined {
  const levels = effortChoices(model);
  if (!levels) return undefined;
  if (!effortLabel) return selectedEffort(model, undefined)?.value;
  return levels.choices.find((choice) => choice.label === effortLabel)?.id ?? effortLabel;
}
