import type { ModelStatRow } from "@t3tools/contracts/modelStats";
import {
  indexModelStats,
  matchModelStats,
  modelStatsEffortKey,
  modelStatsKey,
  modelStatsParetoFrontier,
} from "@t3tools/shared/modelStats";

export interface ModelStatsInstanceModel {
  readonly name: string;
  readonly slug: string;
  readonly aliases?: ReadonlyArray<string> | undefined;
}

/** One provider instance from the rail, reduced to what the chart needs. */
export interface ModelStatsInstance {
  readonly id: string;
  readonly driver: string;
  readonly name: string;
  readonly color: string;
  readonly models: ReadonlyArray<ModelStatsInstanceModel>;
}

export interface ModelStatsOwnership {
  readonly instance: ModelStatsInstance;
  /** Set when the numbers were measured in another harness than the instance's own. */
  readonly borrowedAgent?: string | undefined;
}

export type PricedModelStatRow = ModelStatRow & { readonly costPerTaskUsd: number };

/** One model of one instance: every priced effort, lowest effort first. */
export interface ModelStatsLine {
  readonly key: string;
  readonly rows: ReadonlyArray<PricedModelStatRow>;
  readonly borrowedAgent?: string | undefined;
}

export interface ModelStatsAxis {
  readonly lo: number;
  readonly hi: number;
  readonly ticks: ReadonlyArray<number>;
}

export interface ModelStatsPoint {
  readonly row: PricedModelStatRow;
  readonly ownership: ModelStatsOwnership;
}

export interface ModelStatsChartData {
  /** One point per model the user can run, whichever of their providers offers it. */
  readonly basePoints: ReadonlyArray<ModelStatsPoint>;
  readonly frontier: ReadonlyArray<PricedModelStatRow>;
  readonly linesByInstance: ReadonlyMap<string, ReadonlyArray<ModelStatsLine>>;
  /** Null when nothing is priced. Covers every effort, so a highlight never rescales the axes. */
  readonly axes: { readonly cost: ModelStatsAxis; readonly score: ModelStatsAxis } | null;
}

const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** A row without an effort is the model at its top effort, so it sorts last. */
function effortRank(row: ModelStatRow): number {
  if (row.effort === undefined) return EFFORT_ORDER.length;
  const rank = EFFORT_ORDER.indexOf(modelStatsEffortKey(row.effort));
  return rank === -1 ? EFFORT_ORDER.length - 0.5 : rank;
}

export function hasModelStatCost(row: ModelStatRow): row is PricedModelStatRow {
  return row.costPerTaskUsd !== undefined && row.costPerTaskUsd > 0;
}

export function modelStatPointKey(row: ModelStatRow): string {
  return `${row.agent ?? ""}\n${row.model}\n${row.effort ?? ""}`;
}

/** The row a model is plotted at: the source's default effort, else its best score. */
export function modelStatHeadRow<Row extends ModelStatRow>(
  rows: ReadonlyArray<Row>,
): Row | undefined {
  return (
    rows.find((row) => row.isDefault) ??
    rows.reduce<Row | undefined>(
      (best, row) => (best === undefined || row.score > best.score ? row : best),
      undefined,
    )
  );
}

