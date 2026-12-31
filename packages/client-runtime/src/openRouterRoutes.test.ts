import type { OpenRouterRoute } from "@t3tools/contracts/openRouterRoutes";
import { describe, expect, it } from "vite-plus/test";

import {
  longThreadCost,
  openRouterAliasDrift,
  openRouterAliasIdProblem,
  openRouterModelId,
  openRouterModelName,
  openRouterVariantsAllowedBy,
  pickOpenRouterRoutes,
  quickTasksCost,
  rankOpenRouterRoutes,
  suggestOpenRouterAliasId,
} from "./openRouterRoutes.ts";

const route = (tag: string, overrides: Partial<OpenRouterRoute> = {}): OpenRouterRoute => ({
  tag,
  providerName: tag.split("/")[0]!,
  inputPrice: 0.1,
  outputPrice: 0.4,
  cacheReadPrice: 0.002,
  maxOutputTokens: 131_072,
  zeroDataRetention: true,
  tools: true,
  uptimePercent: 100,
  ...overrides,
});

// Rates OpenRouter listed for DeepSeek V4.1 Flash 1214 on 2026-12-28.
const spotFlex = route("fireworks/spot/flex", {
  inputPrice: 0.0375,
  outputPrice: 0.3,
  cacheReadPrice: 0,
  tokensPerSecond: 40,
});
const modelRun = route("modelrun/fp4", {
  inputPrice: 0.035,
  outputPrice: 0.22,
  cacheReadPrice: 0.001,
  tokensPerSecond: 90,
});
const prima = route("primalabs/mxfp4", {
  inputPrice: 0.02,
  outputPrice: 0.1,
  cacheReadPrice: 0.018,
  tokensPerSecond: 60,
});
const spot = route("fireworks/spot", {
  inputPrice: 0.075,
  outputPrice: 0.3,
  cacheReadPrice: 0.0015,
});
const ultrafast = route("fireworks/ultrafast", {
  inputPrice: 0.375,
  outputPrice: 1.5,
  cacheReadPrice: 0.0075,
  tokensPerSecond: 490,
});
const routes = [prima, spot, ultrafast, modelRun, spotFlex];

describe("estimates", () => {
  it("prices a long thread by its cache reads and quick tasks by fresh input", () => {
    expect(longThreadCost(spotFlex)).toBeCloseTo(0.0412, 4);
    expect(longThreadCost(prima)).toBeCloseTo(0.3111, 4);
    expect(quickTasksCost(prima)).toBeCloseTo(0.3, 4);
    expect(quickTasksCost(spotFlex)).toBeCloseTo(0.675, 4);
  });

  it("charges the input price for repeated input where no cache price is listed", () => {
    const { cacheReadPrice: _, ...uncached } = spotFlex;
    expect(longThreadCost(uncached)).toBeGreaterThan(longThreadCost(spotFlex) * 10);
  });
});

describe("pickOpenRouterRoutes", () => {
  it("picks the cheapest cached routes for coding, one per provider", () => {
    // PrimaLabs is cheapest per fresh token and seven times dearer over a long thread.
    expect(pickOpenRouterRoutes(routes, "coding")).toEqual(["fireworks/spot/flex", "modelrun/fp4"]);
  });

  it("picks the cheapest cold starts for quick tasks", () => {
    expect(pickOpenRouterRoutes(routes, "single")).toEqual(["primalabs/mxfp4", "modelrun/fp4"]);
  });

  it("picks the fastest measured routes, whatever they cost", () => {
    expect(pickOpenRouterRoutes(routes, "fast")).toEqual([
      "fireworks/ultrafast",
      "modelrun/fp4",
      "primalabs/mxfp4",
    ]);
  });

  it("offers nothing for speed when OpenRouter sent no figures", () => {
    expect(pickOpenRouterRoutes([spot], "fast")).toEqual([]);
  });

  it("puts routes with short answers last for coding, whatever they cost", () => {
    const short = route("short", { maxOutputTokens: 16_384, inputPrice: 0, cacheReadPrice: 0 });
    expect(rankOpenRouterRoutes([short, spot], "coding")).toEqual([spot, short]);
    expect(pickOpenRouterRoutes([short], "coding")).toEqual(["short"]);
  });

  it("skips routes without tools or that are often down", () => {
    expect(
      pickOpenRouterRoutes(
        [
          route("no-tools", { tools: false, inputPrice: 0 }),
          route("flaky", { uptimePercent: 60, inputPrice: 0 }),
          route("steady"),
        ],
        "coding",
      ),
    ).toEqual(["steady"]);
    expect(pickOpenRouterRoutes([route("flaky", { uptimePercent: 60 })], "coding")).toEqual([
      "flaky",
    ]);
  });
});

