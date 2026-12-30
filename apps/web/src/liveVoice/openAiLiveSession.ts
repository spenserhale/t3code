import type { LiveVoiceCallEvent, LiveVoiceReply } from "@t3tools/contracts/liveVoice";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const LiveEvent = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literals(["session.input_transcript.delta", "session.output_transcript.delta"]),
      delta: Schema.String,
      start_ms: Schema.Number,
      end_ms: Schema.Number,
    }),
    Schema.Struct({ type: Schema.Literal("session.closed") }),
    Schema.Struct({
      type: Schema.Literal("response.event"),
      event: Schema.Union([
        Schema.Struct({
          type: Schema.Literals([
            "response.created",
            "response.completed",
            "response.failed",
            "response.incomplete",
          ]),
          response: Schema.Struct({ id: Schema.String }),
        }),
        Schema.Struct({
          type: Schema.Literal("response.output_item.done"),
          item: Schema.Struct({
            type: Schema.Literal("function_call"),
            call_id: Schema.String,
            name: Schema.String,
            arguments: Schema.String,
          }),
        }),
      ]),
    }),
  ]),
);
const decodeLiveEvent = Schema.decodeUnknownOption(LiveEvent);
const decodeArguments = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** OpenAI marks no end of an utterance, so a pause this long starts a new caption. */
const CAPTION_PAUSE_MS = 1_500;
/** Appended context is limited to 500 tokens, which this stays under in any script. */
const MAX_SAY_BYTES = 1_400;

const clipBytes = (text: string) =>
  // Streaming leaves out a character cut in half at the end.
  new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, MAX_SAY_BYTES), {
    stream: true,
  });

/**
 * Speaks the Live API's data-channel protocol for a call on an API key, in the events and replies
 * a call through the server uses.
 */
export function createOpenAiLiveSession({
  send,
  onEvent,
  onClosed,
}: {
  readonly send: (message: string) => void;
  readonly onEvent: (event: LiveVoiceCallEvent) => void;
  readonly onClosed: () => void;
}) {
  const captions = { user: { text: "", endMs: 0 }, assistant: { text: "", endMs: 0 } };
  const responding = new Set<string>();
  const pendingCalls = new Set<string>();
  let hasResults = false;

  const settle = () => {
    if (responding.size > 0 || pendingCalls.size > 0) return;
    // OpenAI refuses to continue until every call of the response has its result.
    if (hasResults) {
      hasResults = false;
      send(JSON.stringify({ type: "response.create" }));
    } else {
      onEvent({ type: "working", working: false });
    }
  };

  return {
    receive: (message: unknown) => {
      const decoded = Option.getOrNull(decodeLiveEvent(message));
      if (decoded === null) return;
      if (decoded.type === "session.closed") {
        onClosed();
        return;
      }
      if (decoded.type !== "response.event") {
        const role = decoded.type === "session.input_transcript.delta" ? "user" : "assistant";
        const caption = captions[role];
        if (caption.text !== "" && decoded.start_ms - caption.endMs > CAPTION_PAUSE_MS) {
          onEvent({ type: "caption", role, text: caption.text, done: true });
          caption.text = "";
        }
        const text = caption.text === "" ? decoded.delta.trimStart() : decoded.delta;
        caption.text += text;
        caption.endMs = decoded.end_ms;
        onEvent({ type: "caption", role, text, done: false });
        return;
      }
      const { event } = decoded;
      switch (event.type) {
        case "response.created":
          responding.add(event.response.id);
          onEvent({ type: "working", working: true });
          return;
        case "response.output_item.done":
          pendingCalls.add(event.item.call_id);
          onEvent({
            type: "toolCall",
            toolCallId: event.item.call_id,
            name: event.item.name,
            arguments: Option.getOrUndefined(decodeArguments(event.item.arguments)),
          });
          return;
        default:
          responding.delete(event.response.id);
          settle();
      }
    },
    reply: (value: LiveVoiceReply) => {
      if (value.type === "say") {
        send(
          JSON.stringify({
            type: "session.commentary.append",
            delegation_id: null,
            content: clipBytes(value.text),
          }),
        );
        return;
      }
      send(
        JSON.stringify({
          type: "response.item.create",
          item: {
            type: "function_call_output",
            call_id: value.toolCallId,
            output: value.success ? value.output : JSON.stringify({ error: value.output }),
          },
        }),
      );
      pendingCalls.delete(value.toolCallId);
      hasResults = true;
      settle();
    },
  };
}
