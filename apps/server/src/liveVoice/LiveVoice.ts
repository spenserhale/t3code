import {
  LiveVoiceError,
  type LiveVoiceCallEvent,
  type LiveVoiceCallId,
  type LiveVoiceCallInput,
  type LiveVoiceReplyInput,
} from "@t3tools/contracts";
import type { LiveVoiceSession } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

export class LiveVoice extends Context.Service<
  LiveVoice,
  {
    /** The call lasts as long as the stream is consumed. */
    readonly call: (input: LiveVoiceCallInput) => Stream.Stream<LiveVoiceCallEvent, LiveVoiceError>;
    readonly reply: (input: LiveVoiceReplyInput) => Effect.Effect<void, LiveVoiceError>;
  }
>()("t3/liveVoice/LiveVoice") {}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const calls = new Map<LiveVoiceCallId, LiveVoiceSession>();

  const pickVoice = Effect.fn("LiveVoice.pickVoice")(function* () {
    for (const instance of yield* registry.listInstances) {
      if (!instance.enabled || instance.startLiveVoice === undefined) continue;
      const { auth } = yield* instance.snapshot.getSnapshot;
      if (auth.status === "authenticated" && auth.type === "chatgpt")
        return instance.startLiveVoice;
    }
    return yield* new LiveVoiceError({ reason: "unavailable" });
  });

  const call: LiveVoice["Service"]["call"] = ({ callId, ...input }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const startLiveVoice = yield* pickVoice();
        const session = yield* startLiveVoice(input);
        yield* Effect.acquireRelease(
          Effect.sync(() => calls.set(callId, session)),
          () => Effect.sync(() => calls.delete(callId)),
        );
        return session.events;
      }).pipe(Effect.withSpan("LiveVoice.call")),
    );

  const reply = Effect.fn("LiveVoice.reply")(function* (input: LiveVoiceReplyInput) {
    const session = calls.get(input.callId);
    if (session === undefined) return yield* new LiveVoiceError({ reason: "callNotFound" });
    yield* session.reply(input.reply);
  });

  return LiveVoice.of({ call, reply });
});

export const layer = Layer.effect(LiveVoice, make);
