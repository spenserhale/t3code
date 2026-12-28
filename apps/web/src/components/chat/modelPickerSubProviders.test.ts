import { describe, expect, it } from "vite-plus/test";

import {
  analyzeInstanceSubProviders,
  extractModelSlugProviderPrefix,
} from "./modelPickerSubProviders";

describe("modelPickerSubProviders", () => {
  it("extracts provider prefixes before the first slash", () => {
    expect(extractModelSlugProviderPrefix("unlid/deepseek-v4.1-flash")).toBe("unlid");
    expect(extractModelSlugProviderPrefix("openrouter/deepseek/deepseek-chat")).toBe("openrouter");
    expect(extractModelSlugProviderPrefix("claude-opus-4-6")).toBeNull();
    expect(extractModelSlugProviderPrefix("/leading-slash")).toBeNull();
  });

  it("treats single-provider harnesses without explicit subProvider metadata as non-multi-provider", () => {
    const summary = analyzeInstanceSubProviders({
      instanceDisplayName: "Claude",
      models: [{ slug: "claude-opus-4-6" }, { slug: "anthropic/claude-sonnet-4-6" }],
    });
    expect(summary.isMultiSubProvider).toBe(false);
    expect(summary.subProviders).toEqual([]);
    expect(summary.bySlug.size).toBe(0);
  });

  it("identifies OpenCode upstream providers including opencode/... models whose subProvider was omitted", () => {
    const summary = analyzeInstanceSubProviders({
      instanceDisplayName: "OpenCode",
      models: [
        { slug: "unlid/deepseek-v4.1-flash-1214", subProvider: "Unlid" },
        { slug: "ollama-cloud/deepseek-v4.1-flash", subProvider: "Ollama Cloud" },
        { slug: "openrouter/deepseek/deepseek-v4.1", subProvider: "OpenRouter" },
        { slug: "opencode-go/glm-5", subProvider: "OpenCode Go" },
        { slug: "opencode/deepseek-v4.1-flash-1214-free" },
      ],
    });

    expect(summary.isMultiSubProvider).toBe(true);
    expect(summary.subProviders.map((entry) => [entry.key, entry.label, entry.shortLabel])).toEqual(
      [
        ["opencode", "OpenCode", "OpenCode"],
        ["opencode-go", "OpenCode Go", "OpenCode Go"],
        ["ollama-cloud", "Ollama Cloud", "Ollama"],
        ["openrouter", "OpenRouter", "OpenRouter"],
        ["unlid", "Unlid", "Unlid"],
      ],
    );
    expect(summary.bySlug.get("opencode/deepseek-v4.1-flash-1214-free")?.label).toBe("OpenCode");
    expect(summary.bySlug.get("ollama-cloud/deepseek-v4.1-flash")?.shortLabel).toBe("Ollama");
  });

  it("disambiguates short labels when two providers share a base short name (e.g. Ollama local + Ollama Cloud)", () => {
    const summary = analyzeInstanceSubProviders({
      instanceDisplayName: "OpenCode",
      models: [
        { slug: "ollama-cloud/deepseek-v4.1", subProvider: "Ollama Cloud" },
        { slug: "ollama/qwen3-coder", subProvider: "Ollama (local)" },
        { slug: "unlid/deepseek-v4.1", subProvider: "Unlid" },
      ],
    });

    expect(summary.isMultiSubProvider).toBe(true);
    expect(summary.bySlug.get("ollama-cloud/deepseek-v4.1")?.shortLabel).toBe("Ollama Cloud");
    expect(summary.bySlug.get("ollama/qwen3-coder")?.shortLabel).toBe("Ollama (local)");
    expect(summary.bySlug.get("unlid/deepseek-v4.1")?.shortLabel).toBe("Unlid");
  });

  it("keeps single-sub-provider OpenCode instances as non-multi-provider", () => {
    const summary = analyzeInstanceSubProviders({
      instanceDisplayName: "OpenCode",
      models: [
        { slug: "openrouter/deepseek/r1", subProvider: "OpenRouter" },
        { slug: "openrouter/anthropic/claude-sonnet", subProvider: "OpenRouter" },
      ],
    });

    expect(summary.isMultiSubProvider).toBe(false);
    expect(summary.subProviders).toHaveLength(1);
  });

  it("preserves declared sub-provider order for fx and leaves ungrouped default models unassigned", () => {
    const summary = analyzeInstanceSubProviders({
      instanceDisplayName: "fx",
      declaredSubProviders: [
        { name: "Vercel AI Gateway" },
        { name: "Google" },
        { name: "Codex subscription", unavailableReason: "Signed out." },
      ],
      models: [
        { slug: "default" },
        { slug: "gateway/claude-sonnet", subProvider: "Vercel AI Gateway" },
        { slug: "google/gemini-pro", subProvider: "Google" },
      ],
    });

    expect(summary.isMultiSubProvider).toBe(true);
    expect(summary.subProviders.map((entry) => entry.label)).toEqual([
      "Vercel AI Gateway",
      "Google",
      "Codex subscription",
    ]);
    expect(summary.bySlug.has("default")).toBe(false);
  });
});
