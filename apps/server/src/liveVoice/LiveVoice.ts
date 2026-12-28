import {
  LiveVoiceError,
  type LiveVoiceAccountVoices,
  type LiveVoiceCallEvent,
  type LiveVoiceCallId,
  type LiveVoiceCallInput,
  type LiveVoiceReplyInput,
} from "@t3tools/contracts/liveVoice";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import { CloudSpeechApiKey } from "@t3tools/contracts/speech";
import type { LiveVoiceSession } from "@t3tools/provider-core/server/driver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { startOpenAiLiveVoice } from "./OpenAiLiveVoice.ts";

const isApiKey = Schema.is(CloudSpeechApiKey);

export class LiveVoice extends Context.Service<
  LiveVoice,
  {
    /** The call lasts as long as the stream is consumed, or on an API key until the client hangs up. */
    readonly call: (input: LiveVoiceCallInput) => Stream.Stream<LiveVoiceCallEvent, LiveVoiceError>;
    readonly reply: (input: LiveVoiceReplyInput) => Effect.Effect<void, LiveVoiceError>;
    readonly accountVoices: Effect.Effect<LiveVoiceAccountVoices, LiveVoiceError>;
    readonly setAccountVoice: (voice: string) => Effect.Effect<void, LiveVoiceError>;
  }
>()("t3/liveVoice/LiveVoice") {}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const calls = new Map<LiveVoiceCallId, LiveVoiceSession>();

  const pickVoice = Effect.fn("LiveVoice.pickVoice")(function* () {
    for (const instance of yield* registry.listInstances) {
      if (!instance.enabled || instance.liveVoice === undefined) continue;
      const { auth } = yield* instance.snapshot.getSnapshot;
      if (auth.status === "authenticated" && auth.type === "chatgpt") return instance.liveVoice;
    }
    return yield* new LiveVoiceError({ reason: "unavailable" });
  });

  const resolveOpenAiKey = Effect.fn("LiveVoice.resolveOpenAiKey")(function* () {
    const { openai } = (yield* settings.getSettings).cloudSpeechCredentials;
    // The resolver also keeps a failed read, which would outlast unlocking the password manager.
    if (openai && isSecretReference(openai)) yield* secrets.invalidate([openai]);
    return yield* requireSettingsSecret(secrets, openai);
  });

  const callOnApiKey = Effect.fn("LiveVoice.callOnApiKey")(function* (
    voice: string,
    input: LiveVoiceCallInput,
  ) {
    const key = yield* resolveOpenAiKey().pipe(
      Effect.mapError((cause) => new LiveVoiceError({ reason: "openAiKey", cause })),
    );
    if (!isApiKey(key)) return yield* new LiveVoiceError({ reason: "openAiKey" });
    const sdp = yield* startOpenAiLiveVoice(key, voice, input).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    return Stream.make<[LiveVoiceCallEvent]>({ type: "answer", sdp });
  });

  const callOnPlan = Effect.fn("LiveVoice.callOnPlan")(function* ({
    callId,
    ...input
  }: LiveVoiceCallInput) {
    const { start } = yield* pickVoice();
    const session = yield* start(input);
    yield* Effect.acquireRelease(
      Effect.sync(() => calls.set(callId, session)),
      () => Effect.sync(() => calls.delete(callId)),
    );
    return session.events;
  });

  const reply = Effect.fn("LiveVoice.reply")(function* (input: LiveVoiceReplyInput) {
    const session = calls.get(input.callId);
    if (session === undefined) return yield* new LiveVoiceError({ reason: "callNotFound" });
    yield* session.reply(input.reply);
  });

  const setAccountVoice = Effect.fn("LiveVoice.setAccountVoice")(function* (voice: string) {
    const account = yield* pickVoice();
    yield* account.setAccountVoice(voice);
  });

  return LiveVoice.of({
    call: (input) =>
      Stream.unwrap(
        input.openAiVoice === undefined
          ? callOnPlan(input)
          : callOnApiKey(input.openAiVoice, input),
      ),
    reply,
    accountVoices: pickVoice().pipe(Effect.flatMap(({ accountVoices }) => accountVoices)),
    setAccountVoice,
  });
});

export const layer = Layer.effect(LiveVoice, make);
