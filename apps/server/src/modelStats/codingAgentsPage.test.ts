// oxlint-disable effecttsgo/node-builtin-import -- fixtures are read once at module load, outside any Effect.
import { describe, expect, it } from "@effect/vitest";
import * as Result from "effect/Result";
import * as NodeFS from "node:fs";

import { parseCodingAgentsPage } from "./codingAgentsPage.ts";

// Cut from the live page: its flight chunks, eight rows plus one row the page repeats, and a row
// split across two chunks.
const PAGE = NodeFS.readFileSync(`${import.meta.dirname}/fixtures/coding-agents.html`, "utf8");

const rowsOf = (html: string) => Result.getOrThrow(parseCodingAgentsPage(html));

describe("parseCodingAgentsPage", () => {
  it("reads every row from the joined flight chunks, once each", () => {
    const rows = rowsOf(PAGE);
    expect(rows[0]).toEqual({
      agent: "Codex",
      model: "GPT-6.2 Sol",
      modelSlug: "gpt-6-2-sol",
      creator: "OpenAI",
      effort: "xhigh",
      score: expect.closeTo(49.79, 2),
      costPerTaskUsd: expect.closeTo(0.9, 2),
      isDefault: true,
    });
    expect(
      rows.map((row) => [
        row.agent,
        row.model,
        row.effort,
        row.modelSlug,
        row.creator,
        Math.round(row.score * 10) / 10,
        row.costPerTaskUsd === undefined ? undefined : Math.round(row.costPerTaskUsd * 100) / 100,
        row.isDefault,
      ]),
    ).toEqual([
      ["Codex", "GPT-6.2 Sol", "xhigh", "gpt-6-2-sol", "OpenAI", 49.8, 0.9, true],
      ["Codex", "GPT-6.2 Sol", "low", "gpt-6-2-sol", "OpenAI", 37.2, 0.33, undefined],
      // The note after the effort is not part of the model's name.
      [
        "Claude Code",
        "Claude Fable 5.2",
        "max",
        "claude-fable-5-2",
        "Anthropic",
        55.7,
        44.22,
        undefined,
      ],
      // Without a `model` object, the name and effort come from the displayed label.
      ["Devin CLI", "GPT-6 Luna", "max", undefined, "OpenAI", 18, 0.2, undefined],
      ["Mirror", "Beam 1.0", undefined, "reflection-beam", "Reflection", 15.5, 0.31, undefined],
      ["Muse Code", "Muse Wonder Full", "max", "muse-wonder-full", "Meta", 54.5, undefined, true],
      [
        "GitHub Copilot",
        "Copilot Fusion",
        "max",
        undefined,
        "Anthropic + OpenAI",
        60.1,
        4.13,
        true,
      ],
      ["OpenCode", "GLM-5.3", "max", "glm-5-3", "Z AI", 40.1, 5.41, true],
      ["Codex", "GPT-6 Luna", "max", "gpt-6-luna", "OpenAI", 25.9, 0.19, undefined],
    ]);
  });

  it("fails rather than answering with no rows", () => {
    const empty = parseCodingAgentsPage("<!DOCTYPE html><html><body>Coding Agents</body></html>");
    expect(Result.isFailure(empty) && empty.failure).toMatchObject({
      _tag: "CodingAgentsPageParseError",
      flightChunks: 0,
      candidates: 0,
    });
    // A renamed score field leaves every row unscored, which must read as a failure too.
    const redesigned = parseCodingAgentsPage(
      PAGE.replaceAll(String.raw`\"indexScore\"`, String.raw`\"overallScore\"`),
    );
    expect(Result.isFailure(redesigned) && redesigned.failure).toMatchObject({
      _tag: "CodingAgentsPageParseError",
      flightChunks: 3,
      candidates: 10,
    });
  });
});