export function buildModelStatsChartData(input: {
  readonly rows: ReadonlyArray<ModelStatRow>;
  readonly instances: ReadonlyArray<ModelStatsInstance>;
}): ModelStatsChartData {
  const index = indexModelStats(input.rows);
  const pointByModel = new Map<string, ModelStatsPoint>();
  const linesByInstance = new Map<string, ReadonlyArray<ModelStatsLine>>();

  for (const instance of input.instances) {
    const lines: Array<ModelStatsLine> = [];
    const seen = new Set<ModelStatRow>();
    for (const model of instance.models) {
      const match = matchModelStats(index, {
        driver: instance.driver,
        names: [model.name, model.slug, ...(model.aliases ?? [])],
      });
      if (!match || match.rows.some((row) => seen.has(row))) continue;
      for (const row of match.rows) seen.add(row);
      const priced = match.rows
        .filter(hasModelStatCost)
        .toSorted((a, b) => effortRank(a) - effortRank(b));
      const first = priced[0];
      const head = modelStatHeadRow(priced);
      if (first === undefined || head === undefined) continue;
      const borrowed = match.borrowedAgent !== undefined;
      lines.push({
        key: `${instance.id}\n${modelStatPointKey(first)}`,
        rows: priced,
        ...(borrowed ? { borrowedAgent: match.borrowedAgent } : {}),
      });

      // A model several harnesses run is plotted once: measured in a harness the user has before a
      // borrowed one, then at the higher score. The first provider in the rail keeps a tie.
      const modelKey = modelStatsKey(head.model);
      const current = pointByModel.get(modelKey);
      const currentBorrowed = current?.ownership.borrowedAgent !== undefined;
      if (
        current === undefined ||
        (currentBorrowed && !borrowed) ||
        (currentBorrowed === borrowed && head.score > current.row.score)
      ) {
        pointByModel.set(modelKey, {
          row: head,
          ownership: borrowed ? { instance, borrowedAgent: match.borrowedAgent } : { instance },
        });
      }
    }
    linesByInstance.set(instance.id, lines);
  }

  const basePoints = [...pointByModel.values()];
  const plotted = [
    ...basePoints.map((point) => point.row),
    ...[...linesByInstance.values()].flat().flatMap((line) => line.rows),
  ];

  return {
    basePoints,
    frontier: modelStatsParetoFrontier(basePoints.map((point) => point.row)).filter(
      hasModelStatCost,
    ),
    linesByInstance,
    axes: plotted.length === 0 ? null : modelStatsAxes(plotted),
  };
}

/** Both views replace a highlighted model's default point with its measured efforts. */
export function modelStatsVisiblePoints(
  data: ModelStatsChartData,
  highlight: ModelStatsInstance | null,
) {
  if (highlight === null) return { lines: [], basePoints: data.basePoints, linePoints: [] };
  const lines = data.linesByInstance.get(highlight.id) ?? [];
  const linePoints = lines.flatMap((line) =>
    line.rows.map((row) => ({
      row,
      ownership: { instance: highlight, borrowedAgent: line.borrowedAgent },
    })),
  );
  const highlightedRows = new Set(linePoints.map((point) => point.row));
  return {
    lines,
    basePoints: data.basePoints.filter((point) => !highlightedRows.has(point.row)),
    linePoints,
  };
}

function modelStatsAxes(rows: ReadonlyArray<PricedModelStatRow>) {
  const costs = rows.map((row) => row.costPerTaskUsd);
  const scores = rows.map((row) => row.score);
  return {
    cost: costAxis(Math.min(...costs), Math.max(...costs)),
    score: scoreAxis(Math.min(...scores), Math.max(...scores)),
  };
}

const clean = (value: number) => Number(value.toPrecision(6));

/** 1-2-5 values from just below `min` to just above `max`, ascending. */
function costSeries(min: number, max: number): Array<number> {
  const values: Array<number> = [];
  for (
    let exponent = Math.floor(Math.log10(min)) - 1;
    exponent <= Math.ceil(Math.log10(max)) + 1;
    exponent += 1
  ) {
    for (const mantissa of [1, 2, 5]) values.push(clean(mantissa * 10 ** exponent));
  }
  return values;
}

/** Log scale in USD with 1-2-5 ticks; widens to the neighbouring ticks when too few fall inside. */
export function costAxis(min: number, max: number): ModelStatsAxis {
  const series = costSeries(min, max);
  const lo = min / 1.3;
  const hi = max * 1.3;
  const inside = series.filter((value) => value >= lo && value <= hi);
  if (inside.length >= 2) return { lo, hi, ticks: inside };
  const below = series.findLast((value) => value <= min) ?? lo;
  const above = series.find((value) => value >= max && value > below) ?? hi;
  return {
    lo: below,
    hi: above,
    ticks: series.filter((value) => value >= below && value <= above),
  };
}

/** Linear 0–100 scale padded to the next multiples of 5, a tick every 5. */
export function scoreAxis(min: number, max: number): ModelStatsAxis {
  const lo = Math.max(0, Math.floor((min - 2) / 5) * 5);
  const hi = Math.max(lo + 5, Math.min(100, Math.ceil((max + 2) / 5) * 5));
  const ticks: Array<number> = [];
  for (let tick = lo; tick <= hi; tick += 5) ticks.push(tick);
  return { lo, hi, ticks };
}

export function formatCostTick(usd: number): string {
  return `$${clean(usd)}`;
}

