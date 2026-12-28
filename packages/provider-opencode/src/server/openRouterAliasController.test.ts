import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import * as Jsonc from "jsonc-parser";

import { makeOpenRouterAliasController } from "./openRouterAliasController.ts";

const MODEL_ID = "deepseek/deepseek-v4.1-flash-1214";

const endpoint = (tag: string, overrides: Record<string, unknown> = {}) => ({
  tag,
  provider_name: tag.split("/")[0],
  quantization: "unknown",
  pricing: { prompt: "0.000000035", completion: "0.00000022", input_cache_read: "0.000000001" },
  context_length: 1_048_576,
  max_completion_tokens: 943_718,
  supported_parameters: ["tools"],
  uptime_last_30m: 99.5,
  latency_last_30m: null,
  throughput_last_30m: null,
  ...overrides,
});

const endpoints = [
  endpoint("fireworks/spot/flex"),
  endpoint("cloudflare", {
    pricing: { prompt: "0.0000001", completion: "0.0000004" },
    context_length: 262_144,
    max_completion_tokens: 65_536,
  }),
  endpoint("doubleword/us/fast"),
  // OpenRouter marks a price it cannot name with -1.
  endpoint("router", { pricing: { prompt: "-1", completion: "-1" } }),
];

const zeroDataRetention = [
  { model_id: MODEL_ID, tag: "fireworks/spot/flex", safety_retention: false },
  { model_id: MODEL_ID, tag: "cloudflare" },
  { model_id: MODEL_ID, tag: "doubleword/us/fast", safety_retention: true },
  { model_id: "someone/else", tag: "router" },
];

function openRouter(respond?: (request: HttpClientRequest.HttpClientRequest) => Response | void) {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = Layer.merge(
    NodeServices.layer,
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requests.push(request);
        const response =
          respond?.(request) ??
          (request.url.endsWith("/endpoints/zdr")
            ? Response.json({ data: zeroDataRetention })
            : Response.json({ data: { id: MODEL_ID, name: "DeepSeek V4.1 Flash", endpoints } }));
        return Effect.succeed(HttpClientResponse.fromWeb(request, response));
      }),
    ),
  );
  return { layer, requests };
}

const providerOffering = (...slugs: string[]) =>
  ({ models: slugs.map((slug) => ({ slug })) }) as unknown as ServerProvider;

