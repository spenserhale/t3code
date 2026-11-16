// oxlint-disable effecttsgo/node-builtin-import -- Bridges Playwright's WebSocket transport to the desktop's fds.
/** Playwright needs a CDP WebSocket; the secret loopback endpoint relays desktop debugger frames over bootstrap fds. */
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import {
  DesktopBrowserCommand,
  DesktopBrowserEvent,
  type DesktopBrowserCommand as DesktopBrowserCommandType,
} from "@t3tools/contracts/desktopBrowser";
import type { PreviewAutomationLoadError } from "@t3tools/contracts/previewAutomation";
import type { PreviewLoginChoice } from "@t3tools/contracts/previewLogin";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Ndjson from "effect/encoding/Ndjson";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";

import * as ServerConfig from "../config.ts";
import { writeAllToFileDescriptor } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const decodeEvent = Schema.decodeUnknownEffect(DesktopBrowserEvent);
const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(DesktopBrowserCommand));

export interface DesktopTabKey {
  readonly threadId: string;
  readonly tabId: string;
}

const keyOf = ({ threadId, tabId }: DesktopTabKey) => `${threadId}\u0000${tabId}`;

/** Filling names its tab, so the desktop can ask in the window showing it; a read names none. */
export interface DesktopApprovalKey {
  readonly threadId: string;
  readonly tabId?: string | undefined;
}

export type DesktopLoginPrompt = Omit<
  Extract<DesktopBrowserCommandType, { readonly type: "loginApproval" }>,
  "type" | "threadId" | "tabId" | "requestId" | "timeoutMs"
>;

/** Allow once, allow for this thread, or false for Deny. */
export type DesktopApproval = "once" | "thread" | false;

const LOGIN_APPROVAL_TIMEOUT = Duration.minutes(2);

export class DesktopBrowserChannel extends Context.Service<
  DesktopBrowserChannel,
  {
    readonly available: boolean;
    /** Subscribe before checking so concurrent attaches cannot be missed. */
    readonly awaitAttached: (key: DesktopTabKey, timeout: Duration.Input) => Effect.Effect<boolean>;
    readonly detached: Stream.Stream<DesktopTabKey>;
    readonly attached: Stream.Stream<DesktopTabKey>;
    readonly isAttached: (key: DesktopTabKey) => Effect.Effect<boolean>;
    /** Whether a desktop window draws the tab on screen, which no streamed viewer counts. */
    readonly isShown: (key: DesktopTabKey, ifUnknown?: boolean) => boolean;
    /** Whether the desktop app itself records the tab, which it can do while the tab is hidden. */
    readonly isRecording: (key: DesktopTabKey) => boolean;
    /** Resolves true once the tab is shown, or false on timeout. */
    readonly awaitShown: (key: DesktopTabKey, timeout: Duration.Input) => Effect.Effect<boolean>;
    /** A load failure the desktop saw, possibly before the server connected to the tab. */
    readonly loadFailure: (key: DesktopTabKey) => PreviewAutomationLoadError | undefined;
    readonly endpoint: (key: DesktopTabKey) => Effect.Effect<string, never, Scope.Scope>;
    readonly pointer: (
      key: DesktopTabKey,
      pointer: { readonly phase: "move" | "click"; readonly x: number; readonly y: number },
    ) => Effect.Effect<void>;
    readonly viewerSize: (
      key: DesktopTabKey,
      size: { readonly width: number; readonly height: number } | null,
    ) => Effect.Effect<void>;
    /** Never fails. A failed write means a broken channel; the next backend starts with no turns. */
    readonly turn: (threadId: string, active: boolean) => Effect.Effect<void>;
    /**
     * Asks the user in a native dialog. A missing app, a closed dialog, or no answer within
     * `timeoutMs` (at most two minutes) is a no; interrupting closes the dialog as one.
     */
    readonly approveLogin: (
      key: DesktopApprovalKey,
      timeoutMs: number,
      prompt: DesktopLoginPrompt,
    ) => Effect.Effect<DesktopApproval>;
    readonly chooseLogin?: (
      key: DesktopApprovalKey,
      timeoutMs: number,
      prompt: DesktopLoginPrompt & { readonly candidates: ReadonlyArray<PreviewLoginChoice> },
    ) => Effect.Effect<string | undefined>;
    /**
     * Tells the desktop a login is about to be filled into a document. Written before anything
     * sent after it, the fill's own page commands included. Never fails.
     */
    readonly loginFilled: (key: DesktopTabKey, document: string) => Effect.Effect<void>;
  }
