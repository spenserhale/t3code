import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { LiveVoiceCallEvent } from "@t3tools/contracts/liveVoice";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import { makeCodexLiveVoice, startCodexLiveVoice } from "./CodexLiveVoice.ts";

const makeHarness = Effect.fn("CodexLiveVoice.test.makeHarness")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-codex-voice-" });
  const log = path.join(dir, "requests.jsonl");
  const binaryPath = path.join(dir, "codex");
  const peer = path.join(import.meta.dirname, "testFixtures", "codexLiveVoiceMockPeer.mjs");
  yield* fileSystem.writeFileString(
    binaryPath,
    `#!/bin/sh\nexec "${process.execPath}" "${peer}" "$@"\n`,
  );
  yield* fileSystem.chmod(binaryPath, 0o755);
  const requests = fileSystem.readFileString(log).pipe(
    Effect.map((text) =>
      text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> }),
    ),
  );
  const launch = {
    binaryPath,
    homePath: dir,
    cwd: dir,
    environment: { T3_CODEX_VOICE_LOG: log },
  };
  const start = (offerSdp: string) =>
    startCodexLiveVoice(launch, {
      offerSdp,
      voiceInstructions: "voice",
      workerInstructions: "worker",
      tools: [{ name: "list_threads", description: "List", inputSchema: { type: "object" } }],
    });
  return { launch, start, requests };
});

it.live("answers the background model's tool calls and hangs up with the scope", () =>
  Effect.gen(function* () {
    const { start, requests } = yield* makeHarness();
    const callScope = yield* Scope.make();
    const session = yield* start("offer").pipe(Scope.provide(callScope));

    const events: Array<LiveVoiceCallEvent> = [];
    const ended = yield* session.events.pipe(
      Stream.runForEach((event) => {
        events.push(event);
        if (event.type === "toolCall") {
          return session.reply({
            type: "toolResult",
            toolCallId: event.toolCallId,
            output: "two threads",
            success: true,
          });
        }
        return event.type === "caption"
          ? session.reply({ type: "say", text: "Billing finished." })
          : Effect.void;
      }),
      Effect.flip,
    );
    assert.deepEqual(events, [
      { type: "answer", sdp: "answer" },
      { type: "toolCall", toolCallId: "call-1", name: "list_threads", arguments: {} },
      { type: "caption", role: "assistant", text: "two threads", done: true },
    ]);
    assert.strictEqual(ended.detail, "Session expired.");
    yield* Scope.close(callScope, Exit.void);

    const sent = yield* requests;
    const threadStart = sent.find(({ method }) => method === "thread/start")!;
    // Without this the call would start every MCP server the user has set up for Codex.
    assert.propertyVal(threadStart.params["config"], "mcp_servers.mail.enabled", false);
    assert.strictEqual(sent.at(-1)!.method, "thread/realtime/stop");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reports why Codex refused a call", () =>
  Effect.gen(function* () {
    const { start } = yield* makeHarness();
    const error = yield* start("limited").pipe(Effect.scoped, Effect.flip);
    assert.strictEqual(error.reason, "startFailed");
    assert.strictEqual(error.detail, "Voice limit reached.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reads and changes the ChatGPT account's voice without starting a call", () =>
  Effect.gen(function* () {
    const { launch, requests } = yield* makeHarness();
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const liveVoice = makeCodexLiveVoice(launch, spawner);
    assert.deepEqual(yield* liveVoice.accountVoices, {
      selected: "sol",
      voices: [{ voice: "sol", name: "Sol", accent: null }],
    });
    yield* liveVoice.setAccountVoice("marin");
    const sent = yield* requests;
    assert.deepEqual(sent.at(-1), {
      method: "account/voiceSettings/write",
      params: { voice: "marin" },
    });
    assert.isFalse(sent.some(({ method }) => method.startsWith("thread/")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
