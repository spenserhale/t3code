import {
  OPENROUTER_ALIAS_ID,
  OpenRouterRouteSort,
  type OpenRouterAlias,
  type OpenRouterAliasesResult,
  type OpenRouterAliasSaveInput,
  type OpenRouterRoute,
} from "@t3tools/contracts/openRouterRoutes";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Jsonc from "jsonc-parser";

import { OpenRouterRoutesError, readOpenRouterRoutes } from "./openRouterRoutes.ts";

/** OpenCode's global config files; it reads both and new entries go in the first that exists. */
const CONFIG_FILES = ["opencode.json", "opencode.jsonc"] as const;
const ALIASES_PATH = ["providers", "openrouter", "models"] as const;
/** Some routes allow answers nearly as long as their context, which leaves a prompt no room. */
const MAX_OUTPUT_TOKENS = 131_072;

const optionalNumber = Schema.optionalKey(Schema.Finite);
const AliasEntry = Schema.Struct({
  modelID: Schema.String,
  name: Schema.optionalKey(Schema.String),
  body: Schema.Struct({
    provider: Schema.Struct({
      only: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
      sort: Schema.optionalKey(Schema.Unknown),
      zdr: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  cost: Schema.optionalKey(
    Schema.Struct({
      input: optionalNumber,
      output: optionalNumber,
      cache: Schema.optionalKey(Schema.Struct({ read: optionalNumber })),
    }),
  ),
});
const decodeAliasEntry = Schema.decodeUnknownOption(AliasEntry);
const isRouteSort = Schema.is(OpenRouterRouteSort);

function toAlias(id: string, entry: unknown): OpenRouterAlias | undefined {
  const decoded = Option.getOrUndefined(decodeAliasEntry(entry));
  if (decoded === undefined) return undefined;
  const { only, sort, zdr } = decoded.body.provider;
  const { input, output, cache } = decoded.cost ?? {};
  return {
    id,
    name: decoded.name ?? id,
    modelId: decoded.modelID,
    routes: only,
    ...(isRouteSort(sort) ? { sort } : {}),
    zeroDataRetention: zdr ?? false,
    ...(input === undefined ? {} : { inputPrice: input }),
    ...(output === undefined ? {} : { outputPrice: output }),
    ...(cache?.read === undefined ? {} : { cacheReadPrice: cache.read }),
  };
}

const highest = (values: ReadonlyArray<number>) => Math.max(...values);
const lowest = (values: ReadonlyArray<number | undefined>) => {
  const known = values.filter((value) => value !== undefined);
  return known.length === 0 ? undefined : Math.min(...known);
};

/**
 * What OpenCode needs to send this name to the chosen routes. Without its own prices and limits a
 * model name takes the catalog's, which are the cheapest route's and the largest route's.
 */
function toAliasEntry(alias: OpenRouterAliasSaveInput, routes: ReadonlyArray<OpenRouterRoute>) {
  const context = lowest(routes.map((route) => route.contextTokens));
  const output = Math.min(
    MAX_OUTPUT_TOKENS,
    lowest(routes.map((route) => route.maxOutputTokens)) ?? MAX_OUTPUT_TOKENS,
  );
  return {
    name: alias.name,
    modelID: alias.modelId,
    body: {
      provider: {
        only: routes.map((route) => route.tag),
        ...(alias.sort === undefined ? {} : { sort: alias.sort }),
        ...(alias.zeroDataRetention ? { zdr: true } : {}),
      },
    },
    cost: {
      input: highest(routes.map((route) => route.inputPrice)),
      output: highest(routes.map((route) => route.outputPrice)),
      cache: { read: highest(routes.map((route) => route.cacheReadPrice ?? route.inputPrice)) },
    },
    ...(context === undefined ? {} : { limit: { context, output: Math.min(output, context) } }),
  };
}

interface ConfigFile {
  readonly filePath: string;
  readonly contents: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly models: Readonly<Record<string, unknown>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The settings in a config file, or undefined when it does not parse. */
const parseConfig = (contents: string) => {
  const errors: Jsonc.ParseError[] = [];
  const config: unknown = Jsonc.parse(contents, errors, { allowTrailingComma: true });
  return errors.length === 0 && isRecord(config) ? config : undefined;
};

/** Whether a file keeps OpenCode from using OpenRouter. */
const isDenied = ({ disabled_providers: denied }: Readonly<Record<string, unknown>>) =>
  Array.isArray(denied) && denied.includes("openrouter");

/** Whether a file names the only providers OpenCode may use, and OpenRouter is not among them. */
const isLeftOut = ({ enabled_providers: allowed }: Readonly<Record<string, unknown>>) =>
  Array.isArray(allowed) && !allowed.includes("openrouter");

const edit = (contents: string, path: ReadonlyArray<string>, value: unknown) =>
  Jsonc.applyEdits(
    contents,
    Jsonc.modify(contents, [...path], value, {
      formattingOptions: {
        insertSpaces: !/^\t/m.test(contents),
        tabSize: /^( +)\S/m.exec(contents)?.[1]?.length ?? 2,
        eol: contents.includes("\r\n") ? "\r\n" : "\n",
      },
    }),
  );

/** Where OpenCode keeps the config that applies in every project. */
const openCodeConfigDirectory = Effect.fn("openCodeConfigDirectory")(function* (
  env: NodeJS.ProcessEnv,
) {
  const path = yield* Path.Path;
  if (env.OPENCODE_CONFIG_DIR) return env.OPENCODE_CONFIG_DIR;
  const configHome =
    env.XDG_CONFIG_HOME ||
    path.join(env.HOME || env.USERPROFILE || (yield* HostProcess.HomeDirectory), ".config");
  return path.join(configHome, "opencode");
});

const readConfigFile = Effect.fn("readOpenCodeConfigFile")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.undefined
          : new OpenRouterRoutesError({ detail: `Could not read ${filePath}.`, cause }),
    }),
  );
  if (contents === undefined) return undefined;
  const config = contents.trim() === "" ? {} : parseConfig(contents);
  // A file OpenCode cannot read either is not one to write to.
  if (config === undefined) {
    return yield* new OpenRouterRoutesError({
      detail: `${filePath} is not valid JSON. Fix it, then try again.`,
    });
  }
  let models: unknown = config;
  for (const key of ALIASES_PATH) models = isRecord(models) ? models[key] : undefined;
  return {
    filePath,
    contents,
    config,
    models: isRecord(models) ? models : {},
  } satisfies ConfigFile;
});

