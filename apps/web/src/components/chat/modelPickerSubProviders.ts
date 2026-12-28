import type { ServerProviderSubProvider } from "@t3tools/contracts/server";
import type { ModelPickerProviderDisplay } from "@t3tools/contracts/settings";

/** Whether any of the options is on, so providers are also named outside the row's default label. */
export const hasProviderDisplay = (display: ModelPickerProviderDisplay): boolean =>
  display.wide || display.secondLine || display.shortTag;

export interface ResolvedModelSubProvider {
  /** Canonical lowercase key for grouping and icon matching (e.g. "ollama-cloud", "unlid"). */
  readonly key: string;
  /** Full upstream provider display label (e.g. "Ollama Cloud", "Unlid", "OpenCode Go"). */
  readonly label: string;
  /** Concise label derived from the provider prefix (e.g. "Ollama", "Unlid", "OpenRouter"). */
  readonly shortLabel: string;
  /** Prefix before `/` in the model slug when present. */
  readonly slugPrefix: string | null;
}

export interface InstanceSubProviderSummary {
  readonly isMultiSubProvider: boolean;
  readonly subProviders: ReadonlyArray<ResolvedModelSubProvider>;
  readonly bySlug: ReadonlyMap<string, ResolvedModelSubProvider>;
}

const KNOWN_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  opencode: "OpenCode",
  "opencode-go": "OpenCode Go",
  "opencode-zen": "OpenCode Zen",
  "ollama-cloud": "Ollama Cloud",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  unlid: "Unlid",
  "zai-coding-plan": "Z.ai",
  zai: "Z.ai",
  zhipu: "Z.ai",
  "github-copilot": "GitHub Copilot",
  "github-copilot-enterprise": "GitHub Copilot Enterprise",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  "google-vertex": "Google Vertex",
  vertex: "Google Vertex",
  xai: "xAI",
  grok: "Grok",
  deepseek: "DeepSeek",
  groq: "Groq",
  mistral: "Mistral",
  vercel: "Vercel",
  gateway: "Vercel AI Gateway",
  "amazon-bedrock": "Amazon Bedrock",
  bedrock: "Bedrock",
  azure: "Azure",
  "fireworks-ai": "Fireworks",
  fireworks: "Fireworks",
  togetherai: "Together",
  together: "Together",
  cerebras: "Cerebras",
  minimax: "MiniMax",
  moonshotai: "Moonshot",
  moonshot: "Moonshot",
};

const KNOWN_SHORT_LABELS: Readonly<Record<string, string>> = {
  opencode: "OpenCode",
  "opencode-go": "OpenCode Go",
  "opencode-zen": "OpenCode",
  "ollama-cloud": "Ollama",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  unlid: "Unlid",
  "zai-coding-plan": "Z.ai",
  zai: "Z.ai",
  zhipu: "Z.ai",
  "github-copilot": "Copilot",
  "github-copilot-enterprise": "Copilot",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  "google-vertex": "Vertex",
  vertex: "Vertex",
  xai: "xAI",
  grok: "Grok",
  deepseek: "DeepSeek",
  groq: "Groq",
  mistral: "Mistral",
  vercel: "Vercel",
  gateway: "Vercel",
  "vercel-ai-gateway": "Vercel",
  "codex-subscription": "Codex",
  "grok-subscription": "Grok",
  "amazon-bedrock": "Bedrock",
  bedrock: "Bedrock",
  azure: "Azure",
  "fireworks-ai": "Fireworks",
  fireworks: "Fireworks",
  togetherai: "Together",
  together: "Together",
  cerebras: "Cerebras",
  minimax: "MiniMax",
  moonshotai: "Moonshot",
  moonshot: "Moonshot",
};

export function extractModelSlugProviderPrefix(slug: string): string | null {
  const slashIndex = slug.indexOf("/");
  if (slashIndex <= 0) return null;
  const prefix = slug.slice(0, slashIndex).trim();
  return prefix.length > 0 ? prefix : null;
}

