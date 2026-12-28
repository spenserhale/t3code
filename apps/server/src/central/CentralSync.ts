import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CENTRAL_LINK_ROUTE,
  CENTRAL_MAX_NAMESPACES,
  CENTRAL_MAX_VALUE_BYTES,
  type CentralDocuments,
  CentralError,
  type CentralRef,
  CentralRevisions,
} from "@t3tools/contracts/central";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { forkParked } from "../serverActivation.ts";
import * as CentralStore from "./CentralStore.ts";

const STARTUP_DELAY = Duration.seconds(10);
/** Also keeps the link inside its 30-day idle expiry. */
const PULL_INTERVAL = Duration.hours(24);
/** Every kind of data at its limit, with room for what surrounds each value. */
const MAX_PULL_BYTES = CENTRAL_MAX_NAMESPACES * (CENTRAL_MAX_VALUE_BYTES + 1024);

/** Why a pull brought nothing, worded for this machine's status. */
class CentralPullError extends Schema.TaggedError<CentralPullError>()("CentralPullError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/**
 * Follows the machine this one took as its central server. It pulls soon after the server starts,
 * when asked, and once a day; a pull that fails keeps the copy held and records why.
 */
export class CentralSync extends Context.Service<
  CentralSync,
  {
    /** Pulls at once. Never fails: the store records why a pull did. */
    readonly syncNow: Effect.Effect<void>;
    /** Takes a linked machine as this one's central server, then pulls from it. */
    readonly follow: (environmentId: EnvironmentId) => Effect.Effect<void, CentralError>;
  }
>()("t3/central/CentralSync") {}

const encodeRevisions = Schema.encodeEffect(Schema.fromJsonString(CentralRevisions));
const decodeResult = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ documents: Schema.Record(Schema.String, Schema.Unknown) })),
);
const decodeRefusal = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

const unreachable = (label: string, cause: unknown) =>
  new CentralPullError({ message: `${label} did not answer.`, cause });

const fromStatus = (status: number, code: string | undefined, label: string) => {
  if (status === 409) {
    return new CentralPullError({
      message: `${label} is not a central server. Turn it on there, or stop following it.`,
    });
  }
  // An address that stopped serving the route, as after a downgrade there.
  if (status === 404) {
    return new CentralPullError({
      message: `${label} runs a T3 Code version without a central server. Update it.`,
    });
  }
  if (status === 401 || status === 403) {
    return new CentralPullError({
      message:
        code === "linked_environments_off"
          ? `${label} has linked environments turned off. If it runs an older T3 Code version, update it or turn them on in its Settings → Labs.`
          : `${label} refused the sync. Its link may have been revoked there; link it again.`,
    });
  }
  return new CentralPullError({ message: `${label} answered HTTP ${status}.` });
};

export const make = Effect.fn("CentralSync.make")(function* (
  options: { readonly autoStart: boolean } = { autoStart: true },
) {
  const store = yield* CentralStore.CentralStore;
  const links = yield* PeerLinks.PeerLinks;
  // A redirect would hand another address the link's token, or have its answer believed.
  const httpClient = HttpClient.transform(yield* HttpClient.HttpClient, (response) =>
    Effect.provideService(response, FetchHttpClient.RequestInit, { redirect: "manual" }),
  );
  const lock = yield* Semaphore.make(1);

  /** Asks the central server for what it holds at another revision than the copy here. */
  const pull = Effect.fn("CentralSync.pull")(function* (
    { environmentId, label }: CentralRef,
    copy: CentralDocuments,
  ) {
    if (links.disabled !== undefined) {
      return yield* new CentralPullError({ message: links.disabled });
    }
    if (Option.isNone(yield* links.get(environmentId))) {
      return yield* new CentralPullError({
        message: `This machine is no longer linked to ${label}. Link it again, or stop following it.`,
      });
    }
    const { url, token, capabilities } = yield* links.resolve(environmentId);
    if (capabilities.central !== true) return yield* fromStatus(404, undefined, label);
    const timeout = PeerLinks.probeTimeout(url);
    const since = yield* encodeRevisions(Record.map(copy, (document) => document.revision)).pipe(
      Effect.orDie,
    );
    const response = yield* HttpClient.withScope(httpClient)
      .execute(
        HttpClientRequest.get(`${url}${CENTRAL_LINK_ROUTE}?${new URLSearchParams({ since })}`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
        ),
      )
      .pipe(
        Effect.timeout(timeout),
        Effect.mapError((cause) => unreachable(label, cause)),
        Effect.tapError((error) => links.recordOutcome(environmentId, { error: error.message })),
      );
    if (response.status !== 200) {
      // A refusal whose body never arrives is still the refusal its status names.
      const refusal = yield* response.json.pipe(
        Effect.timeout(timeout),
        Effect.map(decodeRefusal),
        Effect.orElseSucceed(() => Option.none()),
      );
      const failure = fromStatus(response.status, Option.getOrUndefined(refusal)?.error, label);
      // Turned off as a central server, it still answered: the link works.
      yield* links.recordOutcome(environmentId, {
        error: response.status === 409 ? null : failure.message,
      });
      return yield* failure;
    }
    yield* links.recordOutcome(environmentId, { error: null });
    // A peer renews a link each time it is used, and says when it now ends.
    const renewed = Option.flatMap(
      Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
      DateTime.make,
    );
    if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
    let bytes = 0;
    const body = yield* response.stream.pipe(
      Stream.takeUntil((chunk) => (bytes += chunk.byteLength) > MAX_PULL_BYTES),
      Stream.decodeText,
      Stream.mkString,
      // A peer that sends headers and then stalls must not hold up every later pull.
      Effect.timeout(timeout),
      Effect.mapError((cause) => unreachable(label, cause)),
    );
    if (bytes > MAX_PULL_BYTES) {
      return yield* new CentralPullError({
        message: `${label} sent more than a central server keeps.`,
      });
    }
    const { documents } = yield* decodeResult(body).pipe(
      Effect.mapError(
        (cause) =>
          new CentralPullError({
            message: `${label} answered in a shape this version cannot read. Update both machines.`,
            cause,
          }),
      ),
    );
    yield* store.recordPull(environmentId, CentralStore.readableDocuments(documents));
  }, Effect.scoped);

  const syncNow = store.state.pipe(
    Effect.flatMap(({ central, documents }) =>
      central === null
        ? Effect.void
        : pull(central, documents).pipe(
            Effect.catch((error) => store.recordPullFailure(central.environmentId, error.message)),
            Effect.ignore({ log: true }),
          ),
    ),
    lock.withPermits(1),
    Effect.withSpan("CentralSync.syncNow"),
  );

  const follow = Effect.fn("CentralSync.follow")(function* (environmentId: EnvironmentId) {
    const link = yield* links
      .get(environmentId)
      .pipe(
        Effect.mapError((error) => new CentralError({ reason: "storage", message: error.message })),
      );
    if (Option.isNone(link)) {
      return yield* new CentralError({
        reason: "not-linked",
        message: "Link to that machine first, under Linked environments.",
      });
    }
    yield* store.follow({ environmentId, label: link.value.label });
    yield* syncNow;
  });

  if (options.autoStart) {
    yield* forkParked(
      Effect.sleep(STARTUP_DELAY).pipe(
        Effect.andThen(
          syncNow.pipe(
            // A pull that breaks must not end the ones after it, which keep the link alive.
            Effect.ignoreCause({ log: true }),
            Effect.repeat(Schedule.spaced(PULL_INTERVAL)),
          ),
        ),
      ),
    );
  }

  return CentralSync.of({ syncNow, follow });
});

export const layer = Layer.effect(CentralSync, make());