>()("t3/preview/DesktopBrowserChannel") {}

export const makeFromInput = Effect.fn("DesktopBrowserChannel.makeFromInput")(function* <E = never>(
  input: Stream.Stream<Uint8Array, Error>,
  writeLine: (line: string) => Effect.Effect<void, E>,
) {
  const changes = yield* PubSub.unbounded<{ key: DesktopTabKey; attached: boolean }>();
  const attachedTabs = new Set<string>();
  // Missing reports protect desktop tabs until the renderer explicitly marks them hidden.
  const shownTabs = new Map<string, boolean>();
  const recordingTabs = new Set<string>();
  const shownReports = yield* PubSub.unbounded<string>();
  const loadFailures = new Map<string, PreviewAutomationLoadError>();
  const inbound = new Map<string, Queue.Queue<string>>();
  const writeLock = yield* Semaphore.make(1);
  const loginApprovals = new Map<string, Deferred.Deferred<DesktopApproval>>();
  const loginChoices = new Map<
    string,
    {
      readonly answer: Deferred.Deferred<string | undefined>;
      readonly candidates: ReadonlySet<string>;
      readonly expiresAt: number;
    }
  >();

  const command = (message: DesktopBrowserCommandType) =>
    writeLock.withPermits(1)(
      encodeCommand(message).pipe(
        Effect.flatMap((line) => writeLine(`${line}\n`)),
        Effect.catchCause((cause) =>
          Effect.logWarning("desktop browser command failed", { cause }),
        ),
      ),
    );

  yield* input.pipe(
    Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
    Stream.mapEffect((value) => decodeEvent(value).pipe(Effect.option)),
    Stream.runForEach((decoded) => {
      if (Option.isNone(decoded)) return Effect.void;
      const event = decoded.value;
      if (event.type === "loginApproval") {
        const choice = loginChoices.get(event.requestId);
        if (choice !== undefined) {
          return Effect.gen(function* () {
            const selected =
              event.approved === "once" &&
              event.selected !== undefined &&
              choice.candidates.has(event.selected) &&
              (yield* Clock.currentTimeMillis) < choice.expiresAt
                ? event.selected
                : undefined;
            yield* Deferred.succeed(choice.answer, selected);
          });
        }
        const pending = loginApprovals.get(event.requestId);
        return pending
          ? Deferred.succeed(pending, event.approved).pipe(Effect.asVoid)
          : Effect.void;
      }
      const key = { threadId: event.threadId, tabId: event.tabId };
      const id = keyOf(key);
      switch (event.type) {
        case "cdp": {
          const queue = inbound.get(id);
          return queue ? Queue.offer(queue, event.message).pipe(Effect.asVoid) : Effect.void;
        }
        case "attached":
          attachedTabs.add(id);
          return PubSub.publish(changes, { key, attached: true });
        case "loadFailed":
          loadFailures.set(id, {
            url: event.url.slice(0, 2048),
            code: event.code,
            description: event.description,
          });
          return Effect.void;
        case "detached": {
          attachedTabs.delete(id);
          shownTabs.delete(id);
          recordingTabs.delete(id);
          loadFailures.delete(id);
          const queue = inbound.get(id);
          return (queue ? Queue.shutdown(queue) : Effect.void).pipe(
            Effect.andThen(PubSub.publish(changes, { key, attached: false })),
          );
        }
        case "shown":
          shownTabs.set(id, event.shown);
          return event.shown ? PubSub.publish(shownReports, id) : Effect.void;
        case "recording":
          if (event.recording) recordingTabs.add(id);
          else recordingTabs.delete(id);
          return Effect.void;
      }
    }),
    Effect.catchCause((cause) => Effect.logWarning("desktop browser channel stopped", { cause })),
    Effect.ensuring(
      Effect.sync(() => {
        shownTabs.clear();
        recordingTabs.clear();
        loadFailures.clear();
      }),
    ),
    Effect.forkScoped,
  );

  const endpoint = Effect.fn("DesktopBrowserChannel.endpoint")(function* (key: DesktopTabKey) {
    const id = keyOf(key);
    const secret = NodeCrypto.randomBytes(24).toString("base64url");
    const server = yield* NodeSocketServer.makeWebSocket({
      host: "127.0.0.1",
      port: 0,
      path: `/${secret}`,
    }).pipe(Effect.orDie);
    const queue = yield* Queue.unbounded<string>();
    inbound.set(id, queue);
    // A detach before this registration shut down no queue, so check again.
    if (!attachedTabs.has(id)) {
      inbound.delete(id);
      return yield* Effect.die("The desktop tab detached before the server connected.");
    }
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (inbound.get(id) === queue) inbound.delete(id);
        yield* Queue.shutdown(queue);
        yield* command({ type: "release", ...key });
      }),
    );
    // The relay serves one Playwright connection; a second would see the first's sessions.
    let connected = false;
    yield* server
      .run((socket) =>
        Effect.gen(function* () {
          if (connected) return;
          connected = true;
          const writer = yield* socket.writer;
          const reader = yield* socket.reader;
          // A detach shuts the queue down. Ending here closes the socket, so Playwright's
          // pending commands fail instead of waiting forever for the tab to answer.
          const toPlaywright = Stream.fromQueue(queue).pipe(
            Stream.runForEach((message) => writer.write(message)),
            Effect.exit,
          );
          const decoder = new TextDecoder();
          const toDesktop = reader.pull.pipe(
            Effect.flatMap((frames) =>
              Effect.forEach(
                frames,
                (frame) =>
                  command({
                    type: "cdp",
                    ...key,
                    message: typeof frame === "string" ? frame : decoder.decode(frame),
                  }),
                { discard: true },
              ),
            ),
            Effect.forever,
          );
          return yield* Effect.raceFirst(toPlaywright, toDesktop);
        }).pipe(Effect.scoped, Effect.ignore),
      )
      .pipe(Effect.forkScoped);
    const address = server.address;
    if (address._tag !== "InetAddressV4") return yield* Effect.die("Unexpected relay address.");
    return `ws://127.0.0.1:${address.port}/${secret}`;
  });

  const isShown = (key: DesktopTabKey, ifUnknown = true) => shownTabs.get(keyOf(key)) ?? ifUnknown;

  return DesktopBrowserChannel.of({
    available: true,
    awaitAttached: Effect.fn("DesktopBrowserChannel.awaitAttached")(function (key, timeout) {
      return Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          if (attachedTabs.has(keyOf(key))) return true;
          return yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.attached && keyOf(change.key) === keyOf(key)),
            Stream.runHead,
            Effect.map(Option.isSome),
            Effect.timeoutOption(timeout),
            Effect.map((result) => Option.getOrElse(result, () => false)),
          );
        }),
      );
    }),
    detached: Stream.fromPubSub(changes).pipe(
      Stream.filter((change) => !change.attached),
      Stream.map((change) => change.key),
    ),
    attached: Stream.fromPubSub(changes).pipe(
      Stream.filter((change) => change.attached),
      Stream.map((change) => change.key),
    ),
    isAttached: Effect.fn("DesktopBrowserChannel.isAttached")(function (key) {
      return Effect.sync(() => attachedTabs.has(keyOf(key)));
    }),
    isShown,
    isRecording: (key) => recordingTabs.has(keyOf(key)),
    awaitShown: Effect.fn("DesktopBrowserChannel.awaitShown")(function (key, timeout) {
      return Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(shownReports);
          if (isShown(key, false)) return true;
          return yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter((id) => id === keyOf(key)),
            Stream.runHead,
            Effect.map(Option.isSome),
            Effect.timeoutOption(timeout),
            Effect.map((result) => Option.getOrElse(result, () => false)),
          );
        }),
      );
    }),
    loadFailure: (key) => loadFailures.get(keyOf(key)),
    endpoint,
    turn: Effect.fn("DesktopBrowserChannel.turn")(function (threadId, active) {
      return command({ type: "turn", threadId, active });
    }),
    pointer: Effect.fn("DesktopBrowserChannel.pointer")(function (key, pointer) {
      return command({ type: "pointer", ...key, ...pointer });
    }),
    viewerSize: Effect.fn("DesktopBrowserChannel.viewerSize")(function (key, size) {
      return command({ type: "viewerSize", ...key, size });
    }),
    approveLogin: Effect.fn("DesktopBrowserChannel.approveLogin")(
      function* (key, timeoutMs, prompt) {
        const requestId = NodeCrypto.randomUUID();
        const answer = yield* Deferred.make<DesktopApproval>();
        loginApprovals.set(requestId, answer);
        const timeout = Duration.min(Duration.millis(timeoutMs), LOGIN_APPROVAL_TIMEOUT);
        return yield* command({
          type: "loginApproval",
          ...key,
          requestId,
          ...prompt,
          timeoutMs: Duration.toMillis(timeout),
        }).pipe(
          Effect.andThen(Deferred.await(answer)),
          Effect.timeoutOption(timeout),
          Effect.map((approved) => Option.getOrElse(approved, (): DesktopApproval => false)),
          // Another device answered, or the call ended: the dialog must not stay open.
          Effect.onInterrupt(() => command({ type: "loginApprovalCancel", requestId })),
          Effect.ensuring(Effect.sync(() => loginApprovals.delete(requestId))),
        );
      },
    ),
    chooseLogin: Effect.fn("DesktopBrowserChannel.chooseLogin")(function* (key, timeoutMs, prompt) {
      const timeout = Number.isFinite(timeoutMs)
        ? Math.max(0, Math.min(timeoutMs, Duration.toMillis(LOGIN_APPROVAL_TIMEOUT)))
        : 0;
      if (timeout <= 0 || prompt.candidates.length === 0) return undefined;
      const requestId = NodeCrypto.randomUUID();
      const answer = yield* Deferred.make<string | undefined>();
      loginChoices.set(requestId, {
        answer,
        candidates: new Set(prompt.candidates.map(({ id }) => id)),
        expiresAt: (yield* Clock.currentTimeMillis) + timeout,
      });
      return yield* command({
        type: "loginApproval",
        ...key,
        requestId,
        ...prompt,
        timeoutMs: timeout,
      }).pipe(
        Effect.andThen(Deferred.await(answer)),
        Effect.timeoutOption(timeout),
        Effect.map(Option.getOrUndefined),
        Effect.ensuring(
          Effect.gen(function* () {
            loginChoices.delete(requestId);
            yield* command({ type: "loginApprovalCancel", requestId });
          }),
        ),
      );
    }),
    loginFilled: Effect.fn("DesktopBrowserChannel.loginFilled")(function (key, document) {
      // The desktop knows a document by the browser's own id, which a fill's name for it leads.
      return command({ type: "loginFilled", ...key, document: document.split(" ", 1)[0]! });
    }),
  });
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const inputFd = config.desktopBrowserFd;
  const controlFd = config.desktopBrowserControlFd;

  if (inputFd === undefined || controlFd === undefined) {
    return DesktopBrowserChannel.of({
      available: false,
      awaitAttached: Effect.fn("DesktopBrowserChannel.awaitAttached")(function () {
        return Effect.succeed(false);
      }),
      detached: Stream.empty,
      attached: Stream.empty,
      isAttached: Effect.fn("DesktopBrowserChannel.isAttached")(function () {
        return Effect.succeed(false);
      }),
      endpoint: Effect.fn("DesktopBrowserChannel.endpoint")(function () {
        return Effect.die("No desktop app is attached to this server.");
      }),
      turn: Effect.fn("DesktopBrowserChannel.turn")(function () {
        return Effect.void;
      }),
      pointer: Effect.fn("DesktopBrowserChannel.pointer")(function () {
        return Effect.void;
      }),
      viewerSize: Effect.fn("DesktopBrowserChannel.viewerSize")(function () {
        return Effect.void;
      }),
      isShown: () => false,
      isRecording: () => false,
      awaitShown: Effect.fn("DesktopBrowserChannel.awaitShown")(function () {
        return Effect.succeed(false);
      }),
      loadFailure: () => undefined,
      approveLogin: Effect.fn("DesktopBrowserChannel.approveLogin")(function () {
        return Effect.succeed<DesktopApproval>(false);
      }),
      chooseLogin: Effect.fn("DesktopBrowserChannel.chooseLogin")(function () {
        return Effect.undefined;
      }),
      loginFilled: Effect.fn("DesktopBrowserChannel.loginFilled")(function () {
        return Effect.void;
      }),
    });
  }

  // Use cancellable socket reads; filesystem pipe reads keep Node alive after scope shutdown.
  const readable = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeNet.Socket({ fd: inputFd, readable: true, writable: false })),
    (stream) => Effect.sync(() => stream.destroy()),
  );
  return yield* makeFromInput(
    NodeStream.fromReadable<Uint8Array, Error>({
      evaluate: () => readable,
      closeOnDone: true,
      onError: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    }),
    (line) => writeAllToFileDescriptor(controlFd, Buffer.from(line)),
  );
});

export const layer = Layer.effect(DesktopBrowserChannel, make);
