import type { ModelStatRow } from "@t3tools/contracts/modelStats";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import {
  modelPickerStats,
  modelStatEffortDisplay,
  modelStatEfforts,
  modelStatPickDisplay,
  modelStatPickEffort,
  modelStatRangeDisplay,
} from "./modelPickerStats";

const row = (
  agent: string | undefined,
  model: string,
  effort: string,
  score: number,
  isDefault?: boolean,
): ModelStatRow => ({
  model,
  effort,
  score,
  ...(agent === undefined ? {} : { agent }),
  ...(isDefault ? { isDefault } : {}),
});

const CODING = [
  row("Codex", "GPT-6.2 Sol", "low", 37.2),
  row("Codex", "GPT-6.2 Sol", "medium", 45.4),
  row("Codex", "GPT-6.2 Sol", "high", 47.5),
  row("Codex", "GPT-6.2 Sol", "xhigh", 49.8, true),
  row("Codex", "GPT-6.2 Sol", "max", 48.6),
  row("Codex", "GPT-6.2 Astra", "low", 35.6),
  row("Codex", "GPT-6.2 Astra", "medium", 49.1),
  row("Codex", "GPT-6.2 Astra", "high", 52.3),
  row("Codex", "GPT-6.2 Astra", "xhigh", 53.1),
  row("Codex", "GPT-6.2 Astra", "max", 53.5, true),
  row("Claude Code", "Claude Fable 5.2", "low", 48.0),
  row("Claude Code", "Claude Fable 5.2", "medium", 53.0),
  row("Claude Code", "Claude Fable 5.2", "high", 58.2),
  row("Claude Code", "Claude Fable 5.2", "xhigh", 58.5, true),
  row("Claude Code", "Claude Fable 5.2", "max", 55.7),
  row("Claude Code", "Claude Opus 5.5", "max", 58.2, true),
  row("Claude Code", "Claude Haiku 5.5", "max", 29.6, true),
  row("Opencode", "GLM-5.3", "max", 40.1, true),
];

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const withEfforts = (slug: string, name: string, defaultEffort: string): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  capabilities: createModelCapabilities({
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        options: EFFORTS.map((id) => ({
          id,
          label: id === "xhigh" ? "Extra High" : id[0]!.toUpperCase() + id.slice(1),
          ...(id === defaultEffort ? { isDefault: true } : {}),
        })),
      },
    ],
  }),
});

const sol = { driver: "codex", slug: "gpt-6.2-sol", name: "GPT-6.2 Sol" };
const solModel = withEfforts(sol.slug, sol.name, "xhigh");
const coding = modelPickerStats(CODING, "codingAgent");

describe("modelPickerStats", () => {
  it("shows a model's range across its five efforts", () => {
    expect(modelStatRangeDisplay(coding, sol)).toEqual({
      text: "37–50",
      metric: "codingAgent",
      borrowedAgent: undefined,
    });
    expect(
      modelStatRangeDisplay(coding, { driver: "codex", slug: "gpt-6.2-astra", name: "Astra" })
        ?.text,
    ).toBe("36–54");
  });

  it("shows one score where a favorite fixes the effort, falling back to the range", () => {
    const efforts = modelStatEfforts(solModel);
    expect(efforts).toEqual(EFFORTS);
    expect(modelStatPickEffort(solModel, "Extra High")).toBe("xhigh");
    expect(
      modelStatPickDisplay(coding, sol, modelStatPickEffort(solModel, "High"), efforts)?.text,
    ).toBe("48");
    // A favorite without a saved effort opens at the model's default.
    expect(
      modelStatPickDisplay(coding, sol, modelStatPickEffort(solModel, null), efforts)?.text,
    ).toBe("50");
    // Opus was measured only at max, so its default (high) finds no row and the range stands in.
    const opusModel = withEfforts("claude-opus-5-5", "Claude Opus 5.5", "high");
    const opus = { driver: "claudeAgent", slug: opusModel.slug, name: opusModel.name };
    expect(modelStatEffortDisplay(coding, opus, "high", EFFORTS)).toBeNull();
    expect(
      modelStatPickDisplay(coding, opus, modelStatPickEffort(opusModel, null), EFFORTS)?.text,
    ).toBe("58");
    // A model without an effort control has no level to fix.
    const glm = { driver: "opencode", slug: "zai/glm-5.3", name: "GLM-5.3" };
    expect(modelStatPickEffort(undefined, null)).toBeUndefined();
    expect(modelStatPickDisplay(coding, glm, undefined, [])?.text).toBe("40");
  });

  it("marks numbers measured in another harness", () => {
    const opusInCursor = modelStatRangeDisplay(coding, {
      driver: "cursor",
      slug: "claude-opus-5-5",
      name: "Opus 5.5",
    });
    expect(opusInCursor).toEqual({
      text: "~58",
      metric: "codingAgent",
      borrowedAgent: "Claude Code",
    });
  });

  it("shows nothing for a model the source never measured", () => {
    const unknown = { driver: "codex", slug: "gpt-6.2-luna", name: "GPT-6.2 Luna" };
    expect(modelStatRangeDisplay(coding, unknown)).toBeNull();
    expect(modelStatPickDisplay(coding, unknown, "high", EFFORTS)).toBeNull();
  });

  it("reads the rows of the metric it was built for", () => {
    const intelligenceRows = [
      { model: "GPT-6.2 Sol", effort: "low", score: 41 },
      { model: "GPT-6.2 Sol", score: 57.4 },
    ];
    const intelligence = modelPickerStats(intelligenceRows, "intelligence");
    expect(modelPickerStats(intelligenceRows, "intelligence")).toBe(intelligence);
    expect(modelStatRangeDisplay(intelligence, sol)).toEqual({
      text: "41–57",
      metric: "intelligence",
      borrowedAgent: undefined,
    });
    // The bare row is the model at its top effort.
    expect(modelStatEffortDisplay(intelligence, sol, "max", EFFORTS)?.text).toBe("57");
    expect(modelStatEffortDisplay(intelligence, sol, "high", EFFORTS)).toBeNull();
  });
});
