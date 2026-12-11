import type { ModelStatRow } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultModelStatRows,
  formatModelStatCost,
  formatModelStatRange,
  indexModelStats,
  matchModelStats,
  modelStatForEffort,
  modelStatLabel,
  modelStatsKey,
  modelStatsParetoFrontier,
} from "./modelStats.ts";

const row = (
  agent: string | undefined,
  model: string,
  effort: string | undefined,
  score: number,
  costPerTaskUsd?: number,
  isDefault?: boolean,
): ModelStatRow => ({
  model,
  score,
  ...(agent === undefined ? {} : { agent }),
  ...(effort === undefined ? {} : { effort }),
  ...(costPerTaskUsd === undefined ? {} : { costPerTaskUsd }),
  ...(isDefault === undefined ? {} : { isDefault }),
});

const CODING = [
  row("Codex", "GPT-6.2 Sol", "low", 37.2, 0.33),
  row("Codex", "GPT-6.2 Sol", "medium", 45.4, 0.57),
  row("Codex", "GPT-6.2 Sol", "xhigh", 49.8, 0.9, true),
  row("Codex", "GPT-6.2 Sol", "max", 48.6, 1.22),
  row("Claude Code", "Claude Opus 5.5", "max", 58.2, 12.61, true),
  row("Claude Code", "GLM-5.3-Flash", "max", 38.9, 0.58),
  row("Codex", "GLM-5.3-Flash", "max", 27.8, 0.59),
  row("Opencode", "GLM-5.3-Flash", "max", 33.1, 0.6, true),
  row("Opencode", "GLM-5.3", "max", 40.1, 5.41, true),
  row("Muse Code", "Muse Ember 1.1", "max", 45.9, 0.08, true),
  row("Muse Code", "Muse Wonder Full", "max", 54.5, undefined, true),
  row("Grok Build", "Grok 4.7", "xhigh", 41.6, 15.35, true),
  row("Antigravity CLI", "Gemini 4 Neon", "xhigh", 58.6, 6.86, true),
];

const coding = indexModelStats(CODING);

describe("modelStatsKey", () => {
  it("reads a display name, a slug and a routed slug as the same model", () => {
    expect(modelStatsKey("GPT-6.2 Sol")).toBe("gpt 6 2 sol");
    expect(modelStatsKey("gpt-6.2-sol")).toBe("gpt 6 2 sol");
    expect(modelStatsKey("github-copilot/gpt-6.2-sol")).toBe("gpt 6 2 sol");
    expect(modelStatsKey("Claude Opus 5.5")).toBe(modelStatsKey("claude-opus-5-5-20261001"));
    expect(modelStatsKey("claude-fable-5-2[1m]")).toBe(modelStatsKey("Fable 5.2"));
  });

  it("keeps a variant and a generation apart", () => {
    expect(modelStatsKey("GLM-5.3")).not.toBe(modelStatsKey("GLM-5.3-Flash"));
    expect(modelStatsKey("GLM-5.3")).not.toBe(modelStatsKey("GLM-5.4"));
  });
});

