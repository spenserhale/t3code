import type { ModelStatRow } from "@t3tools/contracts";

/** Normalized harness names a benchmark source uses for each provider driver. */
const AGENT_KEYS_BY_DRIVER: Readonly<Record<string, ReadonlyArray<string>>> = {
  codex: ["codex"],
  claudeAgent: ["claude code"],
  antigravity: ["antigravity cli", "antigravity"],
  opencode: ["opencode"],
  muse: ["muse code"],
  grok: ["grok build", "grok cli"],
  cursor: ["cursor", "cursor cli", "cursor agent"],
  kiro: ["kiro", "kiro cli"],
  pi: ["pi"],
  fx: ["fx"],
};

const EFFORT_RANK: Readonly<Record<string, number>> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
};

const EFFORT_ALIASES: Readonly<Record<string, string>> = {
  off: "none",
  med: "medium",
  extrahigh: "xhigh",
  veryhigh: "xhigh",
  maximum: "max",
};

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Names match only when equal after this, never by prefix: "GLM-5.3" must not pick up the numbers
 * of "GLM-5.3-Flash" or of another generation. A missing number is better than a wrong one.
 */
export function modelStatsKey(name: string): string {
  return words(name.slice(name.lastIndexOf("/") + 1).replace(/\[[^\]]*\]/g, " "))
    .replace(/ 20\d{2} ?\d{2} ?\d{2}$/, "")
    .replace(/^(?:anthropic|openai|google|xai|meta|claude) /, "");
}

export function modelStatsEffortKey(effort: string): string {
  const key = effort.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return EFFORT_ALIASES[key] ?? key;
}

export interface ModelStatsIndex {
  readonly byModel: ReadonlyMap<string, ReadonlyArray<ModelStatRow>>;
}

export function indexModelStats(rows: ReadonlyArray<ModelStatRow>): ModelStatsIndex {
  const byModel = new Map<string, Array<ModelStatRow>>();
  for (const row of rows) {
    const keys = new Set([modelStatsKey(row.model)]);
    if (row.modelSlug !== undefined) keys.add(modelStatsKey(row.modelSlug));
    for (const key of keys) {
      if (key === "") continue;
      const bucket = byModel.get(key);
      if (bucket) bucket.push(row);
      else byModel.set(key, [row]);
    }
  }
  return { byModel };
}

export interface ModelStatsModel {
  /** Provider driver kind ("codex", "claudeAgent"). */
  readonly driver: string;
  /** Every name the model goes by: display name, slug, aliases. The first that matches wins. */
  readonly names: ReadonlyArray<string | undefined>;
}

export interface ModelStatsMatch {
  /** One harness's rows for the model, one per measured effort. */
  readonly rows: ReadonlyArray<ModelStatRow>;
  /** Set when no row was measured in the model's own harness, so another harness's rows stand in. */
  readonly borrowedAgent?: string;
}

export function matchModelStats(
  index: ModelStatsIndex,
  model: ModelStatsModel,
): ModelStatsMatch | undefined {
  let found: ReadonlyArray<ModelStatRow> | undefined;
  for (const name of model.names) {
    if (name === undefined) continue;
    found = index.byModel.get(modelStatsKey(name));
    if (found) break;
  }
  if (!found) return undefined;

  const measuredInHarness = found.filter((row) => row.agent !== undefined);
  if (measuredInHarness.length === 0) return { rows: found };

  const ownAgents = AGENT_KEYS_BY_DRIVER[model.driver] ?? [];
  const own = measuredInHarness.filter((row) => ownAgents.includes(words(row.agent ?? "")));
  if (own.length > 0) return { rows: own };

  const byAgent = new Map<string, Array<ModelStatRow>>();
  for (const row of measuredInHarness) {
    const agent = row.agent ?? "";
    const bucket = byAgent.get(agent);
    if (bucket) bucket.push(row);
    else byAgent.set(agent, [row]);
  }
  // The harness the source treats as the model's home: its default row, then its most efforts.
  const [borrowedAgent, rows] = [...byAgent.entries()].sort(
    ([agentA, a], [agentB, b]) =>
      Number(b.some((row) => row.isDefault)) - Number(a.some((row) => row.isDefault)) ||
      b.length - a.length ||
      agentA.localeCompare(agentB),
  )[0]!;
  return { rows, borrowedAgent };
}

