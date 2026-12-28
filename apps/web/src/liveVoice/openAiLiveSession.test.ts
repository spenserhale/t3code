import type { LiveVoiceCallEvent } from "@t3tools/contracts/liveVoice";
import { describe, expect, it } from "vite-plus/test";

import { createOpenAiLiveSession } from "./openAiLiveSession";

function setup() {
  const sent: Array<Record<string, unknown>> = [];
  const events: Array<LiveVoiceCallEvent> = [];
  let closed = false;
  const session = createOpenAiLiveSession({
    send: (message) => sent.push(JSON.parse(message) as Record<string, unknown>),
    onEvent: (event) => events.push(event),
    onClosed: () => {
      closed = true;
    },
  });
  return {
    sent,
    events,
    session,
    isClosed: () => closed,
    receive: (event: unknown) => session.receive(JSON.stringify(event)),
    receiveResponse: (event: unknown) =>
      session.receive(
        JSON.stringify({ type: "response.event", delegation_id: "delegation", event }),
      ),
  };
}

const functionCall = (id: string, args = "{}") => ({
  type: "response.output_item.done",
  item: { type: "function_call", call_id: id, name: "list_threads", arguments: args },
});
const lifecycle = (type: string, id = "response-1") => ({ type, response: { id } });

describe("createOpenAiLiveSession", () => {
  it("continues only once the response ended and every call has its result", () => {
    const { sent, events, session, receiveResponse } = setup();
    receiveResponse(lifecycle("response.created"));
    receiveResponse(functionCall("a", '{"query":"docs"}'));
    session.reply({ type: "toolResult", toolCallId: "a", output: "[]", success: true });
    receiveResponse(functionCall("b"));
    receiveResponse(lifecycle("response.completed"));
    expect(sent.map(({ type }) => type)).toEqual(["response.item.create"]);

    session.reply({ type: "toolResult", toolCallId: "b", output: "No thread.", success: false });
    expect(sent).toEqual([
      {
        type: "response.item.create",
        item: { type: "function_call_output", call_id: "a", output: "[]" },
      },
      {
        type: "response.item.create",
        item: { type: "function_call_output", call_id: "b", output: '{"error":"No thread."}' },
      },
      { type: "response.create" },
    ]);
    expect(events).toEqual([
      { type: "working", working: true },
      { type: "toolCall", toolCallId: "a", name: "list_threads", arguments: { query: "docs" } },
      { type: "toolCall", toolCallId: "b", name: "list_threads", arguments: {} },
    ]);

    receiveResponse(lifecycle("response.created", "response-2"));
    receiveResponse(lifecycle("response.completed", "response-2"));
    expect(events.at(-1)).toEqual({ type: "working", working: false });
    expect(sent).toHaveLength(3);
  });

  it("starts a new caption after a pause, for each speaker on their own", () => {
    const { events, receive } = setup();
    const said = (who: "input" | "output", delta: string, start: number, end: number) =>
      receive({
        type: `session.${who}_transcript.delta`,
        delta,
        start_ms: start,
        end_ms: end,
      });
    said("input", "What is", 0, 400);
    said("output", "Sure", 500, 800);
    said("input", " running?", 900, 1_300);
    said("input", " Stop it.", 5_000, 5_400);
    expect(events).toEqual([
      { type: "caption", role: "user", text: "What is", done: false },
      { type: "caption", role: "assistant", text: "Sure", done: false },
      { type: "caption", role: "user", text: " running?", done: false },
      { type: "caption", role: "user", text: "What is running?", done: true },
      { type: "caption", role: "user", text: "Stop it.", done: false },
    ]);
  });

  it("keeps news within the append limit without splitting a character", () => {
    const { sent, session } = setup();
    session.reply({ type: "say", text: "語".repeat(1_000) });
    expect(sent).toEqual([
      { type: "session.commentary.append", delegation_id: null, content: "語".repeat(466) },
    ]);
  });

  it("reports a closed session and ignores events it does not know", () => {
    const { events, isClosed, receive, session } = setup();
    receive({ type: "session.started", session: { id: "session" } });
    receive({ type: "error", error: { message: "Not fatal." } });
    session.receive("not json");
    expect(events).toEqual([]);
    expect(isClosed()).toBe(false);
    receive({ type: "session.closed", reason: "expired" });
    expect(isClosed()).toBe(true);
  });
});