describe("names", () => {
  it("suggests the family and the preset, and a number when that is taken", () => {
    const modelId = "deepseek/deepseek-v4.1-flash-1214";
    expect(suggestOpenRouterAliasId(modelId, "coding", new Set())).toBe("deepseek-coding");
    expect(suggestOpenRouterAliasId(modelId, "coding", new Set(["deepseek-coding"]))).toBe(
      "deepseek-coding-2",
    );
    expect(
      suggestOpenRouterAliasId(modelId, "fast", new Set(["deepseek-fast", "deepseek-fast-2"])),
    ).toBe("deepseek-fast-3");
  });

  it("refuses names OpenCode would read as something else", () => {
    expect(openRouterAliasIdProblem("deepseek/coding", new Set())).toBe("invalid");
    expect(openRouterAliasIdProblem("Deepseek", new Set())).toBe("invalid");
    expect(openRouterAliasIdProblem("", new Set())).toBe("invalid");
    expect(openRouterAliasIdProblem("mine", new Set(["mine"]))).toBe("taken");
    expect(openRouterAliasIdProblem("deepseek-v4.1", new Set())).toBeNull();
  });

  it("reads OpenRouter's ids and names", () => {
    expect(openRouterModelId("openrouter/z-ai/glm-5.3")).toBe("z-ai/glm-5.3");
    expect(openRouterModelId("opencode-go/glm-5.3")).toBeNull();
    expect(openRouterModelName("DeepSeek: DeepSeek V4.1 Flash")).toBe("DeepSeek V4.1 Flash");
    expect(openRouterModelName("Owl Alpha")).toBe("Owl Alpha");
  });
});

describe("openRouterAliasDrift", () => {
  const alias = {
    id: "deepseek-coding",
    name: "DeepSeek Coding",
    modelId: "deepseek/deepseek-v4.1-flash-1214",
    routes: [spotFlex.tag, modelRun.tag],
    zeroDataRetention: true,
    inputPrice: 0.0375,
    outputPrice: 0.3,
    cacheReadPrice: 0.001,
  };

  it("is quiet while the pinned routes keep their prices", () => {
    expect(openRouterAliasDrift(alias, routes)).toEqual({ gone: [], pricesChanged: false });
  });

  it("names routes that are gone and notices new prices", () => {
    expect(openRouterAliasDrift(alias, [{ ...spotFlex, outputPrice: 0.5 }])).toEqual({
      gone: ["modelrun/fp4"],
      pricesChanged: true,
    });
    expect(openRouterAliasDrift(alias, [])).toEqual({
      gone: [spotFlex.tag, modelRun.tag],
      pricesChanged: false,
    });
  });
});

it("names the variants a plain provider tag also allows", () => {
  const fireworks = route("fireworks");
  expect(openRouterVariantsAllowedBy("fireworks", [...routes, fireworks])).toEqual([
    "fireworks/spot",
    "fireworks/ultrafast",
    "fireworks/spot/flex",
  ]);
  expect(openRouterVariantsAllowedBy("fireworks/spot", routes)).toEqual([]);
});
