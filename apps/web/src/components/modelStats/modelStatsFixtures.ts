import type { ModelStatRow } from "@t3tools/contracts/modelStats";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";

const row = (
  agent: string,
  model: string,
  effort: string,
  score: number,
  costPerTaskUsd: number | undefined,
  isDefault?: true,
): ModelStatRow => ({
  agent,
  model,
  effort,
  score,
  ...(costPerTaskUsd === undefined ? {} : { costPerTaskUsd }),
  ...(isDefault ? { isDefault } : {}),
});

export const CODING_AGENT_ROWS: ReadonlyArray<ModelStatRow> = [
  row("Antigravity CLI", "Gemini 4 Neon", "xhigh", 58.6, 6.86, true),
  row("Claude Code", "Claude Fable 5.2", "xhigh", 58.5, 15.47, true),
  row("Claude Code", "Claude Fable 5.2", "high", 58.2, 7.51),
  row("Claude Code", "Claude Fable 5.2", "max", 55.7, 44.22),
  row("Claude Code", "Claude Fable 5.2", "medium", 53.0, 2.89),
  row("Claude Code", "Claude Fable 5.2", "low", 48.0, 2.49),
  row("Claude Code", "Claude Opus 5.5", "max", 58.2, 12.61, true),
  row("Claude Code", "Claude Sonnet 5.5", "max", 56.3, 11.4, true),
  row("Claude Code", "Claude Haiku 5.5", "max", 29.6, 2.25, true),
  row("Muse Code", "Muse Wonder Full", "max", 54.5, undefined, true),
  row("Codex", "GPT-6.2 Astra", "max", 53.5, 5.12, true),
  row("Codex", "GPT-6.2 Astra", "xhigh", 53.1, 3.2),
  row("Codex", "GPT-6.2 Astra", "high", 52.3, 2.37),
  row("Codex", "GPT-6.2 Astra", "medium", 49.1, 1.2),
  row("Codex", "GPT-6.2 Astra", "low", 35.6, 0.7),
  row("Codex", "GPT-6.2 Sol", "xhigh", 49.8, 0.9, true),
  row("Codex", "GPT-6.2 Sol", "max", 48.6, 1.22),
  row("Codex", "GPT-6.2 Sol", "high", 47.5, 0.76),
  row("Codex", "GPT-6.2 Sol", "medium", 45.4, 0.57),
  row("Codex", "GPT-6.2 Sol", "low", 37.2, 0.33),
  row("Kimi Code CLI", "Kimi K3.1 Pro", "max", 48.6, 2.94, true),
  row("Muse Code", "Muse Ember 1.1", "max", 45.9, 0.08, true),
  row("Grok Build", "Grok 4.7", "xhigh", 41.6, 15.35, true),
  row("Opencode", "GLM-5.3", "max", 40.1, 5.41, true),
];

const model = (slug: string, name: string): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  capabilities: null,
});

const provider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<ServerProviderModel>,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-01T00:00:00.000Z",
  slashCommands: [],
  skills: [],
  models: [...models],
});

export const MODEL_STATS_PROVIDERS: ReadonlyArray<ServerProvider> = [
  provider("codex", "codex", [
    model("gpt-6.2-astra", "GPT-6.2 Astra"),
    model("gpt-6.2-sol", "GPT-6.2 Sol"),
  ]),
  provider("claudeAgent", "claudeAgent", [
    model("claude-fable-5-2", "Claude Fable 5.2"),
    model("claude-opus-5-5", "Claude Opus 5.5"),
  ]),
  provider("cursor", "cursor", [model("opus-5.5", "Opus 5.5"), model("composer-3", "Composer 3")]),
];
