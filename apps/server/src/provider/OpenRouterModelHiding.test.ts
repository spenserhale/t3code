import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as OpenRouterModelHiding from "./OpenRouterModelHiding.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderRegistryMock from "./testUtils/providerRegistryMock.ts";

const instanceId = ProviderInstanceId.make("opencode");
const FAVORITE = "openrouter/openai/gpt-6";
const PINNED = "openrouter/deepseek-coding";
const OTHER = "ollama-cloud/deepseek-v4.1";

it.effect("hides OpenRouter's models once each, and leaves the user's choices alone", () => {
  const offered: { slug: string }[] = [];
  const offer = (...slugs: string[]) => offered.push(...slugs.map((slug) => ({ slug })));
  const layerRegistry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
      ...registry,
      getProviders: Effect.sync(() => [
        { instanceId, models: [...offered] } as unknown as ServerProvider,
      ]),
    })),
  ).pipe(Layer.provide(ProviderRegistryMock.layer()));

  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const hidden = Effect.map(settings.getSettings, (current) =>
      (current.providerModelPreferences?.[instanceId]?.hiddenModels ?? []).toSorted(),
    );
    const show = (model: string) =>
      settings.updateSettings({
        setModelsHidden: [{ provider: instanceId, model, hidden: false }],
      });
    const hiding = yield* OpenRouterModelHiding.make;

    // Chosen while OpenRouter is still off, so the models arrive already hidden.
    yield* hiding.set(instanceId, true);
    offer(OTHER, PINNED, FAVORITE, "openrouter/a/one");
    yield* hiding.hideNew;
    assert.deepEqual(yield* hidden, ["openrouter/a/one"]);

    // One the user turns on stays on, also after a restart, while later ones start hidden.
    offer("openrouter/a/two");
    yield* hiding.hideNew;
    yield* show("openrouter/a/one");
    const restarted = yield* OpenRouterModelHiding.make;
    offer("openrouter/a/three");
    yield* restarted.hideNew;
    assert.isTrue(yield* restarted.isOn(instanceId));
    assert.deepEqual(yield* hidden, ["openrouter/a/three", "openrouter/a/two"]);

    // Off shows them all and stops; on again brings the same choice back.
    yield* restarted.set(instanceId, false);
    offer("openrouter/a/four");
    yield* restarted.hideNew;
    assert.deepEqual(yield* hidden, []);
    yield* restarted.set(instanceId, true);
    assert.deepEqual(yield* hidden, [
      "openrouter/a/four",
      "openrouter/a/three",
      "openrouter/a/two",
    ]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        layerRegistry,
        ServerSettings.layerTest({ favorites: [{ provider: instanceId, model: FAVORITE }] }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-openrouter-hiding-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );
});