const hasEffort = (row: ModelStatRow, effort: string) =>
  row.effort !== undefined && modelStatsEffortKey(row.effort) === effort;

/**
 * The row for one effort of a matched model. `efforts` are the efforts the model offers here.
 *
 * A source row without an effort is the model at its top effort (sources drop the suffix there), so
 * it answers only for the highest effort on offer, and only when no row names that effort.
 */
export function modelStatForEffort(
  rows: ReadonlyArray<ModelStatRow>,
  effort: string | undefined,
  efforts: ReadonlyArray<string> = [],
): ModelStatRow | undefined {
  const unlabeled = rows.find((row) => row.effort === undefined);
  if (effort === undefined) {
    return rows.length === 1 ? rows[0] : (rows.find((row) => row.isDefault) ?? unlabeled);
  }
  const wanted = modelStatsEffortKey(effort);
  const labeled = rows.find((row) => hasEffort(row, wanted));
  if (labeled || !unlabeled) return labeled;
  const rank = (value: string) => EFFORT_RANK[modelStatsEffortKey(value)] ?? -1;
  const top = Math.max(rank(wanted), ...efforts.map(rank));
  return rank(wanted) === top ? unlabeled : undefined;
}

export function modelStatRange(
  rows: ReadonlyArray<ModelStatRow>,
): { readonly min: number; readonly max: number } | undefined {
  if (rows.length === 0) return undefined;
  const scores = rows.map((row) => row.score);
  return { min: Math.min(...scores), max: Math.max(...scores) };
}

export function formatModelStatScore(score: number): string {
  return String(Math.round(score));
}

/** "37–50", or one number when the efforts round to the same score. */
export function formatModelStatRange(rows: ReadonlyArray<ModelStatRow>): string | undefined {
  const range = modelStatRange(rows);
  if (!range) return undefined;
  const min = formatModelStatScore(range.min);
  const max = formatModelStatScore(range.max);
  return min === max ? max : `${min}–${max}`;
}

export function formatModelStatCost(usd: number): string {
  return usd < 100 ? `$${usd.toFixed(2)}` : `$${Math.round(usd)}`;
}

/** "Codex · GPT-6.2 Sol (xhigh)". Product, model and effort names stay as the source prints them. */
export function modelStatLabel(row: ModelStatRow): string {
  const model = row.effort === undefined ? row.model : `${row.model} (${row.effort})`;
  return row.agent === undefined ? model : `${row.agent} · ${model}`;
}

/** One row per harness and model: the source's default effort, else the best-scoring one. */
export function defaultModelStatRows(rows: ReadonlyArray<ModelStatRow>): Array<ModelStatRow> {
  const picked = new Map<string, ModelStatRow>();
  for (const row of rows) {
    const key = `${words(row.agent ?? "")}\n${modelStatsKey(row.model)}`;
    const current = picked.get(key);
    const better =
      !current || (!current.isDefault && (row.isDefault === true || row.score > current.score));
    if (better) picked.set(key, row);
  }
  return [...picked.values()];
}

/**
 * The rows nothing beats on both axes, cheapest first: each scores higher than every cheaper row.
 * Rows without a cost are left out.
 */
export function modelStatsParetoFrontier(rows: ReadonlyArray<ModelStatRow>): Array<ModelStatRow> {
  const priced = rows
    .filter((row) => row.costPerTaskUsd !== undefined)
    .sort((a, b) => (a.costPerTaskUsd ?? 0) - (b.costPerTaskUsd ?? 0) || b.score - a.score);
  const frontier: Array<ModelStatRow> = [];
  for (const row of priced) {
    const last = frontier.at(-1);
    if (!last || row.score > last.score) frontier.push(row);
  }
  return frontier;
}
