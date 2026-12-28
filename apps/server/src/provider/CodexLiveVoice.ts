import {
  LiveVoiceAccountVoices,
  LiveVoiceError,
  type LiveVoiceCallEvent,
} from "@t3tools/contracts/liveVoice";
import { DEFAULT_TEXT_GENERATION_MODEL } from "@t3tools/contracts/model";
import type {
  LiveVoiceSession,
  LiveVoiceStartInput,
  ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { CodexAppServerRequestError } from "effect-codex-app-server/errors";

import { withCodexAppServerClient } from "./CodexProvider.ts";

const TOOL_REPLY_TIMEOUT = "90 seconds";
const MAX_CODEX_DETAIL_CHARS = 500;

// Codex explains a reached limit or a plan without voice only in this text.
const codexDetail = (message: string) => ({ detail: message.slice(0, MAX_CODEX_DETAIL_CHARS) });

const isCodexRequestError = Schema.is(CodexAppServerRequestError);

const decodeThreadStart = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) }),
);

/** The background model gets only the caller's tools, so none of the user's Codex setup loads. */
const isolatedThreadConfig = (mcpServers: unknown) => ({
  model_reasoning_effort: "low",
  web_search: "disabled",
  project_doc_max_bytes: 0,
  features: {
    apps: false,
    browser_use: false,
    computer_use: false,
    connectors: false,
    hooks: false,
    plugins: false,
    shell_tool: false,
    unified_exec: false,
  },
  // Codex merges `mcp_servers` with the user's own, and splits override keys on every dot.
  ...Object.fromEntries(
    Object.keys(mcpServers !== null && typeof mcpServers === "object" ? mcpServers : {})
      .filter((name) => !name.includes("."))
      .map((name) => [`mcp_servers.${name}.enabled`, false]),
  ),
});

/**
 * One GPT-Live call on its own Codex process, which ends with the scope. Audio flows between the
 * client and OpenAI; Codex signs the session in and runs the background thread that uses the tools.
 */
