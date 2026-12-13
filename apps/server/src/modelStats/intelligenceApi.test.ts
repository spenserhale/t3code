// oxlint-disable effecttsgo/node-builtin-import -- fixtures are read once at module load, outside any Effect.
import { describe, expect, it } from "@effect/vitest";
import * as Result from "effect/Result";
import * as NodeFS from "node:fs";

import { parseIntelligencePage } from "./intelligenceApi.ts";

// Rows cut from the live API's pages, kept in its page shape.
const readPage = (page: number): unknown =>
  JSON.parse(
    NodeFS.readFileSync(`${import.meta.dirname}/fixtures/intelligence-page-${page}.json`, "utf8"),
  );

describe("parseIntelligencePage", () => {
  it("splits the effort out of the name and slug, and skips unscored models", () => {
    expect(Result.getOrThrow(parseIntelligencePage(readPage(1), 1))).toEqual({
      hasMore: true,
      rows: [
        {
          model: "GPT-6.2 Sol",
          modelSlug: "gpt-6-2-sol",
          creator: "OpenAI",
          effort: "xhigh",
          score: 56,
          costPerTaskUsd: 0.65,
        },
        // The top effort keeps it in the name but drops it from the slug.
        {
          model: "GPT-6.2 Sol",
          modelSlug: "gpt-6-2-sol",
          creator: "OpenAI",
          effort: "max",
          score: 57,
          costPerTaskUsd: 1.01,
        },
        {
          model: "Claude Opus 5.5",
          modelSlug: "claude-opus-5-5",
          creator: "Anthropic",
          effort: "low",
          score: 35,
          costPerTaskUsd: 0.98,
        },
      ],
    });
    expect(Result.getOrThrow(parseIntelligencePage(readPage(2), 2))).toEqual({
      hasMore: false,
      rows: [
        // A parenthetical that is not an effort stays in the name.
        {
          model: "Qwen3.8 Max (0902)",
          modelSlug: "qwen3-8-max",
          creator: "Alibaba",
          score: 34,
          costPerTaskUsd: 10.03,
        },
        {
          model: "GPT-6.1 Terra (Non-reasoning)",
          modelSlug: "gpt-6-1-terra-non-reasoning",
          creator: "OpenAI",
          score: 30,
          costPerTaskUsd: 0.23,
        },
        {
          model: "Solar Pro 4",
          modelSlug: "solar-pro4",
          creator: "Upstage",
          score: 14,
          costPerTaskUsd: 1.33,
        },
        { model: "Gemma 4 31B (Reasoning)", modelSlug: "gemma-4-31b", creator: "Google", score: 4 },
      ],
    });
  });

  it("fails on a body that is not a page of models", () => {
    const parsed = parseIntelligencePage({ error: "Unauthorized" }, 3);
    expect(Result.isFailure(parsed) && parsed.failure).toMatchObject({
      _tag: "IntelligenceApiParseError",
      page: 3,
    });
  });
});