/** Reads and edits the OpenRouter model names in one OpenCode instance's global config. */
export const makeOpenRouterAliases = Effect.fn("makeOpenRouterAliases")(function* (input: {
  readonly environment: NodeJS.ProcessEnv;
}) {
  const path = yield* Path.Path;
  const directory = yield* openCodeConfigDirectory(input.environment);
  const editing = yield* Semaphore.make(1);

  const readFiles = Effect.forEach(CONFIG_FILES, (name) =>
    readConfigFile(path.join(directory, name)),
  ).pipe(Effect.map((files) => files.filter((file) => file !== undefined)));

  const configPathOf = (files: ReadonlyArray<ConfigFile>) =>
    (files.find((file) => Object.keys(file.models).length > 0) ?? files[0])?.filePath ??
    path.join(directory, CONFIG_FILES[0]);

  const toResult = (files: ReadonlyArray<ConfigFile>): OpenRouterAliasesResult => {
    const aliases = new Map<string, OpenRouterAlias>();
    for (const file of files) {
      for (const [id, entry] of Object.entries(file.models)) {
        const alias = toAlias(id, entry);
        if (alias !== undefined && !aliases.has(id)) aliases.set(id, alias);
      }
    }
    return {
      aliases: [...aliases.values()],
      configPath: configPathOf(files),
      turnedOff: files.some(({ config }) => isDenied(config) || isLeftOut(config)),
    };
  };

  const list = Effect.map(readFiles, toResult);

  const write = Effect.fn("writeOpenCodeConfigFile")(function* (
    filePath: string,
    contents: string,
  ) {
    // The user's whole OpenCode setup is in here, so an edit that went wrong must not land.
    if (parseConfig(contents) === undefined) {
      return yield* new OpenRouterRoutesError({
        detail: `Could not edit ${filePath} without breaking it, so it was left as it was.`,
      });
    }
    yield* writeFileStringAtomically({
      filePath,
      contents: contents.endsWith("\n") ? contents : `${contents}\n`,
    }).pipe(
      Effect.mapError(
        (cause) => new OpenRouterRoutesError({ detail: `Could not write ${filePath}.`, cause }),
      ),
    );
  });

  const save = Effect.fn("saveOpenRouterAlias")(function* (
    alias: OpenRouterAliasSaveInput,
    apiKey: string | undefined,
  ) {
    if (!OPENROUTER_ALIAS_ID.test(alias.id)) {
      return yield* new OpenRouterRoutesError({ detail: `"${alias.id}" cannot be a model name.` });
    }
    // Rates and routes move daily, so save what OpenRouter lists now rather than what was shown.
    const offered = yield* readOpenRouterRoutes({ modelId: alias.modelId, apiKey });
    const routes: OpenRouterRoute[] = [];
    for (const tag of new Set(alias.routes)) {
      const route = offered.routes.find((candidate) => candidate.tag === tag);
      if (route === undefined) {
        return yield* new OpenRouterRoutesError({
          detail: `OpenRouter no longer lists ${tag} for ${alias.modelId}.`,
        });
      }
      if (alias.zeroDataRetention && !route.zeroDataRetention) {
        return yield* new OpenRouterRoutesError({
          detail: `${tag} is not a zero-data-retention route.`,
        });
      }
      routes.push(route);
    }

    const files = yield* readFiles;
    const previousId = alias.previousId ?? alias.id;
    const taken = files.some((file) => alias.id in file.models);
    if (taken && alias.previousId !== alias.id) {
      return yield* new OpenRouterRoutesError({
        detail: `OpenCode already has a model named openrouter/${alias.id}.`,
      });
    }
    const holder = files.find((file) => previousId in file.models);
    const filePath = holder?.filePath ?? configPathOf(files);
    const before = files.find((file) => file.filePath === filePath)?.contents ?? "";
    // Keep what the entry holds that this never writes, such as variants.
    const kept = holder?.models[previousId];
    const next = toAliasEntry(alias, routes);
    const entry = isRecord(kept)
      ? { ...kept, ...next, body: { ...(isRecord(kept.body) ? kept.body : {}), ...next.body } }
      : next;
    let contents = before.trim() === "" ? "{}" : before;
    if (holder !== undefined && previousId !== alias.id) {
      contents = edit(contents, [...ALIASES_PATH, previousId], undefined);
    }
    yield* write(filePath, edit(contents, [...ALIASES_PATH, alias.id], entry));
    return yield* list;
  }, editing.withPermit);

  const remove = Effect.fn("removeOpenRouterAlias")(function* (id: string) {
    for (const file of yield* readFiles) {
      // Only names made for pinning routes; the rest of the config is not this feature's.
      if (toAlias(id, file.models[id]) === undefined) continue;
      yield* write(file.filePath, edit(file.contents, [...ALIASES_PATH, id], undefined));
    }
    return yield* list;
  }, editing.withPermit);

  const turnOn = Effect.gen(function* () {
    for (const file of yield* readFiles) {
      let contents = file.contents;
      // Whole lists: the editor garbles a file when it removes the last item of one.
      for (const [key, change] of [
        ["disabled_providers", isDenied(file.config)],
        ["enabled_providers", isLeftOut(file.config)],
      ] as const) {
        const listed = file.config[key];
        if (!change || !Array.isArray(listed)) continue;
        const others = listed.filter((provider) => provider !== "openrouter");
        const next = key === "enabled_providers" ? [...others, "openrouter"] : others;
        contents = edit(contents, [key], next);
      }
      if (contents !== file.contents) yield* write(file.filePath, contents);
    }
    return yield* list;
  }).pipe(editing.withPermit);

  return { list, save, remove, turnOn };
});