export function normalizeSubProviderKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleCaseProviderSlug(value: string): string {
  return value
    .split(/[-_]+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

function baseShortLabelFor(key: string, label: string, slugPrefix: string | null): string {
  const known = KNOWN_SHORT_LABELS[key] ?? KNOWN_SHORT_LABELS[normalizeSubProviderKey(label)];
  if (known) return known;
  if (slugPrefix) {
    const prefixKey = slugPrefix.toLowerCase();
    const knownPrefix = KNOWN_SHORT_LABELS[prefixKey] ?? KNOWN_PROVIDER_LABELS[prefixKey];
    if (knownPrefix) return knownPrefix;
    const formatted = titleCaseProviderSlug(slugPrefix);
    if (formatted.length > 0 && formatted.length <= label.length) {
      return formatted;
    }
  }
  return label;
}

function resolveNativePriority(key: string, label: string, instanceDisplayName: string): number {
  const normalizedInstance = normalizeSubProviderKey(instanceDisplayName);
  const normalizedLabel = normalizeSubProviderKey(label);
  if (key === normalizedInstance || normalizedLabel === normalizedInstance) return 0;
  if (
    key.startsWith(`${normalizedInstance}-`) ||
    normalizedLabel.startsWith(`${normalizedInstance}-`)
  ) {
    return 1;
  }
  return 2;
}

const EMPTY_SUMMARY: InstanceSubProviderSummary = {
  isMultiSubProvider: false,
  subProviders: [],
  bySlug: new Map(),
};

/**
 * Analyzes a provider instance's models to find its distinct upstream providers.
 * Only harnesses that report explicit `subProvider` metadata qualify as multi-provider,
 * so single-provider harnesses (Claude, Codex, etc.) never split or infer route prefixes.
 */
export function analyzeInstanceSubProviders(input: {
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly subProvider?: string | undefined;
  }>;
  readonly instanceDisplayName: string;
  readonly declaredSubProviders?: ReadonlyArray<ServerProviderSubProvider> | undefined;
}): InstanceSubProviderSummary {
  const hasExplicitSubProvider =
    (input.declaredSubProviders?.length ?? 0) > 0 ||
    input.models.some((model) => Boolean(model.subProvider?.trim()));
  if (!hasExplicitSubProvider) {
    return EMPTY_SUMMARY;
  }

  const declaredIndexByName = new Map<string, number>();
  for (const [index, declared] of (input.declaredSubProviders ?? []).entries()) {
    declaredIndexByName.set(declared.name, index);
  }

  const entryByKey = new Map<
    string,
    {
      readonly key: string;
      readonly label: string;
      readonly slugPrefix: string | null;
      readonly declaredIndex: number;
    }
  >();
  const modelKeyBySlug = new Map<string, string>();

  for (const model of input.models) {
    const slugPrefix = extractModelSlugProviderPrefix(model.slug);
    const explicitLabel = model.subProvider?.trim() || undefined;
    let key: string | null = null;
    let label: string | null = null;

    if (explicitLabel) {
      key = slugPrefix ? slugPrefix.toLowerCase() : normalizeSubProviderKey(explicitLabel);
      label = explicitLabel;
    } else if (slugPrefix) {
      // OpenCode omits `subProvider` for its own `opencode/...` catalog entries even when
      // third-party providers are connected alongside it.
      key = slugPrefix.toLowerCase();
      label = KNOWN_PROVIDER_LABELS[key] ?? titleCaseProviderSlug(slugPrefix);
    }

    if (!key || !label) continue;
    modelKeyBySlug.set(model.slug, key);
    if (!entryByKey.has(key)) {
      entryByKey.set(key, {
        key,
        label,
        slugPrefix,
        declaredIndex: declaredIndexByName.get(label) ?? Number.MAX_SAFE_INTEGER,
      });
    }
  }

  for (const [index, declared] of (input.declaredSubProviders ?? []).entries()) {
    const existing = [...entryByKey.values()].some((entry) => entry.label === declared.name);
    if (existing) continue;
    const key = normalizeSubProviderKey(declared.name);
    if (!key || entryByKey.has(key)) continue;
    entryByKey.set(key, {
      key,
      label: declared.name,
      slugPrefix: null,
      declaredIndex: index,
    });
  }

  const baseShortCounts = new Map<string, number>();
  const rawShortByKey = new Map<string, string>();
  for (const entry of entryByKey.values()) {
    const candidate = baseShortLabelFor(entry.key, entry.label, entry.slugPrefix);
    rawShortByKey.set(entry.key, candidate);
    const normalized = candidate.toLowerCase();
    baseShortCounts.set(normalized, (baseShortCounts.get(normalized) ?? 0) + 1);
  }

  const resolvedByKey = new Map<string, ResolvedModelSubProvider>();
  for (const entry of entryByKey.values()) {
    const candidate = rawShortByKey.get(entry.key) ?? entry.label;
    const collides = (baseShortCounts.get(candidate.toLowerCase()) ?? 0) > 1;
    resolvedByKey.set(entry.key, {
      key: entry.key,
      label: entry.label,
      shortLabel: collides ? entry.label : candidate,
      slugPrefix: entry.slugPrefix,
    });
  }

  const orderedEntries = [...entryByKey.values()].toSorted((left, right) => {
    if (left.declaredIndex !== right.declaredIndex) {
      return left.declaredIndex - right.declaredIndex;
    }
    const leftPriority = resolveNativePriority(left.key, left.label, input.instanceDisplayName);
    const rightPriority = resolveNativePriority(right.key, right.label, input.instanceDisplayName);
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }
    return left.label.localeCompare(right.label);
  });

  const subProviders = orderedEntries.map((entry) => resolvedByKey.get(entry.key)!);
  const bySlug = new Map<string, ResolvedModelSubProvider>();
  for (const [slug, key] of modelKeyBySlug) {
    const resolved = resolvedByKey.get(key);
    if (resolved) bySlug.set(slug, resolved);
  }

  return {
    isMultiSubProvider: subProviders.length > 1,
    subProviders,
    bySlug,
  };
}
