import {
  OPENROUTER_ALIAS_ID,
  OPENROUTER_ALIAS_MAX_ROUTES,
  type OpenRouterAlias,
  type OpenRouterRoute,
  type OpenRouterRouteSort,
} from "@t3tools/contracts/openRouterRoutes";

/** What a pinned model name is for: a long thread, a one-off task, or the quickest answers. */
export type OpenRouterPreset = "coding" | "single" | "fast";

const OPENROUTER_MODEL_PREFIX = "openrouter/";

/** OpenRouter's own id for a model slug, or null when another provider serves the model. */
export const openRouterModelId = (slug: string) =>
  slug.startsWith(OPENROUTER_MODEL_PREFIX) ? slug.slice(OPENROUTER_MODEL_PREFIX.length) : null;

/** Tokens in one long coding thread: nearly all of it is context the provider already cached. */
const LONG_THREAD_TOKENS = { fresh: 770_000, cached: 16_200_000, output: 41_000 } as const;
/** A thousand unrelated questions, each a cold start. */
const QUICK_TASKS = { count: 1000, fresh: 10_000, output: 1000 } as const;

/** An answer that writes a whole file needs this much room. */
const CODING_OUTPUT_TOKENS = 65_536;
const MIN_UPTIME_PERCENT = 95;
/** OpenRouter spreads threads over the pinned routes, so a dear one costs more than it protects. */
const SPARE_ROUTE_COST = 2;

const perMillion = (tokens: number) => tokens / 1_000_000;

/** USD for one long coding thread that stays on this route. */
export const longThreadCost = (route: OpenRouterRoute) =>
  perMillion(LONG_THREAD_TOKENS.fresh) * route.inputPrice +
  perMillion(LONG_THREAD_TOKENS.cached) * (route.cacheReadPrice ?? route.inputPrice) +
  perMillion(LONG_THREAD_TOKENS.output) * route.outputPrice;

/** USD for a thousand quick tasks, none of which finds a cache. */
export const quickTasksCost = (route: OpenRouterRoute) =>
  perMillion(QUICK_TASKS.count * QUICK_TASKS.fresh) * route.inputPrice +
  perMillion(QUICK_TASKS.count * QUICK_TASKS.output) * route.outputPrice;

const writesWholeFiles = (route: OpenRouterRoute) =>
  (route.maxOutputTokens ?? Infinity) >= CODING_OUTPUT_TOKENS;

/** The best routes for a preset first; routes it cannot use are left out. */
export function rankOpenRouterRoutes(
  routes: ReadonlyArray<OpenRouterRoute>,
  preset: OpenRouterPreset,
): ReadonlyArray<OpenRouterRoute> {
  // An agent is no use without tools.
  const usable = routes.filter((route) => route.tools);
  switch (preset) {
    case "coding":
      return usable.sort(
        (left, right) =>
          Number(writesWholeFiles(right)) - Number(writesWholeFiles(left)) ||
          longThreadCost(left) - longThreadCost(right),
      );
    case "single":
      return usable.sort((left, right) => quickTasksCost(left) - quickTasksCost(right));
    case "fast":
      return usable
        .filter((route) => route.tokensPerSecond !== undefined)
        .sort((left, right) => (right.tokensPerSecond ?? 0) - (left.tokensPerSecond ?? 0));
  }
}

const providerOf = (route: OpenRouterRoute) => route.tag.split("/")[0];

/**
 * The best route for a preset and up to two spares from other providers, so one outage does not
 * stop the model. A spare that costs much more than the best is left out, except for speed.
 */