const makeController = Effect.fn("makeController")(function* (
  options: {
    readonly config?: Record<string, string>;
    readonly serverUrl?: string;
    readonly generation?: "v1" | "v2";
    readonly usageAccess?: boolean;
    readonly refresh?: Effect.Effect<ServerProvider>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const directory = path.join(home, "opencode");
  if (options.config) {
    yield* fs.makeDirectory(directory, { recursive: true });
    for (const [name, contents] of Object.entries(options.config)) {
      yield* fs.writeFileString(path.join(directory, name), contents);
    }
  }
  const controller = yield* makeOpenRouterAliasController({
    driver: ProviderDriverKind.make("opencode"),
    instanceId: ProviderInstanceId.make("opencode"),
    serverUrl: options.serverUrl ?? "",
    environment: {
      XDG_CONFIG_HOME: home,
      OPENCODE_AUTH_CONTENT: '{"openrouter":{"type":"api","key":"sk-or-test"}}',
    },
    usageAccess: Effect.succeed(options.usageAccess ?? false),
    generation: Effect.succeed(options.generation ?? "v2"),
    refresh: options.refresh ?? Effect.succeed(providerOffering("openrouter/deepseek-coding")),
  });
  const read = (name: string) => fs.readFileString(path.join(directory, name));
  return {
    controller,
    directory,
    read,
    exists: (name: string) => fs.exists(path.join(directory, name)),
  };
});

const coding = {
  instanceId: ProviderInstanceId.make("opencode"),
  id: "deepseek-coding",
  name: "DeepSeek Coding",
  modelId: MODEL_ID,
  routes: ["fireworks/spot/flex", "cloudflare"],
  zeroDataRetention: true,
} as const;

describe("makeOpenRouterAliasController", () => {
  it.effect("lists each route's rates without a key", () => {
    const api = openRouter();
    return Effect.gen(function* () {
      const { controller } = yield* makeController();
      const { modelName, routes } = yield* controller.routes(MODEL_ID);

      assert.strictEqual(modelName, "DeepSeek V4.1 Flash");
      assert.deepStrictEqual(routes, [
        {
          tag: "fireworks/spot/flex",
          providerName: "fireworks",
          inputPrice: 0.035,
          outputPrice: 0.22,
          cacheReadPrice: 0.001,
          contextTokens: 1_048_576,
          maxOutputTokens: 943_718,
          zeroDataRetention: true,
          tools: true,
          uptimePercent: 99.5,
        },
        {
          tag: "cloudflare",
          providerName: "cloudflare",
          inputPrice: 0.1,
          outputPrice: 0.4,
          contextTokens: 262_144,
          maxOutputTokens: 65_536,
          zeroDataRetention: true,
          tools: true,
          uptimePercent: 99.5,
        },
        {
          tag: "doubleword/us/fast",
          providerName: "doubleword",
          inputPrice: 0.035,
          outputPrice: 0.22,
          cacheReadPrice: 0.001,
          contextTokens: 1_048_576,
          maxOutputTokens: 943_718,
          // Listed, but it keeps flagged prompts for a safety review.
          zeroDataRetention: false,
          tools: true,
          uptimePercent: 99.5,
        },
      ]);
      assert.isTrue(api.requests.every((request) => request.headers.authorization === undefined));
    }).pipe(Effect.scoped, Effect.provide(api.layer));
  });

  it.effect("reads speeds with the stored key only when usage access is allowed", () => {
    const api = openRouter((request) =>
      request.headers.authorization === undefined
        ? undefined
        : Response.json({
            data: {
              id: MODEL_ID,
              name: "DeepSeek V4.1 Flash",
              endpoints: [
                endpoint("fast", {
                  latency_last_30m: { p50: 251, p99: 900 },
                  throughput_last_30m: { p50: 568 },
                }),
              ],
            },
          }),
    );
    return Effect.gen(function* () {
      const { controller } = yield* makeController({ usageAccess: true });
      const { routes } = yield* controller.routes(MODEL_ID);
      assert.strictEqual(routes[0]?.latencyMs, 251);
      assert.strictEqual(routes[0]?.tokensPerSecond, 568);
      const signed = api.requests.filter((request) => request.headers.authorization !== undefined);
      assert.deepStrictEqual(
        signed.map((request) => request.headers.authorization),
        ["Bearer sk-or-test"],
      );
    }).pipe(Effect.scoped, Effect.provide(api.layer));
  });

  it.effect("still lists rates when OpenRouter refuses the key", () => {
    const api = openRouter((request) =>
      request.headers.authorization === undefined ? undefined : new Response(null, { status: 401 }),
    );
    return Effect.gen(function* () {
      const { controller } = yield* makeController({ usageAccess: true });
      assert.lengthOf((yield* controller.routes(MODEL_ID)).routes, 3);
    }).pipe(Effect.scoped, Effect.provide(api.layer));
  });

  it.effect("names a model OpenRouter does not have", () => {
    const api = openRouter((request) =>
      request.url.endsWith("/zdr") ? undefined : new Response(null, { status: 404 }),
    );
    return Effect.gen(function* () {
      const { controller } = yield* makeController();
      const error = yield* Effect.flip(controller.routes("nobody/nothing"));
      assert.strictEqual(error.detail, "OpenRouter has no model named nobody/nothing.");
    }).pipe(Effect.scoped, Effect.provide(api.layer));
  });

  it.effect("writes an alias into the existing config and keeps the rest of the file", () =>
    Effect.gen(function* () {
      const { controller, directory, read, exists } = yield* makeController({
        config: {
          "opencode.jsonc": `{
  // my own note
  "model": "openrouter/something",
  "providers": {
    "unlid": { "name": "Unlid" },
  },
}
`,
        },
      });
      const saved = yield* controller.save(coding);

      assert.isTrue(saved.listed);
      assert.deepStrictEqual(saved.aliases, [
        {
          id: "deepseek-coding",
          name: "DeepSeek Coding",
          modelId: MODEL_ID,
          routes: ["fireworks/spot/flex", "cloudflare"],
          zeroDataRetention: true,
          // The dearest pinned route, so a reported cost is never too low.
          inputPrice: 0.1,
          outputPrice: 0.4,
          // Cloudflare lists no cache price, so repeated input costs its input price.
          cacheReadPrice: 0.1,
        },
      ]);
      const contents = yield* read("opencode.jsonc");
      assert.include(contents, "// my own note");
      const config = Jsonc.parse(contents, [], { allowTrailingComma: true });
      assert.strictEqual(config.model, "openrouter/something");
      assert.deepStrictEqual(config.providers.unlid, { name: "Unlid" });
      assert.deepStrictEqual(config.providers.openrouter.models["deepseek-coding"], {
        name: "DeepSeek Coding",
        modelID: MODEL_ID,
        body: { provider: { only: ["fireworks/spot/flex", "cloudflare"], zdr: true } },
        cost: { input: 0.1, output: 0.4, cache: { read: 0.1 } },
        limit: { context: 262_144, output: 65_536 },
      });
      assert.isFalse(yield* exists("opencode.json"));
      const listed = yield* controller.list;
      assert.isTrue(listed.configPath.startsWith(directory));
      assert.isTrue(listed.configPath.endsWith("opencode.jsonc"));
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("creates opencode.json where OpenCode has no config", () =>
    Effect.gen(function* () {
      const { controller, read } = yield* makeController();
      yield* controller.save({ ...coding, sort: "throughput", zeroDataRetention: false });
      const config = Jsonc.parse(yield* read("opencode.json"));
      assert.deepStrictEqual(config.providers.openrouter.models["deepseek-coding"].body, {
        provider: { only: ["fireworks/spot/flex", "cloudflare"], sort: "throughput" },
      });
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("renames an alias in place and keeps fields it does not write", () =>
    Effect.gen(function* () {
      const { controller, read } = yield* makeController({
        config: {
          "opencode.json": `{
  "providers": {
    "openrouter": {
      "models": {
        "old": {
          "modelID": "${MODEL_ID}",
          "variants": { "high": {} },
          "body": { "temperature": 0, "provider": { "only": ["gone"] } }
        }
      }
    }
  }
}`,
        },
      });
      const saved = yield* controller.save({ ...coding, previousId: "old" });
      assert.deepStrictEqual(
        saved.aliases.map((alias) => alias.id),
        ["deepseek-coding"],
      );
      const models = Jsonc.parse(yield* read("opencode.json")).providers.openrouter.models;
      assert.deepStrictEqual(Object.keys(models), ["deepseek-coding"]);
      assert.deepStrictEqual(models["deepseek-coding"].variants, { high: {} });
      assert.strictEqual(models["deepseek-coding"].body.temperature, 0);
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("refuses what would not work and leaves the config as it was", () =>
    Effect.gen(function* () {
      const contents = `{ "providers": { "openrouter": { "models": { "taken": { "name": "Mine" } } } } }`;
      const { controller, read } = yield* makeController({ config: { "opencode.json": contents } });
      const detail = (alias: Partial<Parameters<typeof controller.save>[0]>) =>
        controller.save({ ...coding, ...alias }).pipe(
          Effect.flip,
          Effect.map((error) => error.detail),
        );

      assert.strictEqual(
        yield* detail({ id: "taken" }),
        "OpenCode already has a model named openrouter/taken.",
      );
      assert.strictEqual(
        yield* detail({ routes: ["gone"] }),
        `OpenRouter no longer lists gone for ${MODEL_ID}.`,
      );
      assert.strictEqual(
        yield* detail({ routes: ["doubleword/us/fast"] }),
        "doubleword/us/fast is not a zero-data-retention route.",
      );
      yield* controller.remove("taken");
      assert.strictEqual(yield* read("opencode.json"), contents);
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("does not touch a config it cannot parse", () =>
    Effect.gen(function* () {
      const { controller, directory, read } = yield* makeController({
        config: { "opencode.json": "{ broken" },
      });
      const error = yield* Effect.flip(controller.save(coding));
      assert.include(error.detail, "is not valid JSON");
      assert.include(error.detail, directory);
      assert.strictEqual(yield* read("opencode.json"), "{ broken");
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("removes an alias and says when OpenCode does not offer a saved one", () =>
    Effect.gen(function* () {
      const checked = yield* Deferred.make<void>();
      const { controller, read } = yield* makeController({
        refresh: Effect.as(Deferred.succeed(checked, undefined), providerOffering()),
      });
      const saving = yield* Effect.forkChild(controller.save(coding));
      yield* Deferred.await(checked);
      yield* TestClock.adjust("30 seconds");
      assert.isFalse((yield* Fiber.join(saving)).listed);

      assert.deepStrictEqual((yield* controller.remove(coding.id)).aliases, []);
      assert.deepStrictEqual(
        Jsonc.parse(yield* read("opencode.json")).providers.openrouter.models,
        {},
      );
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("removes one name of several without touching its neighbors", () =>
    Effect.gen(function* () {
      const entry = `{ "modelID": "${MODEL_ID}", "body": { "provider": { "only": ["cloudflare"] } } }`;
      const { controller, read } = yield* makeController({
        config: {
          "opencode.jsonc": `{
  "providers": {
    // my routes
    "openrouter": {
      "models": {
        "a": ${entry},
        "b": ${entry},
        "c": ${entry}, // last
      },
    },
  },
}
`,
        },
      });
      for (const [id, left] of [
        ["c", ["a", "b"]],
        ["a", ["b"]],
      ] as const) {
        const { aliases } = yield* controller.remove(id);
        assert.deepStrictEqual(
          aliases.map((alias) => alias.id),
          [...left],
        );
      }
      assert.include(yield* read("opencode.jsonc"), "// my routes");
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("turns OpenRouter on where the config keeps OpenCode from using it", () =>
    Effect.gen(function* () {
      const { controller, read } = yield* makeController({
        config: {
          "opencode.jsonc": `{
  // off since November
  "disabled_providers": ["ollama", "openrouter"],
  "enabled_providers": ["anthropic"]
}
`,
        },
        refresh: Effect.succeed(providerOffering("openrouter/deepseek-coding")),
      });
      // Nothing to wait for: OpenCode offers none of these until it is turned on.
      assert.isFalse((yield* controller.save(coding)).listed);
      yield* controller.remove(coding.id);
      assert.isTrue((yield* controller.list).turnedOff);
      assert.isFalse((yield* controller.turnOn).turnedOff);
      const contents = yield* read("opencode.jsonc");
      assert.include(contents, "// off since November");
      assert.deepStrictEqual(Jsonc.parse(contents), {
        disabled_providers: ["ollama"],
        enabled_providers: ["anthropic", "openrouter"],
        providers: { openrouter: { models: {} } },
      });
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );

  it.effect("needs an OpenCode 2 that this environment runs", () =>
    Effect.gen(function* () {
      const old = yield* makeController({ generation: "v1" });
      assert.strictEqual(
        (yield* Effect.flip(old.controller.list)).detail,
        "Pinning OpenRouter providers needs OpenCode 2.",
      );
      const external = yield* makeController({ serverUrl: "http://remote.example:4096" });
      assert.include(
        (yield* Effect.flip(external.controller.save(coding))).detail,
        "its own server",
      );
    }).pipe(Effect.scoped, Effect.provide(openRouter().layer)),
  );
});
