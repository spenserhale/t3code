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
  it("plots each harness's default row, frontier and ownership", () => {
    const data = buildModelStatsChartData({
      rows: CODING_AGENT_ROWS,
      metric: "codingAgent",
      instances: [cursor, codex, claude],
    });
    // 12 harness-model pairs; Muse Wonder Full has no cost.
    expect(data.basePoints).toHaveLength(11);
    expect(data.frontier.map((row) => row.model)).toEqual([
      "Muse Ember 1.1",
      "GPT-6.2 Sol",
      "GPT-6.2 Astra",
      "Gemini 4 Neon",
    ]);
    const owner = (model: string) =>
      data.ownerByRow.get(data.basePoints.find((row) => row.model === model)!);
    // Claude Code's own row wins over Cursor borrowing it, whatever the rail order.
    expect(owner("Claude Opus 5.5")).toEqual({ instance: claude });
    expect(owner("GPT-6.2 Sol")).toEqual({ instance: codex });
    expect(owner("Grok 4.7")).toBeUndefined();
    expect(data.linesByInstance.get("cursor")?.[0]?.borrowedAgent).toBe("Claude Code");
    expect(
      data.linesByInstance.get("codex")?.map((line) => line.rows.map((row) => row.effort)),
    ).toEqual([
      ["low", "medium", "high", "xhigh", "max"],
      ["low", "medium", "high", "xhigh", "max"],
    ]);
  });

  it("leaves a side study off the chart unless the user can run the model", () => {
    const study = [
      { agent: "Codex", model: "GLM-5.3-Flash", effort: "max", score: 27.8, costPerTaskUsd: 0.59 },
      { agent: "Pi", model: "GLM-5.3-Flash", effort: "max", score: 31, costPerTaskUsd: 0.6 },
    ];
    const plotted = (instances: ReadonlyArray<ModelStatsInstance>) =>
      buildModelStatsChartData({
        rows: [...CODING_AGENT_ROWS, ...study],
        metric: "codingAgent",
        instances,
      }).basePoints.filter((row) => row.model === "GLM-5.3-Flash");
    expect(plotted([codex])).toEqual([]);
    expect(
      plotted([instance("codex", "codex", [["glm-5.3-flash", "GLM-5.3-Flash"]])]).map(
        (row) => row.agent,
      ),
    ).toEqual(["Codex"]);
  });

  it("plots only the user's models for the intelligence index", () => {
    const rows = CODING_AGENT_ROWS.map(({ agent: _agent, ...row }) => row);
    const data = buildModelStatsChartData({ rows, metric: "intelligence", instances: [codex] });
    expect(data.basePoints.map((row) => `${row.model} ${row.effort}`)).toEqual([
      "GPT-6.2 Astra max",
      "GPT-6.2 Sol xhigh",
    ]);
  });

  it("keeps the axes still when a highlight adds pricier efforts", () => {
    const data = buildModelStatsChartData({
      rows: CODING_AGENT_ROWS,
      metric: "codingAgent",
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