describe("matchModelStats", () => {
  it("takes the rows measured in the model's own harness", () => {
    const match = matchModelStats(coding, {
      driver: "codex",
      names: ["GPT-6.2-Sol", "gpt-6.2-sol"],
    });
    expect(match?.rows.map((entry) => entry.effort)).toEqual(["low", "medium", "xhigh", "max"]);
    expect(match?.borrowedAgent).toBeUndefined();
    expect(
      matchModelStats(coding, { driver: "claudeAgent", names: ["glm-5.3-flash"] })?.rows,
    ).toEqual([row("Claude Code", "GLM-5.3-Flash", "max", 38.9, 0.58)]);
  });

  it("borrows the model's home harness when its own was not measured", () => {
    const opus = matchModelStats(coding, { driver: "cursor", names: ["Opus 5.5"] });
    expect(opus?.borrowedAgent).toBe("Claude Code");
    expect(opus?.rows).toHaveLength(1);
    // The harness holding the source's default row is the home one.
    expect(
      matchModelStats(coding, { driver: "cursor", names: ["GLM-5.3-Flash"] })?.borrowedAgent,
    ).toBe("Opencode");
  });

  it("tries each name and finds nothing for an unknown or neighboring model", () => {
    expect(
      matchModelStats(coding, { driver: "opencode", names: [undefined, "zai/glm-5.3"] })?.rows,
    ).toEqual([row("Opencode", "GLM-5.3", "max", 40.1, 5.41, true)]);
    expect(matchModelStats(coding, { driver: "opencode", names: ["GLM-5.4"] })).toBeUndefined();
    expect(matchModelStats(coding, { driver: "codex", names: ["GPT-6.2"] })).toBeUndefined();
  });

  it("returns every row of a metric that has no harness", () => {
    const intelligence = indexModelStats([
      row(undefined, "GPT-6.2 Sol", "low", 41, 0.18),
      row(undefined, "GPT-6.2 Sol", undefined, 57, 1.01),
    ]);
    const match = matchModelStats(intelligence, { driver: "cursor", names: ["gpt-6.2-sol"] });
    expect(match?.rows).toHaveLength(2);
    expect(match?.borrowedAgent).toBeUndefined();
  });
});

describe("modelStatForEffort", () => {
  const sol = CODING.slice(0, 4);

  it("answers only for an effort that was measured", () => {
    expect(modelStatForEffort(sol, "Extra High")?.score).toBe(49.8);
    expect(modelStatForEffort(sol, "high")).toBeUndefined();
  });

  it("uses the source's default when the model has no effort to pick", () => {
    expect(modelStatForEffort(sol, undefined)?.effort).toBe("xhigh");
    expect(modelStatForEffort([sol[0]!], undefined)?.effort).toBe("low");
  });

  it("reads a row without an effort as the highest effort on offer", () => {
    const rows = [
      row(undefined, "GPT-6.2 Sol", "xhigh", 56),
      row(undefined, "GPT-6.2 Sol", undefined, 57),
    ];
    const efforts = ["low", "medium", "high", "xhigh", "max"];
    expect(modelStatForEffort(rows, "max", efforts)?.score).toBe(57);
    expect(modelStatForEffort(rows, "xhigh", efforts)?.score).toBe(56);
    expect(modelStatForEffort(rows, "high", efforts)).toBeUndefined();
    // "xhigh" is named by a row, so the bare row is not a second answer for it.
    expect(modelStatForEffort(rows, "xhigh", ["low", "xhigh"])?.score).toBe(56);
  });
});

describe("display", () => {
  it("formats a range, a single score, a cost and a label", () => {
    expect(formatModelStatRange(CODING.slice(0, 4))).toBe("37–50");
    expect(formatModelStatRange([CODING[4]!])).toBe("58");
    expect(formatModelStatRange([])).toBeUndefined();
    expect(formatModelStatCost(0.08)).toBe("$0.08");
    expect(formatModelStatCost(15.35)).toBe("$15.35");
    expect(formatModelStatCost(132.4)).toBe("$132");
    expect(modelStatLabel(CODING[2]!)).toBe("Codex · GPT-6.2 Sol (xhigh)");
    expect(modelStatLabel(row(undefined, "Grok 4.7", undefined, 40))).toBe("Grok 4.7");
  });
});

describe("chart rows", () => {
  it("keeps one row per harness and model, the source's default first", () => {
    const defaults = defaultModelStatRows(CODING);
    expect(defaults).toHaveLength(10);
    expect(defaults.find((entry) => entry.model === "GPT-6.2 Sol")?.effort).toBe("xhigh");
    expect(
      defaultModelStatRows([row("Codex", "A", "low", 10), row("Codex", "A", "high", 30)]),
    ).toEqual([row("Codex", "A", "high", 30)]);
  });

  it("draws the frontier through rows no cheaper row matches, skipping unpriced ones", () => {
    const frontier = modelStatsParetoFrontier(defaultModelStatRows(CODING));
    expect(frontier.map((entry) => entry.model)).toEqual([
      "Muse Ember 1.1",
      "GPT-6.2 Sol",
      "Gemini 4 Neon",
    ]);
  });
});
