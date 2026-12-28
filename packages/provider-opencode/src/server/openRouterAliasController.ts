import type { OpenRouterAliasSaveInput } from "@t3tools/contracts/openRouterRoutes";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as HttpClient from "effect/http/HttpClient";

import { makeOpenRouterAliases } from "./openRouterAliases.ts";
import { OpenRouterRoutesError, readOpenRouterRoutes } from "./openRouterRoutes.ts";
import { readSubscriptionKeys } from "./subscriptionKeys.ts";

/** Pins OpenRouter routes to model names for one OpenCode instance. */
export const makeOpenRouterAliasController = Effect.fn("makeOpenRouterAliasController")(
  function* (input: {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
    readonly serverUrl: string;
    readonly environment: NodeJS.ProcessEnv;
    /** Whether the user lets this environment use the instance's stored keys. */
    readonly usageAccess: Effect.Effect<boolean>;
    /** Undefined while the installed OpenCode cannot be asked. */
    readonly generation: Effect.Effect<"v1" | "v2" | undefined>;
    readonly refresh: Effect.Effect<ServerProvider>;
  }) {
    const context = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
    >();
    const config = yield* makeOpenRouterAliases({ environment: input.environment });

    const run = <A, R extends FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>(
      effect: Effect.Effect<A, OpenRouterRoutesError, R>,
    ) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: input.driver,
              instanceId: input.instanceId,
              detail: cause.detail,
              cause,
            }),
        ),
        Effect.provideContext(context),
      );

    const requireEditableConfig = Effect.gen(function* () {
      if (input.serverUrl.trim()) {
        return yield* new OpenRouterRoutesError({
          detail: "This OpenCode runs on its own server. Edit the config on that machine.",
        });
      }
      const generation = yield* input.generation;
      if (generation !== "v2") {
        return yield* new OpenRouterRoutesError({
          detail:
            generation === "v1"
              ? "Pinning OpenRouter providers needs OpenCode 2."
              : "OpenCode did not start, so its version is unknown.",
        });
      }
    });

    // The key only adds speed figures, so a login that cannot be read costs nothing else.
    const apiKey = Effect.flatMap(input.usageAccess, (allowed) =>
      allowed && !input.serverUrl.trim()
        ? readSubscriptionKeys(
            input.environment,
            "openrouter",
            input.environment.OPENROUTER_API_KEY,
          ).pipe(
            Effect.timeout("5 seconds"),
            Effect.map((keys) => Option.getOrUndefined(keys)?.[0]),
            Effect.orElseSucceed(() => undefined),
          )
        : Effect.undefined,
    );

    // OpenCode rereads its config a few seconds after a change, and up to ten after it sat idle.
    const waitForModels = (settled: (slugs: ReadonlyArray<string>) => boolean) =>
      input.refresh.pipe(
        Effect.map((provider) => settled(provider.models.map((model) => model.slug))),
        Effect.repeat({ until: Boolean, schedule: Schedule.spaced("1 second") }),
        Effect.timeoutOption("25 seconds"),
        Effect.map(Option.getOrElse(() => false)),
      );

    const controller: NonNullable<ProviderInstance["openRouterAliases"]> = {
      routes: (modelId) =>
        run(Effect.flatMap(apiKey, (key) => readOpenRouterRoutes({ modelId, apiKey: key }))),
      list: run(Effect.andThen(requireEditableConfig, config.list)),
      save: (alias: OpenRouterAliasSaveInput) =>
        run(
          Effect.gen(function* () {
            yield* requireEditableConfig;
            const { aliases, turnedOff } = yield* config.save(alias, yield* apiKey);
            const listed =
              !turnedOff &&
              (yield* waitForModels((slugs) => slugs.includes(`openrouter/${alias.id}`)));
            return { aliases, listed };
          }),
        ),
      remove: (id) =>
        run(
          Effect.gen(function* () {
            yield* requireEditableConfig;
            const result = yield* config.remove(id);
            if (!result.turnedOff) {
              yield* waitForModels((slugs) => !slugs.includes(`openrouter/${id}`));
            }
            return result;
          }),
        ),
      turnOn: run(
        Effect.gen(function* () {
          yield* requireEditableConfig;
          const result = yield* config.turnOn;
          yield* waitForModels((slugs) => slugs.some((slug) => slug.startsWith("openrouter/")));
          return result;
        }),
      ),
    };
    return controller;
  },
);
