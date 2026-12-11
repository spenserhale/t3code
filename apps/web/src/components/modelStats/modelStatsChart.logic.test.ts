import { describe, expect, it } from "vite-plus/test";

import {
  buildModelStatsChartData,
  costAxis,
  modelStatLabelLines,
  placeModelStatLabels,
  scoreAxis,
  type ModelStatsInstance,
} from "./modelStatsChart.logic";
import { CODING_AGENT_ROWS } from "./modelStatsFixtures";

const instance = (
  id: string,
  driver: string,
  models: ReadonlyArray<[slug: string, name: string]>,
): ModelStatsInstance => ({
  id,
  driver,
  name: id,
  color: "#000",
  models: models.map(([slug, name]) => ({ slug, name })),
});

const codex = instance("codex", "codex", [
  ["gpt-6.2-astra", "GPT-6.2 Astra"],
  ["gpt-6.2-sol", "GPT-6.2 Sol"],
]);
const claude = instance("claude", "claudeAgent", [["claude-opus-5-5", "Claude Opus 5.5"]]);
const cursor = instance("cursor", "cursor", [["opus-5.5", "Opus 5.5"]]);

describe("buildModelStatsChartData", () => {
  it("plots one point per model the user can run, with frontier and ownership", () => {
    const data = buildModelStatsChartData({
      rows: CODING_AGENT_ROWS,
      instances: [cursor, codex, claude],
    });
    // Claude Code's own row wins over Cursor borrowing it, whatever the rail order.
    expect(data.basePoints.map((point) => [point.row.model, point.ownership])).toEqual([
      ["Claude Opus 5.5", { instance: claude }],
      ["GPT-6.2 Astra", { instance: codex }],
      ["GPT-6.2 Sol", { instance: codex }],
    ]);
    expect(data.frontier.map((row) => row.model)).toEqual([
      "GPT-6.2 Sol",
      "GPT-6.2 Astra",
      "Claude Opus 5.5",
    ]);
    expect(data.linesByInstance.get("cursor")?.[0]?.borrowedAgent).toBe("Claude Code");
    expect(
      data.linesByInstance.get("codex")?.map((line) => line.rows.map((row) => row.effort)),
    ).toEqual([
      ["low", "medium", "high", "xhigh", "max"],
      ["low", "medium", "high", "xhigh", "max"],
    ]);
  });

  it("plots a model once: in a harness the user has, then at the higher score", () => {
    const rows = [
      ...CODING_AGENT_ROWS,
      { agent: "Opencode", model: "GPT-6.2 Sol", effort: "max", score: 51, costPerTaskUsd: 1.1 },
      { agent: "Pi", model: "GPT-6.2 Sol", effort: "max", score: 60, costPerTaskUsd: 1.3 },
    ];
    const sol: ReadonlyArray<[string, string]> = [["gpt-6.2-sol", "GPT-6.2 Sol"]];
    const opencode = instance("opencode", "opencode", sol);
    const plotted = (...instances: ReadonlyArray<ModelStatsInstance>) =>
      buildModelStatsChartData({ rows, instances })
        .basePoints.filter((point) => point.row.model === "GPT-6.2 Sol")
        .map((point) => [
          point.row.agent,
          point.ownership.instance.id,
          point.ownership.borrowedAgent,
        ]);
    // Pi scores highest, but the user has no Pi.
    expect(plotted(codex, opencode)).toEqual([["Opencode", "opencode", undefined]]);
    expect(plotted(codex)).toEqual([["Codex", "codex", undefined]]);
    // Cursor has no row of its own, so the harness the source treats as the model's home stands in.
    expect(plotted(instance("cursor", "cursor", sol))).toEqual([["Codex", "cursor", "Codex"]]);
    expect(plotted(instance("cursor", "cursor", sol), opencode)).toEqual([
      ["Opencode", "opencode", undefined],
    ]);
    expect(plotted(claude)).toEqual([]);
  });

  it("matches rows that name no harness", () => {
    const rows = CODING_AGENT_ROWS.map(({ agent: _agent, ...row }) => row);
    const data = buildModelStatsChartData({ rows, instances: [codex] });
    expect(data.basePoints.map((point) => `${point.row.model} ${point.row.effort}`)).toEqual([
      "GPT-6.2 Astra max",
      "GPT-6.2 Sol xhigh",
    ]);
  });

  it("keeps the axes still when a highlight adds pricier efforts", () => {
    const data = buildModelStatsChartData({
      rows: CODING_AGENT_ROWS,
      instances: [instance("claude", "claudeAgent", [["claude-fable-5-2", "Claude Fable 5.2"]])],
    });
    expect(data.axes?.cost.ticks.at(-1)).toBe(50);
  });
});

describe("axes", () => {
  it("ticks cost on the 1-2-5 series inside the data", () => {
    expect(costAxis(0.08, 15.47).ticks).toEqual([0.1, 0.2, 0.5, 1, 2, 5, 10, 20]);
    expect(costAxis(0.6, 0.7)).toEqual({ lo: 0.5, hi: 1, ticks: [0.5, 1] });
  });

  it("pads the score to multiples of 5", () => {
    expect(scoreAxis(29.6, 58.6).ticks).toEqual([25, 30, 35, 40, 45, 50, 55, 60, 65]);
  });
});

describe("labels", () => {
  it("splits a long label at its separator", () => {
    expect(modelStatLabelLines("Codex · GPT-6.2 Sol (xhigh)")).toEqual([
      "Codex",
      "GPT-6.2 Sol (xhigh)",
    ]);
    expect(modelStatLabelLines("Grok 4.7")).toEqual(["Grok 4.7"]);
  });

  it("moves a label off its neighbours and drops one with no room", () => {
    const bounds = { x0: 0, y0: 0, x1: 200, y1: 100 };
    const points = [
      { key: "a", x: 50, y: 50 },
      { key: "b", x: 56, y: 50 },
      { key: "c", x: 199, y: 99 },
    ];
    const placed = placeModelStatLabels(
      points.map((point) => ({ ...point, lines: ["label"] })),
      points,
      bounds,
    );
    // "a" would cover "b" on its right, and "c" sits in the corner.
    expect(placed.map((label) => [label.key, label.anchor])).toEqual([
      ["a", "end"],
      ["b", "start"],
      ["c", "end"],
    ]);
    const crowded = placeModelStatLabels(
      [{ key: "a", x: 10, y: 5, lines: ["a label far too long for this box"] }],
      [],
      { x0: 0, y0: 0, x1: 60, y1: 10 },
    );
    expect(crowded).toEqual([]);
  });
});