export const startCodexLiveVoice = Effect.fn("CodexLiveVoice.start")(
  function* (launch: Parameters<typeof withCodexAppServerClient>[0], input: LiveVoiceStartInput) {
    const { client } = yield* withCodexAppServerClient(launch);
    const events = yield* Queue.unbounded<LiveVoiceCallEvent, LiveVoiceError | Cause.Done>();
    const toolCalls = new Map<
      string,
      Deferred.Deferred<{ readonly output: string; readonly success: boolean }>
    >();

    yield* client.handleServerRequest("item/tool/call", (call) =>
      Effect.gen(function* () {
        const reply = yield* Deferred.make<{
          readonly output: string;
          readonly success: boolean;
        }>();
        toolCalls.set(call.callId, reply);
        yield* Queue.offer(events, {
          type: "toolCall",
          toolCallId: call.callId,
          name: call.tool,
          arguments: call.arguments,
        });
        const { output, success } = yield* Deferred.await(reply).pipe(
          Effect.timeoutOrElse({
            duration: TOOL_REPLY_TIMEOUT,
            orElse: () =>
              Effect.succeed({ output: "The app did not answer in time.", success: false }),
          }),
          Effect.ensuring(Effect.sync(() => toolCalls.delete(call.callId))),
        );
        return { success, contentItems: [{ type: "inputText" as const, text: output }] };
      }),
    );
    yield* client.handleServerNotification("thread/realtime/sdp", ({ sdp }) =>
      Queue.offer(events, { type: "answer", sdp }),
    );
    yield* client.handleServerNotification("thread/realtime/transcript/delta", ({ delta, role }) =>
      Queue.offer(events, {
        type: "caption",
        role: role === "user" ? "user" : "assistant",
        text: delta,
        done: false,
      }),
    );
    yield* client.handleServerNotification("thread/realtime/transcript/done", ({ text, role }) =>
      Queue.offer(events, {
        type: "caption",
        role: role === "user" ? "user" : "assistant",
        text,
        done: true,
      }),
    );
    yield* client.handleServerNotification("turn/started", () =>
      Queue.offer(events, { type: "working", working: true }),
    );
    yield* client.handleServerNotification("turn/completed", () =>
      Queue.offer(events, { type: "working", working: false }),
    );
    yield* client.handleServerNotification("thread/realtime/error", ({ message }) =>
      Queue.fail(events, new LiveVoiceError({ reason: "ended", ...codexDetail(message) })),
    );
    yield* client.handleServerNotification("thread/realtime/closed", () => Queue.end(events));
    yield* client.awaitTermination.pipe(
      Effect.catch((cause) => Queue.fail(events, new LiveVoiceError({ reason: "ended", cause }))),
      Effect.forkScoped,
    );

    const { config } = yield* client.request("config/read", {
      cwd: launch.cwd,
      includeLayers: false,
    });
    // The generated client predates these experimental fields and methods, so they go out raw.
    const started = yield* client.raw
      .request("thread/start", {
        ephemeral: true,
        cwd: launch.cwd,
        sandbox: "read-only",
        approvalPolicy: "never",
        model: DEFAULT_TEXT_GENERATION_MODEL,
        config: isolatedThreadConfig(config.mcp_servers),
        baseInstructions: input.workerInstructions,
        dynamicTools: input.tools.map((tool) => ({ type: "function", ...tool })),
      })
      .pipe(Effect.flatMap(decodeThreadStart));
    const threadId = started.thread.id;
    yield* Effect.addFinalizer(() =>
      client.raw
        .request("thread/realtime/stop", { threadId })
        .pipe(Effect.interruptible, Effect.timeoutOption("3 seconds"), Effect.ignore),
    );
    yield* client.raw.request("thread/realtime/start", {
      threadId,
      outputModality: "audio",
      version: "v3",
      transport: { type: "webrtc", sdp: input.offerSdp },
      includeStartupContext: false,
      codexResponseHandoffMode: "commentary",
      prompt: input.voiceInstructions,
    });

    return {
      events: Stream.fromQueue(events),
      reply: Effect.fn("CodexLiveVoice.reply")(function* (reply) {
        if (reply.type === "toolResult") {
          const waiting = toolCalls.get(reply.toolCallId);
          if (waiting !== undefined) yield* Deferred.succeed(waiting, reply);
          return;
        }
        yield* client.raw
          .request("thread/realtime/appendSpeech", { threadId, text: reply.text })
          .pipe(Effect.mapError((cause) => new LiveVoiceError({ reason: "ended", cause })));
      }),
    } satisfies LiveVoiceSession;
  },
  Effect.timeout("30 seconds"),
  Effect.mapError(
    (cause) =>
      new LiveVoiceError({
        reason: "startFailed",
        cause,
        ...(isCodexRequestError(cause) ? codexDetail(cause.errorMessage) : {}),
      }),
  ),
);

const decodeAccountVoices = Schema.decodeUnknownEffect(LiveVoiceAccountVoices);

/** Live voice for one Codex install, on whichever account it is signed in to. */
export function makeCodexLiveVoice(
  launch: Parameters<typeof withCodexAppServerClient>[0],
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): NonNullable<ProviderInstance["liveVoice"]> {
  // Codex reads and writes the voice on the ChatGPT account, and takes none for a single call.
  const accountRequest = Effect.fn("CodexLiveVoice.accountRequest")(
    function* (method: string, params: unknown) {
      const { client } = yield* withCodexAppServerClient(launch);
      return yield* client.raw.request(method, params);
    },
    Effect.scoped,
    Effect.timeout("20 seconds"),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
  const voicesError = (cause: unknown) => new LiveVoiceError({ reason: "voices", cause });
  return {
    start: (input) =>
      startCodexLiveVoice(launch, input).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    accountVoices: accountRequest("account/voiceSettings/read", {}).pipe(
      Effect.flatMap(decodeAccountVoices),
      Effect.mapError(voicesError),
    ),
    setAccountVoice: (voice) =>
      accountRequest("account/voiceSettings/write", { voice }).pipe(
        Effect.asVoid,
        Effect.mapError(voicesError),
      ),
  };
}
