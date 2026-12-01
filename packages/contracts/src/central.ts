import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  EnvironmentId,
  ForwardCompatibleOptional,
  IsoDateTime,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelFavorites, UsageModelPriceOverride } from "./settings.ts";

/**
 * Fork-only. Servers that serve these advertise the `central` capability.
 * @public Used by the server and client-runtime from the next tasks on.
 */
export const CENTRAL_WS_METHODS = {
  subscribe: "central.subscribe",
  write: "central.write",
  syncNow: "central.syncNow",
  configure: "central.configure",
} as const;

/**
 * Where a central server answers a linked machine's pull, admitted by the link's own session.
 * @public
 */
export const CENTRAL_LINK_ROUTE = "/api/links/central";
/** @public */
export const CENTRAL_MAX_NAMESPACES = 32;
/** @public */
export const CENTRAL_MAX_VALUE_BYTES = 256 * 1024;
/**
 * The only namespace the server reads itself: the setting defaults of every machine.
 * @public
 */
export const CENTRAL_DEFAULTS_NAMESPACE = "defaults";

/** Also a file name on the central server, so it must not reach outside its folder. */
export const CentralNamespace = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z][A-Za-z0-9]{0,40}$/),
);
export type CentralNamespace = typeof CentralNamespace.Type;

/** Opaque to the server except for `defaults`; each feature decodes its own. */
export const CentralValue = Schema.Record(Schema.String, Schema.Unknown);
export type CentralValue = typeof CentralValue.Type;

export const CentralDocument = Schema.Struct({
  revision: PositiveInt,
  updatedAt: IsoDateTime,
  value: CentralValue,
});
export type CentralDocument = typeof CentralDocument.Type;

export const CentralDocuments = Schema.Record(CentralNamespace, CentralDocument);
export type CentralDocuments = typeof CentralDocuments.Type;

/** The revision a machine already holds of each namespace. */
export const CentralRevisions = Schema.Record(CentralNamespace, PositiveInt);
export type CentralRevisions = typeof CentralRevisions.Type;

export const CentralPullResult = Schema.Struct({ documents: CentralDocuments });
export type CentralPullResult = typeof CentralPullResult.Type;

/** Setting defaults. An unreadable one is dropped, so a newer machine cannot break an older one. */
export const CentralDefaults = Schema.Struct({
  favorites: ForwardCompatibleOptional(ModelFavorites),
  usagePriceOverrides: ForwardCompatibleOptional(
    Schema.Record(TrimmedNonEmptyString, UsageModelPriceOverride),
  ),
  usageModelAliases: ForwardCompatibleOptional(
    Schema.Record(TrimmedNonEmptyString, TrimmedNonEmptyString),
  ),
});
export type CentralDefaults = typeof CentralDefaults.Type;

export const CentralRef = Schema.Struct({ environmentId: EnvironmentId, label: Schema.String });
export type CentralRef = typeof CentralRef.Type;

/** What a machine holds: its own documents when it is central, else the copy it last pulled. */
export const CentralState = Schema.Struct({
  role: Schema.Literals(["none", "central", "follower"]),
  /** The machine it follows. Null when it is central, or follows none. */
  central: Schema.NullOr(CentralRef),
  lastPulledAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  documents: CentralDocuments,
});
export type CentralState = typeof CentralState.Type;

/** @public */
export const EMPTY_CENTRAL_STATE: CentralState = {
  role: "none",
  central: null,
  lastPulledAt: null,
  lastError: null,
  documents: {},
};

export class CentralError extends Schema.TaggedError<CentralError>()("CentralError", {
  reason: Schema.Literals([
    "unavailable",
    "not-central",
    "not-linked",
    "too-large",
    "too-many",
    "storage",
  ]),
  message: Schema.String,
}) {}

export const CentralSubscribeInput = Schema.Struct({});
export type CentralSubscribeInput = typeof CentralSubscribeInput.Type;

export const CentralWriteInput = Schema.Struct({
  namespace: CentralNamespace,
  value: CentralValue,
});
export type CentralWriteInput = typeof CentralWriteInput.Type;

export const CentralSyncNowInput = Schema.Struct({});
export type CentralSyncNowInput = typeof CentralSyncNowInput.Type;

export const CentralConfigureInput = Schema.Union([
  Schema.Struct({ action: Schema.Literal("become-central") }),
  Schema.Struct({ action: Schema.Literal("follow"), environmentId: EnvironmentId }),
  Schema.Struct({ action: Schema.Literal("stop") }),
]);
export type CentralConfigureInput = typeof CentralConfigureInput.Type;

const error = Schema.Union([CentralError, EnvironmentAuthorizationError]);

/** @public */
export const WsCentralSubscribeRpc = Rpc.make(CENTRAL_WS_METHODS.subscribe, {
  payload: CentralSubscribeInput,
  success: CentralState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * Central only. The last write to a namespace wins.
 * @public
 */
export const WsCentralWriteRpc = Rpc.make(CENTRAL_WS_METHODS.write, {
  payload: CentralWriteInput,
  success: CentralDocument,
  error,
});

/**
 * Pulls from central at once, then answers with what this machine holds.
 * @public
 */
export const WsCentralSyncNowRpc = Rpc.make(CENTRAL_WS_METHODS.syncNow, {
  payload: CentralSyncNowInput,
  success: CentralState,
  error,
});

/** @public */
export const WsCentralConfigureRpc = Rpc.make(CENTRAL_WS_METHODS.configure, {
  payload: CentralConfigureInput,
  success: CentralState,
  error,
});
