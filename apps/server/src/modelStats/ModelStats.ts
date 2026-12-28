import {
  type ModelStatRow,
  ModelStatsMetric,
  type ModelStatsSnapshot,
  type ModelStatsSource,
} from "@t3tools/contracts/modelStats";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as Settings from "../serverSettings.ts";
import { CODING_AGENTS_PAGE_URL, parseCodingAgentsPage } from "./codingAgentsPage.ts";
import { INTELLIGENCE_API_URL, parseIntelligencePage } from "./intelligenceApi.ts";

const MAX_AGE_MS = Duration.toMillis(Duration.hours(24));
const RETRY_AFTER_MS = Duration.toMillis(Duration.minutes(15));
const REQUEST_TIMEOUT = Duration.seconds(20);
const MAX_INTELLIGENCE_PAGES = 20;
const USER_AGENT = "T3Code-ModelStats/1";

class ModelStatsFetchError extends Schema.TaggedError<ModelStatsFetchError>()(
  "ModelStatsFetchError",
  {
    source: ModelStatsMetric,
    reason: Schema.Literals(["key", "network", "status", "timeout", "parse"]),
    httpStatus: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  static fromRequest(
    source: ModelStatsMetric,
    cause: HttpClientError.HttpClientError | Cause.TimeoutError,
  ): ModelStatsFetchError {
    if (Cause.isTimeoutError(cause)) {
      return new ModelStatsFetchError({ source, reason: "timeout", cause });
    }
    switch (cause.reason._tag) {
      case "StatusCodeError":
        return new ModelStatsFetchError({
          source,
          reason: "status",
          httpStatus: cause.reason.response.status,
          cause,
        });
      case "DecodeError":
      case "EmptyBodyError":
        return new ModelStatsFetchError({ source, reason: "parse", cause });
      default:
        return new ModelStatsFetchError({ source, reason: "network", cause });
    }
  }

  override get message(): string {
    const status = this.httpStatus === undefined ? "" : ` ${this.httpStatus}`;
    return `Could not refresh the ${this.source} model stats (${this.reason}${status}).`;
  }
}

interface SourceState {
  readonly status: ModelStatsSource["status"];
  readonly rows: ReadonlyArray<ModelStatRow>;
  readonly fetchedAt?: string;
  readonly fetchedAtMs?: number;
  readonly triedAtMs?: number;
  /** The intelligence key last tried; a different one is read at once. */
  readonly key?: string | undefined;
}

const isDue = (state: SourceState, now: number, key: string | undefined) =>
  state.triedAtMs === undefined ||
  state.key !== key ||
  (state.status === "failed"
    ? now - state.triedAtMs >= RETRY_AFTER_MS
    : now - (state.fetchedAtMs ?? state.triedAtMs) >= MAX_AGE_MS);

const toSource = (state: SourceState): ModelStatsSource => ({
  status: state.status,
  ...(state.fetchedAt === undefined ? {} : { fetchedAt: state.fetchedAt }),
  rows: state.rows,
});

const MISSING_KEY: ModelStatsSource = { status: "missingKey", rows: [] };

export class ModelStats extends Context.Service<
  ModelStats,
  {
    /** Benchmark rows, read from Artificial Analysis when missing or stale; never fails. */
    readonly get: Effect.Effect<ModelStatsSnapshot>;
  }
>()("t3/modelStats/ModelStats") {}

/** @public */
export const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const settings = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;

  const send = <A>(
    source: ModelStatsMetric,
    request: HttpClientRequest.HttpClientRequest,
    body: (
      response: HttpClientResponse.HttpClientResponse,
    ) => Effect.Effect<A, HttpClientError.HttpClientError>,
  ) =>
    http.execute(request.pipe(HttpClientRequest.setHeader("User-Agent", USER_AGENT))).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(body),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((cause) => ModelStatsFetchError.fromRequest(source, cause)),
    );

  const readCodingAgents = send(
    "codingAgent",
    HttpClientRequest.get(CODING_AGENTS_PAGE_URL).pipe(
      HttpClientRequest.setHeader("Accept", "text/html"),
    ),
    (response) => response.text,
  ).pipe(
    Effect.flatMap((html) =>
      Result.match(parseCodingAgentsPage(html), {
        onSuccess: Effect.succeed,
        onFailure: (cause) =>
          Effect.fail(new ModelStatsFetchError({ source: "codingAgent", reason: "parse", cause })),
      }),
    ),
  );

  const readIntelligence = Effect.fn("ModelStats.readIntelligence")(function* (key: string) {
    const rows: Array<ModelStatRow> = [];
    for (let page = 1; page <= MAX_INTELLIGENCE_PAGES; page += 1) {
      const body = yield* send(
        "intelligence",
        HttpClientRequest.get(INTELLIGENCE_API_URL).pipe(
          HttpClientRequest.setUrlParam("page", String(page)),
          HttpClientRequest.setHeader("Accept", "application/json"),
          HttpClientRequest.setHeader("x-api-key", key),
        ),
        (response) => response.json,
      ).pipe(
        // A redirect would carry the key header to wherever it points.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      );
      const parsed = parseIntelligencePage(body, page);
      if (Result.isFailure(parsed)) {
        return yield* new ModelStatsFetchError({
          source: "intelligence",
          reason: "parse",
          cause: parsed.failure,
        });
      }
      rows.push(...parsed.success.rows);
      if (!parsed.success.hasMore) break;
    }
    if (rows.length === 0) {
      return yield* new ModelStatsFetchError({ source: "intelligence", reason: "parse" });
    }
    return rows;
  });

  const makeSource = Effect.fnUntraced(function* (source: ModelStatsMetric) {
    const state = yield* Ref.make<SourceState>({ status: "ok", rows: [] });
    // Callers that arrive during a read wait for it and take its answer.
    const lock = yield* Semaphore.make(1);
    return (
      key: string | undefined,
      read: Effect.Effect<ReadonlyArray<ModelStatRow>, ModelStatsFetchError>,
    ) =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        if (!isDue(current, yield* Clock.currentTimeMillis, key)) return current;
        const result = yield* Effect.result(read);
        const now = yield* Clock.currentTimeMillis;
        const next: SourceState = Result.isSuccess(result)
          ? {
              status: "ok",
              rows: result.success,
              fetchedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
              fetchedAtMs: now,
              triedAtMs: now,
              key,
            }
          : { ...current, status: "failed", triedAtMs: now, key };
        if (Result.isFailure(result)) {
          // Only bounded fields: the cause holds the request, and with it the key.
          yield* Effect.logWarning("Could not refresh model stats").pipe(
            Effect.annotateLogs({
              source,
              reason: result.failure.reason,
              ...(result.failure.httpStatus === undefined
                ? {}
                : { httpStatus: result.failure.httpStatus }),
            }),
          );
        }
        yield* Ref.set(state, next);
        return next;
      }).pipe(lock.withPermits(1));
  });

  const codingAgent = yield* makeSource("codingAgent");
  const intelligence = yield* makeSource("intelligence");

  const intelligenceKey = settings.getSettings.pipe(
    Effect.flatMap(({ artificialAnalysisApiKey: configured }) =>
      configured === ""
        ? Effect.succeedNone
        : requireSettingsSecret(secrets, configured).pipe(Effect.asSome),
    ),
    Effect.mapError(
      (cause) => new ModelStatsFetchError({ source: "intelligence", reason: "key", cause }),
    ),
  );

  const readIntelligenceSource = intelligenceKey.pipe(
    Effect.result,
    Effect.flatMap((lookup) => {
      if (Result.isFailure(lookup)) {
        return intelligence(undefined, Effect.fail(lookup.failure)).pipe(Effect.map(toSource));
      }
      return Option.match(lookup.success, {
        onNone: () => Effect.succeed(MISSING_KEY),
        onSome: (key) => intelligence(key, readIntelligence(key)).pipe(Effect.map(toSource)),
      });
    }),
  );

  const get = Effect.fn("ModelStats.get")(function* () {
    const [codingAgentSource, intelligenceSource] = yield* Effect.all(
      [codingAgent(undefined, readCodingAgents).pipe(Effect.map(toSource)), readIntelligenceSource],
      { concurrency: "unbounded" },
    );
    return { codingAgent: codingAgentSource, intelligence: intelligenceSource };
  });

  return ModelStats.of({ get: get() });
});

export const layer = Layer.effect(ModelStats, make).pipe(Layer.provide(SecretResolverLayer.layer));

const UNAVAILABLE: ModelStatsSnapshot = {
  codingAgent: { status: "failed", rows: [] },
  intelligence: { status: "failed", rows: [] },
};

/** For transports that run without the service, as some test harnesses do. */
export const getIfProvided = (service: Option.Option<ModelStats["Service"]>) =>
  Option.match(service, {
    onNone: () => Effect.succeed(UNAVAILABLE),
    onSome: (modelStats) => modelStats.get,
  });
