import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

// The client owns the prompts and the thread tools, and runs each tool with its own connections,
// so one call can reach threads on every machine the client is connected to. The server only runs
// the voice session and carries tool calls and captions.

export const LiveVoiceCallId = TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("LiveVoiceCallId"),
);
export type LiveVoiceCallId = typeof LiveVoiceCallId.Type;

export const LiveVoiceTool = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  description: Schema.String.check(Schema.isMaxLength(2_000)),
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
});
export type LiveVoiceTool = typeof LiveVoiceTool.Type;

export const LiveVoiceCallInput = Schema.Struct({
  callId: LiveVoiceCallId,
  offerSdp: Schema.String.check(Schema.isMaxLength(100_000)),
  /** For the model that listens and speaks. */
  voiceInstructions: Schema.String.check(Schema.isMaxLength(8_000)),
  /** For the background model that uses the tools. */
  workerInstructions: Schema.String.check(Schema.isMaxLength(8_000)),
  tools: Schema.Array(LiveVoiceTool).check(Schema.isMaxLength(32)),
  /**
   * Runs the call on the environment's OpenAI API key, with this voice. Its stream ends after the
   * answer, and everything else travels on the WebRTC data channel. Without it, Codex runs the call
   * on the ChatGPT plan with the account's voice.
   */
  openAiVoice: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type LiveVoiceCallInput = typeof LiveVoiceCallInput.Type;

export const LiveVoiceCallEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("answer"), sdp: Schema.String }),
  /** `text` is the next piece while `done` is false, and the whole utterance once it is true. */
  Schema.Struct({
    type: Schema.Literal("caption"),
    role: Schema.Literals(["user", "assistant"]),
    text: Schema.String,
    done: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCall"),
    toolCallId: Schema.String,
    name: Schema.String,
    arguments: Schema.Unknown,
  }),
  Schema.Struct({ type: Schema.Literal("working"), working: Schema.Boolean }),
]);
export type LiveVoiceCallEvent = typeof LiveVoiceCallEvent.Type;

export const LiveVoiceReply = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("toolResult"),
    toolCallId: Schema.String,
    output: Schema.String.check(Schema.isMaxLength(100_000)),
    success: Schema.Boolean,
  }),
  /** News for the voice to pass on when it next has a gap. */
  Schema.Struct({
    type: Schema.Literal("say"),
    text: Schema.String.check(Schema.isMaxLength(3_800)),
  }),
]);
export type LiveVoiceReply = typeof LiveVoiceReply.Type;

export const LiveVoiceReplyInput = Schema.Struct({
  callId: LiveVoiceCallId,
  reply: LiveVoiceReply,
});
export type LiveVoiceReplyInput = typeof LiveVoiceReplyInput.Type;

export const DEFAULT_OPENAI_LIVE_VOICE = "marin";

/** A device's choice for calls: the ChatGPT plan, or one environment's OpenAI API key. */
export const LiveVoicePreference = Schema.Struct({
  openAiEnvironmentId: Schema.NullOr(EnvironmentId),
  openAiVoice: Schema.String,
}).pipe(
  Schema.withDecodingDefault(
    Effect.succeed({ openAiEnvironmentId: null, openAiVoice: DEFAULT_OPENAI_LIVE_VOICE }),
  ),
);

/** The voices a ChatGPT account can use. The choice belongs to the account, not to a call. */
export const LiveVoiceAccountVoices = Schema.Struct({
  selected: Schema.String,
  voices: Schema.Array(
    Schema.Struct({
      voice: Schema.String,
      name: Schema.String,
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      accent: Schema.optionalKey(Schema.NullOr(Schema.String)),
      previewUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
export type LiveVoiceAccountVoices = typeof LiveVoiceAccountVoices.Type;

export const LiveVoiceSetAccountVoiceInput = Schema.Struct({
  voice: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type LiveVoiceSetAccountVoiceInput = typeof LiveVoiceSetAccountVoiceInput.Type;

export const LiveVoiceErrorReason = Schema.Literals([
  /** No enabled Codex account signed in with ChatGPT. */
  "unavailable",
  /** No OpenAI API key is saved on the environment, or OpenAI refuses it. */
  "openAiKey",
  "startFailed",
  "ended",
  "callNotFound",
  "voices",
]);
export type LiveVoiceErrorReason = typeof LiveVoiceErrorReason.Type;

const LIVE_VOICE_ERROR_MESSAGES = {
  unavailable: "Voice needs a Codex provider signed in with ChatGPT.",
  openAiKey: "Voice needs a working OpenAI API key.",
  startFailed: "The voice call could not start.",
  ended: "The voice call ended.",
  callNotFound: "That voice call has ended.",
  voices: "ChatGPT’s voices could not be loaded or changed.",
} as const satisfies Record<LiveVoiceErrorReason, string>;

export class LiveVoiceError extends Schema.TaggedError<LiveVoiceError>()("LiveVoiceError", {
  reason: LiveVoiceErrorReason,
  /** The provider's own explanation, such as a reached usage limit. */
  detail: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    const message = LIVE_VOICE_ERROR_MESSAGES[this.reason];
    return this.detail ? `${message} ${this.detail}` : message;
  }
}
