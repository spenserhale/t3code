import {
  CENTRAL_DEFAULTS_NAMESPACE,
  CENTRAL_MAX_NAMESPACES,
  CENTRAL_MAX_VALUE_BYTES,
  CentralDefaults,
  CentralDocument,
  CentralDocuments,
  CentralError,
  CentralNamespace,
  CentralRef,
  type CentralRevisions,
  type CentralState,
  CentralValue,
  EMPTY_CENTRAL_STATE,
  type EnvironmentId,
  IsoDateTime,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";

const RoleFile = Schema.Struct({ role: Schema.Literal("central") });
const CacheFile = Schema.Struct({
  central: CentralRef,
  lastPulledAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  documents: CentralDocuments,
});

// Not a namespace: names never start with an underscore.
const ROLE_FILE = "_role.json";

const decodeRole = Schema.decodeUnknownOption(Schema.fromJsonString(RoleFile));
const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(CacheFile));
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(CentralDocument));
const decodeNamespace = Schema.decodeUnknownOption(CentralNamespace);
const decodeDefaults = Schema.decodeUnknownOption(CentralDefaults);
const encodeRole = Schema.encodeUnknownEffect(fromJsonStringPretty(RoleFile));
const encodeCache = Schema.encodeUnknownEffect(fromJsonStringPretty(CacheFile));
const encodeDocument = Schema.encodeUnknownEffect(fromJsonStringPretty(CentralDocument));
const encodeValue = Schema.encodeUnknownEffect(Schema.fromJsonString(CentralValue));

/** The documents a machine does not hold at the same revision. A restored backup can go back. */
export const changedSince = (
  documents: CentralDocuments,
  revisions: CentralRevisions,
): CentralDocuments =>
  Object.fromEntries(
    Object.entries(documents).filter(([name, document]) => revisions[name] !== document.revision),
  );

export class CentralStore extends Context.Service<
  CentralStore,
  {
    readonly state: Effect.Effect<CentralState>;
    /** The state now, then each new one. */
    readonly changes: Stream.Stream<CentralState>;
    /** Setting defaults; empty while there is no central or it holds none. */
    readonly defaults: Effect.Effect<CentralDefaults>;
    readonly write: (
      namespace: CentralNamespace,
      value: CentralValue,
    ) => Effect.Effect<CentralDocument, CentralError>;
    readonly becomeCentral: Effect.Effect<void, CentralError>;
    readonly follow: (central: CentralRef) => Effect.Effect<void, CentralError>;
    readonly stop: Effect.Effect<void, CentralError>;
    /**
     * Adds what a pull from `from` brought; a pull brings only what changed. Nothing is recorded
     * for a machine this one no longer follows: a pull can end after another was chosen.
     */
    readonly recordPull: (
      from: EnvironmentId,
      documents: CentralDocuments,
    ) => Effect.Effect<void, CentralError>;
    readonly recordPullFailure: (
      from: EnvironmentId,
      message: string,
    ) => Effect.Effect<void, CentralError>;
  }
>()("t3/central/CentralStore") {}