export interface ModelStatsPlotArea {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export function modelStatsScales(
  axes: NonNullable<ModelStatsChartData["axes"]>,
  plot: ModelStatsPlotArea,
) {
  const logLo = Math.log(axes.cost.lo);
  const logSpan = Math.log(axes.cost.hi) - logLo || 1;
  const scoreSpan = axes.score.hi - axes.score.lo || 1;
  return {
    x: (usd: number) => plot.left + ((Math.log(usd) - logLo) / logSpan) * (plot.right - plot.left),
    y: (score: number) =>
      plot.bottom - ((score - axes.score.lo) / scoreSpan) * (plot.bottom - plot.top),
  };
}

/** Splits a long label at its " · " separator, else at the space nearest the middle. */
export function modelStatLabelLines(text: string, maxLength = 20): ReadonlyArray<string> {
  if (text.length <= maxLength) return [text];
  const separator = text.indexOf(" · ");
  if (separator > 0) return [text.slice(0, separator), text.slice(separator + 3)];
  let split = -1;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== " ") continue;
    if (split === -1 || Math.abs(index - text.length / 2) < Math.abs(split - text.length / 2)) {
      split = index;
    }
  }
  return split === -1 ? [text] : [text.slice(0, split), text.slice(split + 1)];
}

export interface LabelRequest {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly lines: ReadonlyArray<string>;
}

export interface PlacedLabel {
  readonly key: string;
  readonly lines: ReadonlyArray<string>;
  readonly anchor: "start" | "middle" | "end";
  readonly x: number;
  /** Baseline of the first line. */
  readonly y: number;
}

interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export const LABEL_FONT_SIZE = 10;
export const LABEL_LINE_HEIGHT = 11;
// Text is not measured: an average glyph of the UI font at this size.
const CHAR_WIDTH = LABEL_FONT_SIZE * 0.58;
const GAP = 6;
const POINT_RADIUS = 5;

const CANDIDATES = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: -1 },
  { dx: 0, dy: 1 },
  { dx: 1, dy: -1 },
  { dx: 1, dy: 1 },
  { dx: -1, dy: -1 },
  { dx: -1, dy: 1 },
] as const;

/**
 * Greedy placement in request order: each label takes the first spot around its point that stays
 * inside `bounds` and clears every point and every label placed before it, or is left out.
 */
export function placeModelStatLabels(
  requests: ReadonlyArray<LabelRequest>,
  points: ReadonlyArray<{ readonly key: string; readonly x: number; readonly y: number }>,
  bounds: Box,
): Array<PlacedLabel> {
  const placed: Array<PlacedLabel> = [];
  const taken: Array<Box> = [];
  for (const request of requests) {
    const width = Math.max(...request.lines.map((line) => line.length)) * CHAR_WIDTH;
    const height = request.lines.length * LABEL_LINE_HEIGHT;
    for (const { dx, dy } of CANDIDATES) {
      const gap = dx !== 0 && dy !== 0 ? GAP * 0.6 : GAP;
      const x0 =
        dx > 0 ? request.x + gap : dx < 0 ? request.x - gap - width : request.x - width / 2;
      const y0 =
        dy > 0 ? request.y + gap : dy < 0 ? request.y - gap - height : request.y - height / 2;
      const box = { x0, y0, x1: x0 + width, y1: y0 + height };
      if (box.x0 < bounds.x0 || box.x1 > bounds.x1 || box.y0 < bounds.y0 || box.y1 > bounds.y1) {
        continue;
      }
      if (taken.some((other) => overlaps(box, other))) continue;
      const hitsPoint = points.some(
        (point) =>
          point.key !== request.key &&
          overlaps(box, {
            x0: point.x - POINT_RADIUS,
            y0: point.y - POINT_RADIUS,
            x1: point.x + POINT_RADIUS,
            y1: point.y + POINT_RADIUS,
          }),
      );
      if (hitsPoint) continue;
      taken.push(box);
      placed.push({
        key: request.key,
        lines: request.lines,
        anchor: dx > 0 ? "start" : dx < 0 ? "end" : "middle",
        x: dx > 0 ? box.x0 : dx < 0 ? box.x1 : request.x,
        y: box.y0 + LABEL_FONT_SIZE * 0.8,
      });
      break;
    }
  }
  return placed;
}
