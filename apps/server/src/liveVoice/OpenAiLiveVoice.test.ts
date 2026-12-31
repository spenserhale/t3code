import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { startOpenAiLiveVoice } from "./OpenAiLiveVoice.ts";

const input = {
  offerSdp: "offer",
  voiceInstructions: "voice",
  workerInstructions: "worker",
  tools: [{ name: "list_threads", description: "List", inputSchema: { type: "object" } }],
};

const start = (status: number, body: unknown, requests: Array<Request> = []) =>
  startOpenAiLiveVoice("sk-test-key", "marin", input).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        HttpClientRequest.toWeb(request).pipe(
          Effect.orDie,
          Effect.map((web) => {
            requests.push(web);
            return HttpClientResponse.fromWeb(request, Response.json(body, { status }));
          }),
        ),
      ),
    ),
  );

it.effect("starts a session whose background model has the client's tools", () =>
  Effect.gen(function* () {
    const requests: Array<Request> = [];
    const sdp = yield* start(
      201,
      { session: { id: "session" }, transport: { type: "webrtc", sdp: "answer" } },
      requests,
    );
    assert.strictEqual(sdp, "answer");
    const [request] = requests;
    assert.strictEqual(request!.url, "https://api.openai.com/v1/live/sessions");
    assert.strictEqual(request!.headers.get("authorization"), "Bearer sk-test-key");
    assert.deepEqual(yield* Effect.promise(() => request!.json()), {
      session: {
        model: "gpt-live-1.2",
        instructions: "voice",
        audio: { output: { voice: "marin" } },
        delegation: {
          type: "responses",
          responses: {
            model: "gpt-6-luna",
            instructions: "worker",
            reasoning: { effort: "low" },
            tool_choice: "auto",
            tools: [
              {
                type: "function",
                name: "list_threads",
                description: "List",
                parameters: { type: "object" },
                strict: false,
              },
            ],
          },
        },
      },
      transport: { type: "webrtc", sdp: "offer" },
    });
  }),
);

it.effect("does not repeat OpenAI's text about a refused key, which quotes part of it", () =>
  Effect.gen(function* () {
    const error = yield* start(401, {
      error: { message: "Incorrect API key provided: sk-te**-key." },
    }).pipe(Effect.flip);
    assert.strictEqual(error.reason, "openAiKey");
    assert.isUndefined(error.detail);
  }),
);

it.effect("reports why OpenAI refused a call", () =>
  Effect.gen(function* () {
    const error = yield* start(429, { error: { message: "You exceeded your quota." } }).pipe(
      Effect.flip,
    );
    assert.strictEqual(error.reason, "startFailed");
    assert.strictEqual(error.detail, "You exceeded your quota.");
  }),
);