export const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(stateDir, "central");
  const roleFile = path.join(directory, ROLE_FILE);
  const cacheFile = path.join(stateDir, "central-cache.json");
  const documentFile = (namespace: CentralNamespace) => path.join(directory, `${namespace}.json`);

  const failStorage = (cause: unknown) =>
    Effect.logWarning("Central server data could not be saved", cause).pipe(
      Effect.andThen(
        Effect.fail(
          new CentralError({
            reason: "storage",
            message:
              "Central server data could not be saved on this machine. The server log has details.",
          }),
        ),
      ),
    );

  // A missing or unreadable file reads as absent, so it can never stop the server from starting.
  const read = <A>(file: string, decode: (raw: unknown) => Option.Option<A>) =>
    fs.readFileString(file).pipe(
      Effect.map(decode),
      Effect.orElseSucceed(() => Option.none<A>()),
    );
  const save = (file: string, contents: Effect.Effect<string, Schema.SchemaError>) =>
    contents.pipe(
      Effect.flatMap((json) =>
        writeFileStringAtomically({ filePath: file, contents: `${json}\n` }),
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.catch(failStorage),
    );
  const saveDocument = (namespace: CentralNamespace, document: CentralDocument) =>
    save(documentFile(namespace), encodeDocument(document));
  const saveCache = (state: CentralState) =>
    state.central === null
      ? Effect.void
      : save(
          cacheFile,
          encodeCache({
            central: state.central,
            lastPulledAt: state.lastPulledAt,
            lastError: state.lastError,
            documents: state.documents,
          }),
        );
  const remove = (file: string) => fs.remove(file, { force: true }).pipe(Effect.catch(failStorage));

  const readDocuments = Effect.gen(function* () {
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    const documents: Record<string, CentralDocument> = {};
    for (const file of names) {
      if (file === ROLE_FILE || !file.endsWith(".json")) continue;
      const namespace = decodeNamespace(file.slice(0, -".json".length));
      if (Option.isNone(namespace)) continue;
      const document = yield* read(path.join(directory, file), decodeDocument);
      if (Option.isSome(document)) documents[namespace.value] = document.value;
    }
    return documents;
  });

  const load: Effect.Effect<CentralState> = Effect.gen(function* () {
    if (Option.isSome(yield* read(roleFile, decodeRole))) {
      return { ...EMPTY_CENTRAL_STATE, role: "central", documents: yield* readDocuments } as const;
    }
    const cache = yield* read(cacheFile, decodeCache);
    if (Option.isSome(cache)) return { role: "follower", ...cache.value } as const;
    return EMPTY_CENTRAL_STATE;
  });

  const ref = yield* SubscriptionRef.make(yield* load);
  const lock = yield* Semaphore.make(1);
  const state = SubscriptionRef.get(ref);
  // Once begun it ends, so a client that disconnects cannot leave the files ahead of the state.
  const mutate = <A>(effect: Effect.Effect<A, CentralError>) =>
    lock.withPermits(1)(Effect.uninterruptible(effect));

  return CentralStore.of({
    state,
    changes: SubscriptionRef.changes(ref),
    defaults: Effect.map(state, (current) =>
      Option.getOrElse(
        decodeDefaults(current.documents[CENTRAL_DEFAULTS_NAMESPACE]?.value ?? {}),
        () => ({}) as CentralDefaults,
      ),
    ),
    write: Effect.fn("CentralStore.write")(function* (
      namespace: CentralNamespace,
      value: CentralValue,
    ) {
      const current = yield* state;
      if (current.role !== "central") {
        return yield* new CentralError({
          reason: "not-central",
          message: "This machine is not the central server.",
        });
      }
      const existing = current.documents[namespace];
      if (
        existing === undefined &&
        Object.keys(current.documents).length >= CENTRAL_MAX_NAMESPACES
      ) {
        return yield* new CentralError({
          reason: "too-many",
          message: `The central server keeps at most ${CENTRAL_MAX_NAMESPACES} kinds of data.`,
        });
      }
      const json = yield* encodeValue(value).pipe(Effect.catch(failStorage));
      if (Buffer.byteLength(json, "utf8") > CENTRAL_MAX_VALUE_BYTES) {
        return yield* new CentralError({
          reason: "too-large",
          message: `That is over the ${CENTRAL_MAX_VALUE_BYTES / 1024} KB the central server keeps for it.`,
        });
      }
      const now = yield* DateTime.now;
      const document: CentralDocument = {
        // At least the time, so a document lost here never counts up to a revision a follower holds.
        revision: Math.max((existing?.revision ?? 0) + 1, DateTime.toEpochMillis(now)),
        updatedAt: DateTime.formatIso(now),
        value,
      };
      yield* saveDocument(namespace, document);
      yield* SubscriptionRef.set(ref, {
        ...current,
        documents: { ...current.documents, [namespace]: document },
      });
      return document;
    }, mutate),
    becomeCentral: mutate(
      Effect.gen(function* () {
        const current = yield* state;
        if (current.role === "central") return;
        yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.catch(failStorage));
        yield* Effect.forEach(Object.entries(current.documents), ([name, document]) =>
          saveDocument(name as CentralNamespace, document),
        );
        yield* save(roleFile, encodeRole({ role: "central" }));
        yield* remove(cacheFile);
        // Reads the folder, so data from an earlier time as central is kept.
        yield* SubscriptionRef.set(ref, yield* load);
      }),
    ),
    follow: Effect.fn("CentralStore.follow")(function* (central: CentralRef) {
      const current = yield* state;
      // Another machine's data is not this one's.
      const same = current.central?.environmentId === central.environmentId;
      const next: CentralState = {
        role: "follower",
        central,
        lastPulledAt: same ? current.lastPulledAt : null,
        lastError: null,
        documents: same ? current.documents : {},
      };
      yield* saveCache(next);
      // After the save: if that fails, this machine must still be central on its next start.
      yield* remove(roleFile);
      yield* SubscriptionRef.set(ref, next);
    }, mutate),
    stop: mutate(
      Effect.gen(function* () {
        yield* remove(roleFile);
        yield* remove(cacheFile);
        yield* SubscriptionRef.set(ref, EMPTY_CENTRAL_STATE);
      }),
    ),
    recordPull: Effect.fn("CentralStore.recordPull")(function* (
      from: EnvironmentId,
      documents: CentralDocuments,
    ) {
      const current = yield* state;
      if (current.central?.environmentId !== from) return;
      const next: CentralState = {
        ...current,
        lastPulledAt: DateTime.formatIso(yield* DateTime.now),
        lastError: null,
        documents: { ...current.documents, ...documents },
      };
      yield* saveCache(next);
      yield* SubscriptionRef.set(ref, next);
    }, mutate),
    recordPullFailure: Effect.fn("CentralStore.recordPullFailure")(function* (
      from: EnvironmentId,
      message: string,
    ) {
      const current = yield* state;
      if (current.central?.environmentId !== from) return;
      const next: CentralState = { ...current, lastError: message };
      yield* saveCache(next);
      yield* SubscriptionRef.set(ref, next);
    }, mutate),
  });
});

export const layer = Layer.effect(CentralStore, make);
