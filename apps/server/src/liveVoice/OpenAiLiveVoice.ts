import { LiveVoiceError, type LiveVoiceCallInput } from "@t3tools/contracts/liveVoice";
import { DEFAULT_TEXT_GENERATION_MODEL } from "@t3tools/contracts/model";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const SESSIONS_URL = "https://api.openai.com/v1/live/sessions";
const MODEL = "gpt-live-1.2";
const MAX_DETAIL_CHARS = 500;

const Answer = Schema.Struct({ transport: Schema.Struct({ sdp: Schema.String }) });
const Refusal = Schema.Struct({ error: Schema.Struct({ message: Schema.String }) });

/**
 * Starts a GPT-Live session on an OpenAI API key and returns its SDP answer. OpenAI runs the
 * background model too. The key stays here: the client only gets the media and event channels.
 */
export const startOpenAiLiveVoice = Effect.fn("OpenAiLiveVoice.start")(
  function* (key: string, voice: string, input: Omit<LiveVoiceCallInput, "callId">) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* HttpClientRequest.post(SESSIONS_URL).pipe(
      HttpClientRequest.bearerToken(Redacted.make(key)),
      HttpClientRequest.bodyJsonUnsafe({
        session: {
          model: MODEL,
          instructions: input.voiceInstructions,
          audio: { output: { voice } },
          delegation: {
            type: "responses",
            responses: {
              model: DEFAULT_TEXT_GENERATION_MODEL,
              instructions: input.workerInstructions,
              reasoning: { effort: "low" },
              tool_choice: "auto",
              tools: input.tools.map(({ name, description, inputSchema }) => ({
                type: "function",
                name,
                description,
                parameters: inputSchema,
                strict: false,
              })),
            },
          },
        },
        transport: { type: "webrtc", sdp: input.offerSdp },
      }),
      http.execute,
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    );
    // OpenAI quotes part of a wrong key back, so its text is left out here.
    if (response.status === 401) return yield* new LiveVoiceError({ reason: "openAiKey" });
    if (response.status < 200 || response.status >= 300) {
      const { error } = yield* HttpClientResponse.schemaBodyJson(Refusal)(response);
      return yield* new LiveVoiceError({
        reason: "startFailed",
        detail: error.message.slice(0, MAX_DETAIL_CHARS),
      });
    }
    const { transport } = yield* HttpClientResponse.schemaBodyJson(Answer)(response);
    return transport.sdp;
  },
  Effect.timeout("30 seconds"),
  Effect.mapError((cause) =>
    cause._tag === "LiveVoiceError" ? cause : new LiveVoiceError({ reason: "startFailed", cause }),
  ),
);
