import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CENTRAL_DEFAULTS_NAMESPACE, CENTRAL_WS_METHODS } from "@t3tools/contracts/central";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerConfig from "../config.ts";
// The server's own layers, so this is what a live server builds.
import { layerCentral, layerRuntimeDependencies, layerServerSettings } from "../server.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CentralHandlers from "./CentralHandlers.ts";
import type * as CentralStore from "./CentralStore.ts";
import type * as CentralSync from "./CentralSync.ts";

// Settings first, as the runtime builds them: a store that only came after would never reach them.
const layerServer = layerCentral.pipe(
  Layer.provideMerge(layerServerSettings),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-central-wiring-" })),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => Effect.die(`unexpected request to ${request.url}`)),
    ),
  ),
  // Names this machine, which the server otherwise asks the operating system to do.
  Layer.provideMerge(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: { T3CODE_ENVIRONMENT_LABEL: "Wiring", T3CODE_ENVIRONMENT_MACHINE_KIND: "laptop" },
      }),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("the server hands one central store to its settings and to its clients' requests", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.start;
    const pushed = yield* (yield* settings.subscribeChanges).pipe(Stream.runHead, Effect.forkChild);
    const handlers = yield* CentralHandlers.make;
    yield* handlers[CENTRAL_WS_METHODS.configure]({ action: "become-central" });
    yield* handlers[CENTRAL_WS_METHODS.write]({
      namespace: CENTRAL_DEFAULTS_NAMESPACE,
      value: { usageModelAliases: { a: "b" } },
    });
    // Told of the change, not only reading the store when asked: what the start loaded is kept.
    const sent = Option.getOrThrow(yield* Fiber.join(pushed));
    assert.deepStrictEqual(sent.usageModelAliases, { a: "b" });
    assert.deepStrictEqual((yield* settings.getSettings).usageModelAliases, { a: "b" });

    // Refused by the sync, from the links it pulls over, and not for want of either.
    const refused = yield* Effect.flip(
      handlers[CENTRAL_WS_METHODS.configure]({
        action: "follow",
        environmentId: EnvironmentId.make("environment-studio"),
      }),
    );
    assert.strictEqual(refused._tag === "CentralError" && refused.reason, "not-linked");
  }).pipe(Effect.provide(layerServer)),
);

const providesCentral = <E, R>(
  _layer: Layer.Layer<CentralStore.CentralStore | CentralSync.CentralSync, E, R>,
) => undefined;

// `/ws` runs in what the runtime provides, and its handlers look both services up optionally. Only
// this call stops the runtime from losing one and answering every client as if it had no central.
providesCentral(layerRuntimeDependencies);
