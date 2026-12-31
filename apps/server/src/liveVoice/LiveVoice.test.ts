import { assert, it } from "@effect/vitest";
import { LiveVoiceCallId } from "@t3tools/contracts/liveVoice";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LiveVoice from "./LiveVoice.ts";

it.effect("reads a key kept in a password manager again for every call", () => {
  const sentKeys: Array<string | undefined> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      sentKeys.push(request.headers.authorization);
      return HttpClientResponse.fromWeb(request, Response.json({ transport: { sdp: "answer" } }));
    }),
  );
  let stored: string | undefined;
  let held: { readonly value: string | undefined } | undefined;
  const secrets = SecretResolver.SecretResolver.of({
    read: () => Effect.sync(() => [(held ??= { value: stored }).value]),
    label: () => Effect.succeed("Work"),
    invalidate: () =>
      Effect.sync(() => {
        held = undefined;
      }),
  });
  return Effect.gen(function* () {
    const liveVoice = yield* LiveVoice.LiveVoice;
    const call = liveVoice
      .call({
        callId: LiveVoiceCallId.make("call"),
        offerSdp: "offer",
        voiceInstructions: "voice",
        workerInstructions: "worker",
        tools: [],
        openAiVoice: "marin",
      })
      .pipe(Stream.runCollect);

    const locked = yield* Effect.flip(call);
    assert.strictEqual(locked.reason, "openAiKey");

    // A header cannot hold it, and Node's complaint would quote the whole key to the client.
    stored = "sk-first\nsk-second";
    const malformed = yield* Effect.flip(call);
    assert.strictEqual(malformed.reason, "openAiKey");
    assert.isUndefined(malformed.cause);
    assert.deepEqual(sentKeys, []);

    stored = "sk-unlocked";
    assert.deepEqual([...(yield* call)], [{ type: "answer", sdp: "answer" }]);
    assert.deepEqual(sentKeys, ["Bearer sk-unlocked"]);
  }).pipe(
    Effect.provide(
      LiveVoice.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProviderInstanceRegistry.layerEmpty,
            ServerSettings.ServerSettingsService.layerTest({
              cloudSpeechCredentials: {
                openai: {
                  provider: SecretProviderId.make("work"),
                  reference: "op://Work/OpenAI/key",
                },
              },
            }),
            Layer.succeed(SecretResolver.SecretResolver, secrets),
            Layer.succeed(HttpClient.HttpClient, http),
          ),
        ),
      ),
    ),
  );
});