export function pickOpenRouterRoutes(
  routes: ReadonlyArray<OpenRouterRoute>,
  preset: OpenRouterPreset,
): ReadonlyArray<string> {
  const ranked = rankOpenRouterRoutes(routes, preset);
  const steady = ranked.filter((route) => (route.uptimePercent ?? 100) >= MIN_UPTIME_PERCENT);
  const candidates = steady.length > 0 ? steady : ranked;
  const best = candidates[0];
  if (best === undefined) return [];
  const cost = preset === "coding" ? longThreadCost : quickTasksCost;
  const picked: OpenRouterRoute[] = [];
  for (const route of candidates) {
    if (picked.length === OPENROUTER_ALIAS_MAX_ROUTES) break;
    if (picked.some((other) => providerOf(other) === providerOf(route))) continue;
    if (preset !== "fast" && cost(route) > cost(best) * SPARE_ROUTE_COST) continue;
    picked.push(route);
  }
  return picked.map((route) => route.tag);
}

/**
 * How OpenRouter should pick among a preset's routes. Coding names none: any order turns off the
 * stickiness that keeps a thread on the provider holding its cache.
 */
export const openRouterPresetSort = (preset: OpenRouterPreset): OpenRouterRouteSort | undefined =>
  preset === "single" ? "price" : preset === "fast" ? "throughput" : undefined;

/** The preset a saved alias was made with, told by its sort. */
export const openRouterPresetOf = (alias: Pick<OpenRouterAlias, "sort">): OpenRouterPreset =>
  alias.sort === "price" ? "single" : alias.sort === undefined ? "coding" : "fast";

/** `deepseek/deepseek-v4.1-flash-1214` for coding becomes `deepseek-coding`, or `-2` when taken. */
export function suggestOpenRouterAliasId(
  modelId: string,
  preset: OpenRouterPreset,
  taken: ReadonlySet<string>,
): string {
  const model = modelId.slice(modelId.indexOf("/") + 1).toLowerCase();
  const family = /^[a-z0-9]+/.exec(model)?.[0] ?? "model";
  const id = `${family}-${preset}`;
  for (let copy = 2; ; copy += 1) {
    const candidate = copy === 2 && !taken.has(id) ? id : `${id}-${copy}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** OpenRouter leads its names with the maker: `DeepSeek: DeepSeek V4.1 Flash 1214`. */
export const openRouterModelName = (name: string) => name.replace(/^[^:]+:\s*/, "");

export type OpenRouterAliasIdProblem = "invalid" | "taken";

export function openRouterAliasIdProblem(
  id: string,
  taken: ReadonlySet<string>,
): OpenRouterAliasIdProblem | null {
  if (!OPENROUTER_ALIAS_ID.test(id)) return "invalid";
  return taken.has(id) ? "taken" : null;
}

/** What changed at OpenRouter since an alias was saved. */
export interface OpenRouterAliasDrift {
  /** Pinned routes OpenRouter no longer lists. With all of them gone, the model fails. */
  readonly gone: ReadonlyArray<string>;
  /** The saved prices, which OpenCode reports costs by, are no longer right. */
  readonly pricesChanged: boolean;
}

export function openRouterAliasDrift(
  alias: OpenRouterAlias,
  routes: ReadonlyArray<OpenRouterRoute>,
): OpenRouterAliasDrift {
  const pinned = routes.filter((route) => alias.routes.includes(route.tag));
  const gone = alias.routes.filter((tag) => !pinned.some((route) => route.tag === tag));
  const highest = (price: (route: OpenRouterRoute) => number) => Math.max(...pinned.map(price));
  return {
    gone,
    pricesChanged:
      pinned.length > 0 &&
      (highest((route) => route.inputPrice) !== alias.inputPrice ||
        highest((route) => route.outputPrice) !== alias.outputPrice ||
        highest((route) => route.cacheReadPrice ?? route.inputPrice) !== alias.cacheReadPrice),
  };
}

/**
 * Pinning a provider's plain name also allows its variants: `fireworks` can send a request to
 * `fireworks/ultrafast`. Returns the other listed routes such a tag lets in.
 */
export const openRouterVariantsAllowedBy = (
  tag: string,
  routes: ReadonlyArray<OpenRouterRoute>,
): ReadonlyArray<string> =>
  tag.includes("/")
    ? []
    : routes.filter((route) => route.tag.startsWith(`${tag}/`)).map((route) => route.tag);
