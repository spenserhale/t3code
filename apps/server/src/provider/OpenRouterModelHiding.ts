import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

type HidingError = ServerSettingsError | PlatformError.PlatformError;

/** Keeps OpenRouter's hundreds of models out of the pickers until the user turns some on. */
export class OpenRouterModelHiding extends Context.Service<
  OpenRouterModelHiding,
  {
    readonly isOn: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
    /** On hides every model but favorites; off shows them all. On again restores the user's choice. */
    readonly set: (instanceId: ProviderInstanceId, on: boolean) => Effect.Effect<void, HidingError>;
    /** Hides the models that OpenRouter added since the last call. */
    readonly hideNew: Effect.Effect<void, HidingError>;
  }
>()("t3/provider/OpenRouterModelHiding") {}

/**
 * `known` holds the models already hidden once, or kept from the start. The user decides about
 * those, so one turned on again stays on.
 */
const HidingState = Schema.Record(
  ProviderInstanceId,
  Schema.Struct({ on: Schema.Boolean, known: Schema.Array(Schema.String) }),
);
type HidingState = typeof HidingState.Type;
const HidingStateJson = Schema.fromJsonString(HidingState);
const decodeState = Schema.decodeEffect(HidingStateJson);
const encodeState = Schema.encodeEffect(HidingStateJson);

/** OpenRouter's own ids name a vendor, as in `openrouter/openai/gpt-6`; pinned names have no slash. */
const isCatalogModel = (slug: string) => /^openrouter\/[^/]+\//.test(slug);

export const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const lock = yield* Semaphore.make(1);
  const filePath = path.join(stateDir, "openrouter-models.json");

  let state: HidingState = yield* fileSystem.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("{}"),
    ),
    Effect.flatMap(decodeState),
    Effect.catch((cause) =>
      Effect.logWarning("Could not read which OpenRouter models are hidden", { cause }).pipe(
        Effect.as({}),
      ),
    ),
  );

  const save = Effect.fnUntraced(function* (
    instanceId: ProviderInstanceId,
    entry: HidingState[ProviderInstanceId],
  ) {
    const next = { ...state, [instanceId]: entry };
    const contents = yield* encodeState(next).pipe(Effect.orDie);
    yield* writeFileStringAtomically({ filePath, contents }).pipe(Effect.provideContext(files));
    state = next;
  });

  const setHidden = (
    instanceId: ProviderInstanceId,
    models: ReadonlyArray<string>,
    hidden: boolean,
  ) =>
    models.length === 0
      ? Effect.void
      : settings.updateSettings({
          setModelsHidden: models.map((model) => ({ provider: instanceId, model, hidden })),
        });

  const newModels = Effect.fnUntraced(function* (
    instanceId: ProviderInstanceId,
    known: ReadonlySet<string>,
  ) {
    const provider = (yield* registry.getProviders).find((p) => p.instanceId === instanceId);
    return (provider?.models ?? [])
      .map((model) => model.slug)
      .filter((slug) => isCatalogModel(slug) && !known.has(slug));
  });

  // Hidden before it is recorded: a crash between the two hides the same models again.
  const hideUnknown = Effect.fnUntraced(function* (
    instanceId: ProviderInstanceId,
    known: ReadonlySet<string>,
  ) {
    const found = yield* newModels(instanceId, known);
    yield* setHidden(instanceId, found, true);
    return [...known, ...found];
  });

  const hideNew = Effect.gen(function* () {
    for (const [id, entry] of Object.entries(state)) {
      if (!entry.on) continue;
      const instanceId = ProviderInstanceId.make(id);
      const known = yield* hideUnknown(instanceId, new Set(entry.known));
      if (known.length > entry.known.length) yield* save(instanceId, { on: true, known });
    }
  }).pipe(lock.withPermits(1), Effect.withSpan("OpenRouterModelHiding.hideNew"));

  const set = Effect.fn("OpenRouterModelHiding.set")(function* (
    instanceId: ProviderInstanceId,
    on: boolean,
  ) {
    const entry = state[instanceId];
    if ((entry?.on ?? false) === on) return;
    const current = yield* settings.getSettings;
    if (on) {
      const favorites = (current.favorites ?? [])
        .filter((favorite) => favorite.provider === instanceId)
        .map((favorite) => favorite.model);
      const kept = new Set([...(entry?.known ?? []), ...favorites.filter(isCatalogModel)]);
      yield* save(instanceId, { on, known: yield* hideUnknown(instanceId, kept) });
      return;
    }
    const hidden = (current.providerModelPreferences?.[instanceId]?.hiddenModels ?? []).filter(
      isCatalogModel,
    );
    yield* setHidden(instanceId, hidden, false);
    yield* save(instanceId, {
      on,
      known: (entry?.known ?? []).filter((slug) => !hidden.includes(slug)),
    });
  }, lock.withPermits(1));

  return OpenRouterModelHiding.of({
    isOn: Effect.fn("OpenRouterModelHiding.isOn")((instanceId: ProviderInstanceId) =>
      Effect.sync(() => state[instanceId]?.on ?? false),
    ),
    set,
    hideNew,
  });
});

export const layer = Layer.effect(
  OpenRouterModelHiding,
  Effect.gen(function* () {
    const hiding = yield* make;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    // OpenCode's model list arrives after startup, and may first arrive in part.
    yield* Stream.merge(Stream.succeed(undefined), registry.streamChanges).pipe(
      Stream.runForEach(() =>
        hiding.hideNew.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not hide new OpenRouter models", { cause }),
          ),
        ),
      ),
      forkParked,
    );
    return hiding;
  }),
);
