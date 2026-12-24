// Mock `codex app-server` for live voice tests. It appends each request to $T3_CODEX_VOICE_LOG,
// calls one tool once the call starts, captions the tool's output, and ends when told to stop.
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const threadId = "voice-thread";
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => write({ method, params: { threadId, ...params } });

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) {
    const [{ text }] = result.contentItems;
    notify("thread/realtime/transcript/done", { role: "assistant", text });
    return;
  }
  NodeFS.appendFileSync(process.env.T3_CODEX_VOICE_LOG, `${JSON.stringify({ method, params })}\n`);
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      return write({
        id,
        result: {
          userAgent: "mock-codex/0.179.0",
          codexHome: "/tmp",
          platformFamily: "unix",
          platformOs: "linux",
        },
      });
    case "config/read":
      return write({
        id,
        result: { config: { mcp_servers: { mail: { command: "mail" } } }, origins: {} },
      });
    case "account/voiceSettings/read":
      return write({
        id,
        result: { selected: "sol", voices: [{ voice: "sol", name: "Sol", accent: null }] },
      });
    case "thread/start":
      return write({ id, result: { thread: { id: threadId } } });
    case "thread/realtime/start":
      if (params.transport.sdp === "limited") {
        return write({ id, error: { code: -32600, message: "Voice limit reached." } });
      }
      write({ id, result: {} });
      notify("thread/realtime/sdp", { sdp: "answer" });
      return write({
        id: "tool-1",
        method: "item/tool/call",
        params: { threadId, turnId: "turn", callId: "call-1", tool: "list_threads", arguments: {} },
      });
    case "thread/realtime/appendSpeech":
      write({ id, result: {} });
      return notify("thread/realtime/error", { message: "Session expired." });
    default:
      return write({ id, result: {} });
  }
});
