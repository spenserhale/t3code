import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** OpenRouter's sticky routing keeps a cache warm on one of these; more spread the turns too thin. */
export const OPENROUTER_ALIAS_MAX_ROUTES = 3;

/** One endpoint that serves a model on OpenRouter. Prices are USD per million tokens. */
export const OpenRouterRoute = Schema.Struct({
  /** What OpenRouter's `provider.only` takes, such as `fireworks/spot/flex`. */
  tag: Schema.String,
  providerName: Schema.String,
  quantization: Schema.optionalKey(Schema.String),
  inputPrice: Schema.Finite,
  outputPrice: Schema.Finite,
  /** Absent when the endpoint lists none: repeated input then costs the input price. */
  cacheReadPrice: Schema.optionalKey(Schema.Finite),
  contextTokens: Schema.optionalKey(Schema.Finite),
  maxOutputTokens: Schema.optionalKey(Schema.Finite),
  /** On OpenRouter's zero-data-retention list, and keeps no prompts for safety review. */
  zeroDataRetention: Schema.Boolean,
  tools: Schema.Boolean,
  uptimePercent: Schema.optionalKey(Schema.Finite),
  /** Medians over the last 30 minutes. OpenRouter shows them only to a signed-in key. */
  latencyMs: Schema.optionalKey(Schema.Finite),
  tokensPerSecond: Schema.optionalKey(Schema.Finite),
});
export type OpenRouterRoute = typeof OpenRouterRoute.Type;

export const OpenRouterRoutesInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** OpenRouter's own id, such as `deepseek/deepseek-v4.1-flash-1214`. */
  modelId: TrimmedNonEmptyString,
});
export type OpenRouterRoutesInput = typeof OpenRouterRoutesInput.Type;

export const OpenRouterRoutesResult = Schema.Struct({
  modelId: Schema.String,
  modelName: Schema.String,
  routes: Schema.Array(OpenRouterRoute),
});
export type OpenRouterRoutesResult = typeof OpenRouterRoutesResult.Type;

/** How OpenRouter picks among the pinned routes. Absent keeps its default, which sticks to a cache. */
export const OpenRouterRouteSort = Schema.Literals(["price", "throughput", "latency"]);
export type OpenRouterRouteSort = typeof OpenRouterRouteSort.Type;

/** A model name in OpenCode's config that sends an OpenRouter model to chosen routes. */
export const OpenRouterAlias = Schema.Struct({
  /** The part after `openrouter/`. */
  id: Schema.String,
  name: Schema.String,
  modelId: Schema.String,
  routes: Schema.Array(Schema.String),
  sort: Schema.optionalKey(OpenRouterRouteSort),
  zeroDataRetention: Schema.Boolean,
  /** The prices saved with it, which OpenCode reports costs by. */
  inputPrice: Schema.optionalKey(Schema.Finite),
  outputPrice: Schema.optionalKey(Schema.Finite),
  cacheReadPrice: Schema.optionalKey(Schema.Finite),
});
export type OpenRouterAlias = typeof OpenRouterAlias.Type;

export const OpenRouterAliasesInput = Schema.Struct({ instanceId: ProviderInstanceId });
export type OpenRouterAliasesInput = typeof OpenRouterAliasesInput.Type;

export const OpenRouterAliasesResult = Schema.Struct({
  aliases: Schema.Array(OpenRouterAlias),
  /** The config file a new alias goes in. */
  configPath: Schema.String,
  /** The config keeps OpenCode from using OpenRouter, so it offers none of these. */
  turnedOff: Schema.Boolean,
  /** Whether OpenRouter's own models start out of the pickers. Absent where the server cannot. */
  hidesModels: Schema.optionalKey(Schema.Boolean),
});
export type OpenRouterAliasesResult = typeof OpenRouterAliasesResult.Type;

export const OpenRouterTurnOnInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** Absent leaves which models show as it is. */
  hideModels: Schema.optionalKey(Schema.Boolean),
});
export type OpenRouterTurnOnInput = typeof OpenRouterTurnOnInput.Type;

export const OpenRouterHideModelsInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  hide: Schema.Boolean,
});
export type OpenRouterHideModelsInput = typeof OpenRouterHideModelsInput.Type;

/** Lowercase, so the name reads and types the same everywhere; `/` and `#` mean something else. */
export const OPENROUTER_ALIAS_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const OpenRouterAliasSaveInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** The alias being edited, whose name may change. Absent adds one. */
  previousId: Schema.optionalKey(Schema.String),
  id: Schema.String.check(Schema.isPattern(OPENROUTER_ALIAS_ID)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  modelId: TrimmedNonEmptyString,
  routes: Schema.Array(TrimmedNonEmptyString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(OPENROUTER_ALIAS_MAX_ROUTES),
  ),
  sort: Schema.optionalKey(OpenRouterRouteSort),
  zeroDataRetention: Schema.Boolean,
});
export type OpenRouterAliasSaveInput = typeof OpenRouterAliasSaveInput.Type;

export const OpenRouterAliasSaveResult = Schema.Struct({
  aliases: Schema.Array(OpenRouterAlias),
  /** Whether OpenCode already offers the alias as a model. */
  listed: Schema.Boolean,
});
export type OpenRouterAliasSaveResult = typeof OpenRouterAliasSaveResult.Type;

export const OpenRouterAliasRemoveInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  id: TrimmedNonEmptyString,
});
export type OpenRouterAliasRemoveInput = typeof OpenRouterAliasRemoveInput.Type;
