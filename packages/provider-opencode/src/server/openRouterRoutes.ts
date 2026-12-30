import { ForwardCompatibleArray, ForwardCompatibleOptional } from "@t3tools/contracts/baseSchemas";
import type { OpenRouterRoute, OpenRouterRoutesResult } from "@t3tools/contracts/openRouterRoutes";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const API_BASE = "https://openrouter.ai/api/v1";
const USD_PER_MILLION = 1_000_000;

const optionalNumber = ForwardCompatibleOptional(Schema.NullOr(Schema.Finite));
const optionalString = ForwardCompatibleOptional(Schema.NullOr(Schema.String));
const Percentiles = ForwardCompatibleOptional(
  Schema.NullOr(Schema.Struct({ p50: ForwardCompatibleOptional(Schema.NullOr(Schema.Finite)) })),
);

const Endpoint = Schema.Struct({
  tag: Schema.String,
  provider_name: Schema.String,
  quantization: optionalString,
  pricing: Schema.Struct({
    prompt: Schema.String,
    completion: Schema.String,
    input_cache_read: optionalString,
  }),
  context_length: optionalNumber,
  max_completion_tokens: optionalNumber,
  supported_parameters: ForwardCompatibleOptional(ForwardCompatibleArray(Schema.String)),
  uptime_last_30m: optionalNumber,
  latency_last_30m: Percentiles,
  throughput_last_30m: Percentiles,
});

const EndpointsResponse = Schema.Struct({
  data: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    endpoints: ForwardCompatibleArray(Endpoint),
  }),
});

const ZeroDataRetentionResponse = Schema.Struct({
  data: ForwardCompatibleArray(
    Schema.Struct({
      model_id: Schema.String,
      tag: Schema.String,
      safety_retention: ForwardCompatibleOptional(Schema.Boolean),
    }),
  ),
});

export class OpenRouterRoutesError extends Schema.TaggedError<OpenRouterRoutesError>()(
  "OpenRouterRoutesError",
  { detail: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

/** Prices come as USD per token in text; rounding drops the binary tail that scaling adds. */
const perMillion = (price: string) => {
  const usd = Number(price) * USD_PER_MILLION;
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1e6) / 1e6 : undefined;
};

const positive = (value: number | null | undefined) =>
  value !== null && value !== undefined && value > 0 ? value : undefined;

function toRoute(
  endpoint: typeof Endpoint.Type,
  zeroDataRetention: ReadonlySet<string>,
): OpenRouterRoute | undefined {
  const inputPrice = perMillion(endpoint.pricing.prompt);
  const outputPrice = perMillion(endpoint.pricing.completion);
  if (inputPrice === undefined || outputPrice === undefined) return undefined;
  const cacheReadPrice = endpoint.pricing.input_cache_read
    ? perMillion(endpoint.pricing.input_cache_read)
    : undefined;
  const contextTokens = positive(endpoint.context_length);
  const maxOutputTokens = positive(endpoint.max_completion_tokens);
  const latencyMs = positive(endpoint.latency_last_30m?.p50);
  const tokensPerSecond = positive(endpoint.throughput_last_30m?.p50);
  const uptimePercent = endpoint.uptime_last_30m;
  return {
    tag: endpoint.tag,
    providerName: endpoint.provider_name,
    ...(endpoint.quantization && endpoint.quantization !== "unknown"
      ? { quantization: endpoint.quantization }
      : {}),
    inputPrice,
    outputPrice,
    ...(cacheReadPrice === undefined ? {} : { cacheReadPrice }),
    ...(contextTokens === undefined ? {} : { contextTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    zeroDataRetention: zeroDataRetention.has(endpoint.tag),
    tools: endpoint.supported_parameters?.includes("tools") ?? false,
    ...(uptimePercent === null || uptimePercent === undefined ? {} : { uptimePercent }),
    ...(latencyMs === undefined ? {} : { latencyMs }),
    ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
  };
}

const get = <S extends Schema.Codec<unknown, unknown, never, never>>(
  url: string,
  schema: S,
  apiKey?: string,
) =>
  HttpClientRequest.get(url).pipe(
    HttpClientRequest.acceptJson,
    apiKey === undefined ? (request) => request : HttpClientRequest.bearerToken(apiKey),
    HttpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
    Effect.timeout("15 seconds"),
  );

const isMissingModel = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "response" in error &&
  (error.response as { readonly status?: number } | undefined)?.status === 404;

/**
 * Every route OpenRouter has for a model, with its current rates. The lists are public; a key only
 * adds the speed figures, so a refused key still leaves the rates.
 */
export const readOpenRouterRoutes = Effect.fn("readOpenRouterRoutes")(function* (input: {
  readonly modelId: string;
  readonly apiKey?: string | undefined;
}) {
  const modelPath = input.modelId.split("/").map(encodeURIComponent).join("/");
  const url = `${API_BASE}/models/${modelPath}/endpoints`;
  const publicEndpoints = get(url, EndpointsResponse);
  const [endpoints, retention] = yield* Effect.all(
    [
      (input.apiKey === undefined
        ? publicEndpoints
        : get(url, EndpointsResponse, input.apiKey).pipe(Effect.catch(() => publicEndpoints))
      ).pipe(
        Effect.mapError(
          (cause) =>
            new OpenRouterRoutesError({
              detail: isMissingModel(cause)
                ? `OpenRouter has no model named ${input.modelId}.`
                : "OpenRouter could not list this model's providers.",
              cause,
            }),
        ),
      ),
      get(`${API_BASE}/endpoints/zdr`, ZeroDataRetentionResponse).pipe(
        Effect.mapError(
          (cause) =>
            new OpenRouterRoutesError({
              detail: "OpenRouter could not list its zero-data-retention providers.",
              cause,
            }),
        ),
      ),
    ],
    { concurrency: 2 },
  );
  const zeroDataRetention = new Set(
    retention.data
      .filter((entry) => entry.model_id === endpoints.data.id && entry.safety_retention !== true)
      .map((entry) => entry.tag),
  );
  const result: OpenRouterRoutesResult = {
    modelId: endpoints.data.id,
    modelName: endpoints.data.name,
    routes: endpoints.data.endpoints.flatMap((endpoint) => {
      const route = toRoute(endpoint, zeroDataRetention);
      return route === undefined ? [] : [route];
    }),
  };
  return result;
});
