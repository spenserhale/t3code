import { describe, expect, it } from "@effect/vitest";
import { DesktopBrowserEvent } from "@t3tools/contracts/desktopBrowser";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeEvents from "node:events";
import { vi } from "vite-plus/test";

import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";
import * as LoginApprovalDialog from "./LoginApprovalDialog.ts";
import * as LoginChoiceDialog from "./LoginChoiceDialog.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DesktopBrowserEvent));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeCdpReply = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ id: Schema.Number })),
);
const decodeScreenshotReply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.Number, result: Schema.Struct({ data: Schema.String }) }),
  ),
);
const decodeCdpError = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.optional(Schema.Struct({ message: Schema.String })) }),
  ),
);
const decodeCdpMessage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optional(Schema.Number),
      method: Schema.optional(Schema.String),
      sessionId: Schema.optional(Schema.String),
    }),
  ),
);
const key = { threadId: "thread-1", tabId: "tab-1" };

/** A host whose client already draws `key` at full detail, so its screenshots go out at once. */
const makeDrawnHost = Effect.tap(DesktopBrowserHost.make, (host) =>
  Effect.sync(() => host.setCaptureDrawn(key, true)),
);
/** Sends a page command whose id the fake debugger records as it receives it. */
const command = (
  host: DesktopBrowserHost.DesktopBrowserHost["Service"],
  id: number,
  method: string,
) =>
  host.handleCommandLine(
    encodeJson({
      type: "cdp",
      ...key,
      message: encodeJson({ id, method, params: { id }, sessionId: "t3-preview-page" }),
    }),
  );

const makeDebuggee = (
  options: {
    readonly deferFocus?: boolean;
    /** The guest is still loading its first page. */
    readonly loading?: boolean;
    /** Like a guest of a hidden window: it answers a capture only once Electron captures it. */
    readonly drawsOnlyWhenCaptured?: () => boolean;
    /** Electron's capture of this guest never settles. */
    readonly capturesStall?: () => boolean;
    readonly refuse?: (method: string, sessionId: string | undefined) => boolean;
    /** Answers a command at once with this value, unless it returns undefined. */
    readonly answer?: (method: string, sessionId: string | undefined) => unknown;
    /** Clearing the tab's history leaves it as it was. */
    readonly keepsHistory?: boolean;
    readonly url?: string;
  } = {},
) => {
  const emitter = new NodeEvents.EventEmitter();
  const page = { document: 1, entries: 3 };
  const loads: Array<string> = [];
  const loading: Array<() => void> = [];
  const pending: Array<() => void> = [];
  const focusChanges: Array<() => void> = [];
  const sent: Array<unknown> = [];
  const methods: Array<string> = [];
  const sessionIds: Array<string | undefined> = [];
  const rejects: Array<() => void> = [];
  const sendWaiters: Array<() => void> = [];
  const focusEmulation: Array<boolean> = [];
  const focusEmulationCalls: Array<{
    readonly enabled: boolean;
    readonly sessionId: string | undefined;
  }> = [];
  const debuggee = Object.assign(emitter, {
    sendCommand: (
      method: string,
      params?: { id?: number; enabled?: boolean },
      sessionId?: string,
    ) =>
      new Promise((resolve, reject) => {
        if (options.refuse?.(method, sessionId)) {
          reject(new Error("Refused"));
          return;
        }
        if (method === "Target.getTargetInfo") {
          resolve({ targetInfo: { targetId: "GUEST" } });
          return;
        }
        if (method === "Page.getFrameTree") {
          resolve({ frameTree: { frame: { id: "main", loaderId: `document-${page.document}` } } });
          return;
        }
        if (method === "Emulation.setFocusEmulationEnabled") {
          focusEmulation.push(params?.enabled === true);
          focusEmulationCalls.push({ enabled: params?.enabled === true, sessionId });
          if (options.deferFocus) focusChanges.push(() => resolve({}));
          else resolve({});
          return;
        }
        const answer = options.answer?.(method, sessionId);
        if (answer !== undefined) {
          resolve(answer);
          return;
        }
        sent.push(params?.id);
        methods.push(method);
        sessionIds.push(sessionId);
        rejects.push(() => reject(new Error("Refused")));
        pending.push(() => resolve({ method }));
        sendWaiters.shift()?.();
      }),
  });
  let destroyed = false;
  let nativeCaptures = 0;
  let reloads = 0;
  const webContents = Object.assign(new NodeEvents.EventEmitter(), {
    reload: () => {
      reloads += 1;
      loads.push("reload");
    },
    capturePage: () => {
      nativeCaptures += 1;
      if (options.capturesStall?.()) return new Promise(() => {});
      if (options.drawsOnlyWhenCaptured?.()) pending.splice(0).forEach((resolve) => resolve());
      return Promise.resolve({});
    },
    getURL: () => options.url ?? "http://localhost/",
    getTitle: () => "Page",
    getUserAgent: () => "Electron",
    isLoadingMainFrame: () => options.loading === true,
    isDestroyed: () => destroyed,
    loadURL: (url: string) => {
      loads.push(url);
      return new Promise<void>((resolve) => loading.push(resolve));
    },
    navigationHistory: {
      clear: () => {
        if (!options.keepsHistory) page.entries = 1;
      },
      length: () => page.entries,
    },
  });
  return {
    tab: {
      webContents: webContents as unknown as Electron.WebContents,
      debugger: debuggee as unknown as Electron.Debugger,
    },
    emit: (method: string, params: unknown) => emitter.emit("message", {}, method, params, ""),
    navigate: () => webContents.emit("did-navigate"),
    reloads: () => reloads,
    /** The page's unsaved-changes guard blocks an unload, as Electron reports it; true if let through. */
    blockUnload: () => {
      let prevented = false;
      emitter.emit("message", {}, "Page.javascriptDialogOpening", { type: "beforeunload" }, "");
      webContents.emit("will-prevent-unload", {
        defaultPrevented: false,
        preventDefault: () => {
          prevented = true;
        },
      });
      emitter.emit("message", {}, "Page.javascriptDialogClosed", { result: prevented }, "");
      return prevented;
    },
    domReady: () => webContents.emit("dom-ready"),
    destroy: () => {
      destroyed = true;
    },
    failLoad: (code: number) =>
      webContents.emit("did-fail-load", {}, code, "Failed", "http://localhost/", true),
    /** The addresses the host loaded in the tab, or "reload", in order. */
    loads,
    /** The tab's page gives way to a new document. */
    commit: () => {
      page.document += 1;
      webContents.emit("did-navigate");
    },
    /** A load the host started ends with the old document still up. */
    settleLoad: () => loading.splice(0).forEach((resolve) => resolve()),
    /** The page tries to stay, as a `beforeunload` handler does. Yields whether it was let. */
    refuseUnload: () => {
      const event = { preventDefault: vi.fn() };
      webContents.emit("will-prevent-unload", event);
      return event.preventDefault.mock.calls.length === 0;
    },
    historyLength: () => page.entries,
    /** Ids of the commands the debugger received, in order. */
    sent,
    /** Methods of the same commands, in order. */
    methods,
    /** Sessions of the same commands, in order; undefined for the page. */
    sessionIds,
    /** Refuses the pending command the debugger received with this id. */
    refuse: (id: number) => rejects[sent.indexOf(id)]?.(),
    focusEmulation,
    focusEmulationCalls,
    nativeCaptures: () => nativeCaptures,
    nextSend: () => new Promise<void>((resolve) => sendWaiters.push(resolve)),
    release: () => pending.splice(0).forEach((resolve) => resolve()),
    releaseFirst: () => pending.shift()?.(),
    settleFocus: () => focusChanges.splice(0).forEach((resolve) => resolve()),
  };
};

/** Commands wait behind a focus emulation change; it settles within a macrotask. */
// oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a zero-delay macrotask boundary, not a wait for time
const settle = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));

const takeEvents = (host: DesktopBrowserHost.DesktopBrowserHost["Service"], count: number) =>
  host.events.pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.map((lines) => lines.map((line) => decodeEvent(new TextDecoder().decode(line)))),
  );

/**
 * Ids of the replies the host sends, in order. A screenshot's reply leaves after its turn
 * has passed on, so by then the next waiting screenshot, if any, has been sent. Subscribe
 * before sending commands: a new subscriber releases the tab's relay. Screencast frames
 * go to `frames` by the session they were sent to.
 */
const watchReplies = (
  host: DesktopBrowserHost.DesktopBrowserHost["Service"],
  frames: Array<string | undefined> = [],
  downloads: string[] = [],
) =>
  Effect.gen(function* () {
    const replies = yield* Queue.unbounded<number>();
    yield* host.events.pipe(
      Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
      Stream.runForEach((event) => {
        if (event.type !== "cdp") return Effect.void;
        const { id, method, sessionId } = decodeCdpMessage(event.message);
        if (id !== undefined) return Queue.offer(replies, id);
        if (method === "Page.screencastFrame") frames.push(sessionId);
        if (method === "Browser.downloadProgress") downloads.push(event.message);
        return Effect.void;
      }),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    return replies;
  });

const enableDownloadEvents = (
  host: DesktopBrowserHost.DesktopBrowserHost["Service"],
  replies: Queue.Queue<number>,
) =>
  Effect.gen(function* () {
    for (const [id, method, params] of [
      [1, "Target.setAutoAttach", {}],
      [
        2,
        "Browser.setDownloadBehavior",
        { behavior: "allowAndName", downloadPath: "/srv/downloads", eventsEnabled: true },
      ],
    ] as const) {
      yield* host.handleCommandLine(
        encodeJson({ type: "cdp", ...key, message: encodeJson({ id, method, params }) }),
      );
      expect(yield* Queue.take(replies)).toBe(id);
    }
  });

/** A backend connects: every event the host sends from then on. */
const connectBackend = (host: DesktopBrowserHost.DesktopBrowserHost["Service"]) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<DesktopBrowserEvent>();
    yield* host.events.pipe(
      Stream.runForEach((line) => Queue.offer(events, decodeEvent(new TextDecoder().decode(line)))),
      Effect.forkScoped,
    );
    yield* settle;
    return events;
  });

/** Whether the client should paint the guest, each time that changes. */
const watchPainting = (host: DesktopBrowserHost.DesktopBrowserHost["Service"]) =>
  Effect.gen(function* () {
    const painting: Array<boolean> = [];
    yield* host.painting.pipe(
      Stream.runForEach(({ active }) => Effect.sync(() => painting.push(active))),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    return painting;
  });

/** The viewer sizes the host hands the renderer, each time one changes. */
const watchViewerSizes = (host: DesktopBrowserHost.DesktopBrowserHost["Service"]) =>
  Effect.gen(function* () {
    const sizes: Array<string | null> = [];
    yield* host.viewerSizes.pipe(
      Stream.runForEach(({ size }) =>
        Effect.sync(() => sizes.push(size && `${size.width}x${size.height}`)),
      ),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    return sizes;
  });

describe("DesktopBrowserHost", () => {
  it.effect("uses the native login chooser and sends only its explicit selected id", () =>
    Effect.gen(function* () {
      let approvalAsked = false;
      const host = yield* DesktopBrowserHost.make.pipe(
        Effect.provideService(LoginChoiceDialog.LoginChoiceDialog, {
          choose: () => Effect.succeed("second"),
        }),
        Effect.provideService(LoginApprovalDialog.LoginApprovalDialog, {
          ask: () =>
            Effect.sync(() => {
              approvalAsked = true;
              return "once" as const;
            }),
        }),
      );
      const events = yield* connectBackend(host);
      yield* host.handleCommandLine(
        encodeJson({
          type: "loginApproval",
          ...key,
          requestId: "choose-1",
          providerLabel: "Personal",
          origin: "https://app.rocketmoney.com",
          timeoutMs: 60_000,
          candidates: [
            {
              id: "first",
              title: "Rocket Money",
              username: "first@example.com",
              websites: ["https://app.rocketmoney.com"],
            },
            {
              id: "second",
              title: "Rocket Money",
              username: "second@example.com",
              websites: ["https://app.rocketmoney.com"],
            },
          ],
        }),
      );
      expect(yield* Queue.take(events)).toEqual({
        type: "loginApproval",
        ...key,
        requestId: "choose-1",
        approved: "once",
        selected: "second",
      });
      expect(approvalAsked).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "asks about a tab it does not show and a read with no tab, and closes a prompt the server stops waiting for",
    () =>
      Effect.gen(function* () {
        const guests: Array<Electron.WebContents | undefined> = [];
        const host = yield* DesktopBrowserHost.make.pipe(
          Effect.provideService(
            LoginApprovalDialog.LoginApprovalDialog,
            LoginApprovalDialog.LoginApprovalDialog.of({
              ask: (guest, prompt, cancelled) =>
                prompt.requestId === "request-3"
                  ? // Open until the server cancels it, as a dialog nobody answers.
                    Effect.callback<LoginApprovalDialog.LoginApprovalAnswer>((resume) => {
                      cancelled?.addEventListener("abort", () => resume(Effect.succeed(false)));
                    })
                  : Effect.sync(() => {
                      guests.push(guest);
                      return prompt.kind === "identityRead" ? "thread" : "once";
                    }),
            }),
          ),
        );
        const reader = yield* takeEvents(host, 3).pipe(Effect.forkScoped);
        const prompt = {
          type: "loginApproval",
          providerLabel: "Work",
          loginTitle: "Grafana",
          origin: "https://grafana.example.com",
          timeoutMs: 60_000,
        };

        yield* Effect.yieldNow;
        yield* host.handleCommandLine(encodeJson({ ...prompt, ...key, requestId: "request-1" }));
        yield* host.handleCommandLine(
          encodeJson({
            type: "loginApproval",
            threadId: key.threadId,
            requestId: "request-2",
            kind: "identityRead",
            providerLabel: "Work",
            loginTitle: "Me",
            timeoutMs: 60_000,
          }),
        );
        yield* host.handleCommandLine(
          encodeJson({ ...prompt, threadId: "remote-thread", requestId: "request-3" }),
        );
        yield* host.handleCommandLine(
          encodeJson({ type: "loginApprovalCancel", requestId: "request-3" }),
        );

        const answers = yield* Fiber.join(reader);
        expect(answers).toEqual([
          { type: "loginApproval", ...key, requestId: "request-1", approved: "once" },
          {
            type: "loginApproval",
            threadId: key.threadId,
            requestId: "request-2",
            approved: "thread",
          },
          {
            type: "loginApproval",
            threadId: "remote-thread",
            requestId: "request-3",
            approved: false,
          },
        ]);
        expect(guests).toEqual([undefined, undefined]);
      }).pipe(Effect.scoped),
  );

  it.effect("knows which of a tab's pages may show a login the server filled", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const page = { loaderId: "doc-1", loadedBy: "navigate", refuse: false };
      const asked: Array<string> = [];
      const guest = {
        debugger: {
          sendCommand: async (method: string) => {
            asked.push(method);
            if (page.refuse) throw new Error("No debugger attached.");
            if (method === "Page.createIsolatedWorld") return { executionContextId: 5 };
            if (method === "Runtime.evaluate") return { result: { value: page.loadedBy } };
            return { frameTree: { frame: { id: "main", loaderId: page.loaderId } } };
          },
        },
      } as unknown as Electron.WebContents;
      // A tab never filled is not asked about.
      expect(yield* host.mayShowFill(key, guest)).toBe(false);
      expect(asked).toEqual([]);
      yield* host.handleCommandLine(encodeJson({ type: "loginFilled", ...key, document: "doc-1" }));
      expect(yield* host.mayShowFill(key, guest)).toBe(true);
      expect(yield* host.mayShowFill({ ...key, tabId: "tab-2" }, guest)).toBe(false);
      // Any other page of the tab is clear only when a fresh visit or a reload loaded it.
      for (const [loadedBy, shows] of [
        ["navigate", false],
        ["reload", false],
        ["back_forward", true],
        ["", true],
      ] as const) {
        Object.assign(page, { loaderId: "doc-2", loadedBy });
        expect(yield* host.mayShowFill(key, guest)).toBe(shows);
      }
      // A page that cannot be asked counts as showing it.
      Object.assign(page, { loadedBy: "navigate", refuse: true });
      expect(yield* host.mayShowFill(key, guest)).toBe(true);
    }),
  );

  it.effect("tells a later backend of a tab only once its page has loaded afresh", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      const opened = { destroy: vi.fn(), isDestroyed: () => false, once: vi.fn() };
      const closed = { destroy: vi.fn(), isDestroyed: () => true, once: vi.fn() };
      host.attach(key, debuggee.tab);
      for (const window of [opened, closed]) {
        host.windowOpened(debuggee.tab.webContents, window as unknown as Electron.BrowserWindow);
      }
      // The first backend finds the tab as it is: nothing drove it before.
      expect(yield* Queue.take(yield* connectBackend(host))).toEqual({ type: "attached", ...key });
      expect(debuggee.loads).toEqual([]);

      // A later one has forgotten where script ran and what was filled, so the page starts over,
      // and a window it opened, where script could live on, goes.
      const later = yield* connectBackend(host);
      expect(opened.destroy).toHaveBeenCalledTimes(1);
      expect(closed.destroy).not.toHaveBeenCalled();
      expect(debuggee.loads).toEqual(["http://localhost/"]);
      expect(debuggee.refuseUnload()).toBe(false);
      expect(yield* Queue.size(later)).toBe(0);
      debuggee.commit();
      expect(yield* Queue.take(later)).toEqual({ type: "attached", ...key });
      // No login was filled in it, so its history stays.
      expect(debuggee.historyLength()).toBe(3);
      // The page is let go only while it is being replaced.
      expect(debuggee.refuseUnload()).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("a tab that comes back under a later backend starts afresh too", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      yield* connectBackend(host);
      host.detach(key);
      const later = yield* connectBackend(host);
      yield* Queue.clear(later);
      host.attach(key, debuggee.tab);
      yield* settle;
      expect(debuggee.loads).toEqual(["http://localhost/"]);
      expect(yield* Queue.size(later)).toBe(0);
      debuggee.commit();
      expect(yield* Queue.take(later)).toEqual({ type: "attached", ...key });
      // A tab first seen under this backend is told of at once.
      const fresh = makeDebuggee();
      host.attach({ ...key, tabId: "tab-2" }, fresh.tab);
      expect(yield* Queue.take(later)).toEqual({ type: "attached", ...key, tabId: "tab-2" });
      expect(fresh.loads).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "loses its history and its fills", keepsHistory: false },
    { name: "is kept from the backend when its history cannot be cleared", keepsHistory: true },
  ])("a tab a login was filled in $name before a later backend is told", ({ keepsHistory }) =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee({ keepsHistory });
      host.attach(key, debuggee.tab);
      yield* connectBackend(host);
      yield* host.handleCommandLine(
        encodeJson({ type: "loginFilled", ...key, document: "document-1" }),
      );
      const later = yield* connectBackend(host);
      // The history goes once the fresh page is up, so the filled page is no entry in it.
      expect(debuggee.historyLength()).toBe(3);
      debuggee.commit();
      yield* settle;
      expect(yield* Queue.clear(later)).toEqual(keepsHistory ? [] : [{ type: "attached", ...key }]);
      expect(debuggee.historyLength()).toBe(keepsHistory ? 3 : 1);
      expect(host.filledDocuments(key)).toBe(keepsHistory ? 1 : 0);
    }).pipe(Effect.scoped),
  );

  it.effect("a page whose address has a fragment is reloaded, as loading it would scroll it", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee({ url: "http://localhost/#/route" });
      host.attach(key, debuggee.tab);
      yield* connectBackend(host);
      const later = yield* connectBackend(host);
      expect(debuggee.loads).toEqual(["reload"]);
      debuggee.commit();
      expect(yield* Queue.take(later)).toEqual({ type: "attached", ...key });
    }).pipe(Effect.scoped),
  );

  it.effect("a page that will not load again gives way to a blank one, or is kept back", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      yield* connectBackend(host);
      const later = yield* connectBackend(host);
      // The load ends with the old document still up, as when its server sends nothing to show.
      debuggee.settleLoad();
      yield* settle;
      expect(debuggee.loads).toEqual(["http://localhost/", "about:blank"]);
      // The blank page does not come up either.
      yield* TestClock.adjust("1 minute");
      yield* settle;
      expect(yield* Queue.size(later)).toBe(0);
      expect(debuggee.refuseUnload()).toBe(true);
      // The next backend tries again.
      const next = yield* connectBackend(host);
      debuggee.commit();
      expect(yield* Queue.take(next)).toEqual({ type: "attached", ...key });
    }).pipe(Effect.scoped),
  );

  it.effect("announces a guest still loading its first page only once that page is up", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const loading = makeDebuggee({ loading: true });
      const other = { ...key, tabId: "tab-2" };
      const reader = yield* takeEvents(host, 3).pipe(Effect.forkScoped);

      yield* Effect.yieldNow;
      host.attach(key, loading.tab);
      host.setShown(key, true);
      host.attach(other, makeDebuggee().tab);
      loading.domReady();

      expect(yield* Fiber.join(reader)).toEqual([
        { type: "attached", ...other },
        { type: "attached", ...key },
        { type: "shown", ...key, shown: true },
      ]);
    }),
  );

  it.effect(
    "re-sends shown and recording to a backend that starts later and when a tab attaches again",
    () =>
      Effect.gen(function* () {
        const host = yield* makeDrawnHost;
        host.attach(key, makeDebuggee().tab);
        host.setShown(key, false);
        host.setRecording(key, true);
        const reader = yield* takeEvents(host, 8).pipe(Effect.forkScoped);

        yield* Effect.yieldNow;
        host.detach(key);
        host.attach(key, makeDebuggee().tab);
        host.setRecording(key, false);

        expect(yield* Fiber.join(reader)).toEqual([
          { type: "attached", ...key },
          { type: "shown", ...key, shown: false },
          { type: "recording", ...key, recording: true },
          { type: "detached", ...key },
          { type: "attached", ...key },
          { type: "shown", ...key, shown: false },
          { type: "recording", ...key, recording: true },
          { type: "recording", ...key, recording: false },
        ]);
      }),
  );

  it.effect(
    "hands the renderer the viewer size until the server lets go, exits, or the guest goes",
    () =>
      Effect.gen(function* () {
        const host = yield* DesktopBrowserHost.make;
        const sizes = yield* watchViewerSizes(host);
        const backend = yield* host.events.pipe(Stream.runDrain, Effect.forkScoped);
        yield* Effect.yieldNow;
        host.attach(key, makeDebuggee().tab);
        const viewerSize = (size: { width: number; height: number } | null) =>
          host.handleCommandLine(encodeJson({ type: "viewerSize", ...key, size }));

        yield* viewerSize({ width: 1200, height: 900 });
        yield* viewerSize({ width: 1200, height: 900 });
        yield* viewerSize({ width: 1000, height: 700 });
        yield* host.handleCommandLine(encodeJson({ type: "release", ...key }));
        yield* viewerSize({ width: 800, height: 600 });
        yield* Fiber.interrupt(backend);
        yield* viewerSize({ width: 700, height: 500 });
        host.detach(key);
        yield* Effect.yieldNow;

        expect(sizes).toEqual(["1200x900", "1000x700", null, "800x600", null, "700x500", null]);
      }),
  );

  it.effect("drops replies from a relay the server released", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const reader = yield* takeEvents(host, 2).pipe(Effect.forkScoped);

      yield* Effect.yieldNow;
      const command = (id: number, method: string) =>
        host.handleCommandLine(
          encodeJson({
            type: "cdp",
            ...key,
            message: encodeJson({ id, method, sessionId: "t3-preview-page" }),
          }),
        );
      yield* command(1, "Page.captureScreenshot");
      yield* host.handleCommandLine(encodeJson({ type: "release", ...key }));
      yield* command(2, "DOM.enable");
      yield* settle;
      debuggee.release();
      const [, reply] = yield* Fiber.join(reader);

      expect(reply).toMatchObject({ type: "cdp" });
      expect(decodeCdpReply((reply as { message: string }).message).id).toBe(2);
    }),
  );

  it.effect("flattens PNG screenshots onto white and leaves JPEG ones alone", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee({
        answer: (method) =>
          method === "Page.captureScreenshot" ? { data: "captured" } : undefined,
      });
      host.attach(key, { ...debuggee.tab, flattenScreenshot: (data) => `flattened ${data}` });
      const reader = yield* host.events.pipe(
        Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
        Stream.filter((event) => event.type === "cdp"),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );

      yield* Effect.yieldNow;
      const screenshot = (id: number, params: Record<string, unknown>) =>
        host.handleCommandLine(
          encodeJson({
            type: "cdp",
            ...key,
            message: encodeJson({
              id,
              method: "Page.captureScreenshot",
              params,
              sessionId: "t3-preview-page",
            }),
          }),
        );
      yield* screenshot(1, { format: "png" });
      yield* screenshot(2, {});
      yield* screenshot(3, { format: "jpeg", quality: 80 });
      const replies = (yield* Fiber.join(reader)).map((event) =>
        decodeScreenshotReply((event as { message: string }).message),
      );

      expect(replies).toEqual([
        { id: 1, result: { data: "flattened captured" } },
        { id: 2, result: { data: "flattened captured" } },
        { id: 3, result: { data: "captured" } },
      ]);
    }),
  );

  it.effect("sends a page one screenshot at a time", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);

      yield* command(host, 1, "Page.captureScreenshot");
      yield* command(host, 2, "Page.captureScreenshot");
      yield* command(host, 3, "DOM.enable");
      yield* settle;
      expect(debuggee.sent).toEqual([1, 3]);

      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(1);
      expect(debuggee.sent).toEqual([1, 3, 2]);
    }),
  );

  it.effect(
    "sends a screenshot once the client draws the guest at full detail, or soon after",
    () =>
      Effect.gen(function* () {
        const host = yield* DesktopBrowserHost.make;
        const debuggee = makeDebuggee();
        host.attach(key, debuggee.tab);
        const replies = yield* watchReplies(host);

        yield* command(host, 1, "Page.captureScreenshot");
        yield* settle;
        expect(debuggee.sent).toEqual([]);
        host.setCaptureDrawn(key, true);
        yield* settle;
        expect(debuggee.sent).toEqual([1]);
        debuggee.releaseFirst();
        expect(yield* Queue.take(replies)).toBe(1);

        // A client that never draws, such as a hidden window, only delays the capture.
        host.setCaptureDrawn(key, false);
        yield* command(host, 2, "Page.captureScreenshot");
        yield* settle;
        expect(debuggee.sent).toEqual([1]);
        yield* TestClock.adjust("1 second");
        yield* settle;
        expect(debuggee.sent).toEqual([1, 2]);
      }).pipe(Effect.scoped),
  );

  it.effect("prods a guest its window stopped drawing until what waits on it settles", () =>
    Effect.gen(function* () {
      let drawsWhenCaptured = true;
      let capturesStall = false;
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee({
        drawsOnlyWhenCaptured: () => drawsWhenCaptured,
        capturesStall: () => capturesStall,
      });
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);
      const painting = yield* watchPainting(host);

      yield* command(host, 1, "Page.captureScreenshot");
      yield* settle;
      expect(debuggee.sent).toEqual([1]);
      yield* TestClock.adjust("250 millis");
      expect(yield* Queue.take(replies)).toBe(1);
      expect(debuggee.nativeCaptures()).toBe(1);

      // A wait that settles within a frame is never prodded.
      yield* command(host, 3, "Page.captureScreenshot");
      yield* settle;
      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(3);
      yield* TestClock.adjust("1 second");
      expect(debuggee.nativeCaptures()).toBe(1);

      // A long wait is prodded less often as it goes on, once per tick though it holds focus too.
      drawsWhenCaptured = false;
      yield* command(host, 4, "Page.captureScreenshot");
      yield* settle;
      for (const [wait, prods] of [
        ["250 millis", 2],
        ["500 millis", 3],
        ["1 second", 4],
        ["2 seconds", 5],
        ["2 seconds", 6],
      ] as const) {
        yield* TestClock.adjust(wait);
        expect(debuggee.nativeCaptures()).toBe(prods);
      }
      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(4);
      yield* TestClock.adjust("10 seconds");
      expect(debuggee.nativeCaptures()).toBe(6);

      // A command that outlasts its first prod is painted like a capture, which also unthrottles it.
      // A wait the agent's turn gave up on is no longer prodded.
      yield* command(host, 5, "Runtime.evaluate");
      yield* settle;
      painting.length = 0;
      yield* TestClock.adjust("250 millis");
      expect(debuggee.nativeCaptures()).toBe(7);
      expect(painting).toEqual([true]);
      yield* host.handleCommandLine(
        encodeJson({ type: "turn", threadId: key.threadId, active: false }),
      );
      yield* TestClock.adjust("10 seconds");
      expect(debuggee.nativeCaptures()).toBe(7);
      expect(painting).toEqual([true, false]);
      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(5);

      // Captures Electron never settles pile up no further than two.
      capturesStall = true;
      yield* command(host, 6, "Runtime.evaluate");
      yield* settle;
      yield* TestClock.adjust("10 seconds");
      expect(debuggee.nativeCaptures()).toBe(9);
      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(6);
      // Even across a reattach of the same guest, as when DevTools closes.
      host.detach(key);
      host.attach(key, debuggee.tab);
      const reattached = yield* watchReplies(host);
      yield* command(host, 7, "Runtime.evaluate");
      yield* settle;
      yield* TestClock.adjust("10 seconds");
      expect(debuggee.nativeCaptures()).toBe(9);
      debuggee.releaseFirst();
      expect(yield* Queue.take(reattached)).toBe(7);
    }).pipe(Effect.scoped),
  );

  // regression: #51945 Playwright's setup of an iframe that went away kept capturing for days
  it.effect("stops prodding for a command sent to a frame that detached unanswered", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      yield* watchReplies(host);
      debuggee.emit("Target.attachedToTarget", {
        sessionId: "FRAME-SESSION",
        targetInfo: { targetId: "FRAME", type: "iframe" },
      });

      // No agent turn is running: Playwright sets up each new frame on its own.
      yield* host.handleCommandLine(
        encodeJson({
          type: "cdp",
          ...key,
          message: encodeJson({
            id: 1,
            method: "Runtime.runIfWaitingForDebugger",
            params: { id: 1 },
            sessionId: "FRAME-SESSION",
          }),
        }),
      );
      yield* settle;
      expect(debuggee.sessionIds).toEqual(["FRAME-SESSION"]);
      debuggee.emit("Target.detachedFromTarget", { sessionId: "FRAME-SESSION" });
      yield* TestClock.adjust("10 seconds");
      const afterDetach = debuggee.nativeCaptures();

      yield* TestClock.adjust("1 hour");
      expect(debuggee.nativeCaptures()).toBe(afterDetach);
    }).pipe(Effect.scoped),
  );

  // Each focus hold re-took Chromium's "Capturing" wake lock, so an idle page kept the display on.
  it.effect("leaves an idle guest unfocused while Playwright sets up targets the page starts", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      yield* watchReplies(host);
      const send = (id: number, method: string, sessionId: string) =>
        host.handleCommandLine(
          encodeJson({
            type: "cdp",
            ...key,
            message: encodeJson({ id, method, params: { id }, sessionId }),
          }),
        );

      // What Playwright sends, outside any turn, for a worker the page starts...
      debuggee.emit("Target.attachedToTarget", {
        sessionId: "WORKER-SESSION",
        targetInfo: { targetId: "WORKER", type: "worker" },
      });
      yield* send(1, "Runtime.enable", "WORKER-SESSION");
      yield* send(2, "Network.enable", "WORKER-SESSION");
      yield* send(3, "Runtime.runIfWaitingForDebugger", "WORKER-SESSION");
      yield* send(4, "Target.setAutoAttach", "WORKER-SESSION");
      // ...and for a target it does not drive, such as a service worker.
      yield* send(5, "Runtime.runIfWaitingForDebugger", "SERVICE-WORKER-SESSION");
      yield* send(6, "Target.detachFromTarget", "t3-preview-page");
      yield* settle;
      expect(debuggee.sent).toEqual([1, 2, 3, 4, 5, 6]);

      yield* TestClock.adjust("1 hour");
      expect(debuggee.focusEmulation).toEqual([]);
      expect(debuggee.nativeCaptures()).toBe(0);

      yield* command(host, 7, "Runtime.evaluate");
      yield* settle;
      expect(debuggee.focusEmulation).toEqual([true]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops waiting on a screenshot the page navigated away from", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);

      yield* command(host, 1, "Page.captureScreenshot");
      yield* command(host, 2, "Page.captureScreenshot");
      yield* command(host, 3, "Page.captureScreenshot");
      yield* settle;
      debuggee.navigate();
      expect(debuggee.sent).toEqual([1, 2]);

      // The superseded screenshot answering late must not start a third beside the second.
      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(1);
      expect(debuggee.sent).toEqual([1, 2]);

      debuggee.releaseFirst();
      expect(yield* Queue.take(replies)).toBe(2);
      expect(debuggee.sent).toEqual([1, 2, 3]);
    }),
  );

  it.effect("emulates focus while the server drives a guest, then lets a hidden one throttle", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);

      yield* command(host, 1, "DOM.enable");
      yield* settle;
      expect(debuggee.focusEmulation).toEqual([true]);
      expect(debuggee.sent).toEqual([1]);
      debuggee.release();
      yield* settle;

      yield* TestClock.adjust("4 seconds");
      yield* command(host, 2, "Input.dispatchMouseEvent");
      yield* settle;
      debuggee.release();
      yield* settle;
      yield* TestClock.adjust("4 seconds");
      expect(debuggee.focusEmulation).toEqual([true]);

      yield* TestClock.adjust("10 seconds");
      expect(debuggee.focusEmulation).toEqual([true, false]);

      yield* command(host, 3, "Page.captureScreenshot");
      yield* settle;
      expect(debuggee.focusEmulation).toEqual([true, false, true]);
      expect(debuggee.sent).toEqual([1, 2, 3]);
    }),
  );

  it.effect("keeps a guest focused while a command it is running is still pending", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);

      // An evaluation awaiting the page's next frame, which a throttled guest never paints.
      yield* command(host, 1, "Runtime.evaluate");
      yield* settle;
      expect(debuggee.sent).toEqual([1]);
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true]);

      debuggee.release();
      expect(yield* Queue.take(replies)).toBe(1);
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true, false]);
    }),
  );

  it.effect("keeps a guest the agent used focused through its turn's pauses", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const turn = (active: boolean) =>
        host.handleCommandLine(encodeJson({ type: "turn", threadId: key.threadId, active }));

      yield* turn(true);
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([]);

      yield* command(host, 1, "Input.dispatchKeyEvent");
      yield* settle;
      debuggee.release();
      yield* settle;
      // The model thinks between steps; a focus-sensitive menu must not blur meanwhile.
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true]);

      yield* turn(false);
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true, false]);
    }),
  );

  it.effect("keeps a streamed guest focused until its screencast ends", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);

      yield* command(host, 1, "Page.startScreencast");
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true]);

      yield* command(host, 2, "Page.stopScreencast");
      yield* settle;
      debuggee.release();
      yield* settle;
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true, false]);

      // A viewer whose connection went away without stopping its screencast.
      yield* command(host, 3, "Page.startScreencast");
      yield* settle;
      debuggee.release();
      yield* settle;
      yield* TestClock.adjust("1 minute");
      yield* host.handleCommandLine(encodeJson({ type: "release", ...key }));
      yield* TestClock.adjust("1 minute");
      expect(debuggee.focusEmulation).toEqual([true, false, true, false]);
    }),
  );

  // regression: #44003 agent typing into a cross-site iframe field was refused while the preview was unfocused
  it.effect("types into the cross-site frame holding an unfocused guest's focus", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      // The page's focus is an iframe whose document it cannot read; that frame focuses a field.
      const debuggee = makeDebuggee({
        answer: (method, sessionId) => {
          if (method === "Runtime.evaluate") {
            return sessionId === undefined
              ? { result: { type: "object", objectId: "FOCUSED-IFRAME" } }
              : { result: { type: "object", subtype: "null", value: null } };
          }
          if (method === "DOM.describeNode") return { node: { frameId: "FRAME" } };
          if (method === "Runtime.releaseObject") return {};
          return undefined;
        },
      });
      host.attach(key, debuggee.tab);
      const errors: Array<string> = [];
      yield* host.events.pipe(
        Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type !== "cdp") return;
            const { error } = decodeCdpError(event.message);
            if (error) errors.push(error.message);
          }),
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      debuggee.emit("Target.attachedToTarget", {
        sessionId: "FRAME-SESSION",
        targetInfo: { targetId: "FRAME", type: "iframe" },
      });

      yield* command(host, 1, "Input.insertText");
      yield* settle;
      debuggee.release();
      yield* settle;

      expect(errors).toEqual([]);
      expect(debuggee.methods).toContain("Input.insertText");
      expect(debuggee.sessionIds[debuggee.methods.indexOf("Input.insertText")]).toBe(
        "FRAME-SESSION",
      );
      expect(debuggee.focusEmulationCalls).toContainEqual({
        enabled: true,
        sessionId: undefined,
      });
      expect(debuggee.focusEmulationCalls).toContainEqual({
        enabled: true,
        sessionId: "FRAME-SESSION",
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "emulates focus in a late cross-site frame without holding the page behind its reply",
    () =>
      Effect.gen(function* () {
        const host = yield* makeDrawnHost;
        const debuggee = makeDebuggee({ deferFocus: true });
        host.attach(key, debuggee.tab);

        yield* command(host, 1, "DOM.enable");
        yield* settle;
        debuggee.settleFocus();
        yield* settle;

        debuggee.emit("Target.attachedToTarget", {
          sessionId: "LATE-FRAME-SESSION",
          targetInfo: { targetId: "LATE-FRAME", type: "iframe" },
        });
        debuggee.emit("Target.detachedFromTarget", { sessionId: "LATE-FRAME-SESSION" });
        yield* settle;
        yield* command(host, 2, "DOM.getDocument");
        yield* settle;

        expect(debuggee.focusEmulationCalls).toContainEqual({
          enabled: true,
          sessionId: "LATE-FRAME-SESSION",
        });
        expect(debuggee.sent).toContain(2);
      }).pipe(Effect.scoped),
  );

  it.effect("paints a hidden guest only while the screenshot it is taking is pending", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const painting = yield* watchPainting(host);

      yield* command(host, 1, "DOM.enable");
      yield* settle;
      expect(painting).toEqual([]);

      yield* command(host, 2, "Page.captureScreenshot");
      yield* command(host, 3, "Page.captureScreenshot");
      yield* settle;
      expect(painting).toEqual([true]);

      // The first answers once the guest paints; the queued one then takes its turn.
      debuggee.release();
      yield* settle;
      expect(debuggee.sent).toEqual([1, 2, 3]);
      debuggee.release();
      yield* settle;
      expect(painting).toEqual([true, false]);
    }),
  );

  it.effect("paints a streamed guest until its last screencast ends", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);
      const painting = yield* watchPainting(host);
      const raw = (message: Record<string, unknown>) =>
        host.handleCommandLine(encodeJson({ type: "cdp", ...key, message: encodeJson(message) }));

      yield* raw({ id: 1, method: "Target.attachToTarget", params: { targetId: "GUEST" } });
      yield* raw({ id: 2, method: "Target.attachToTarget", params: { targetId: "GUEST" } });
      expect([yield* Queue.take(replies), yield* Queue.take(replies)]).toEqual([1, 2]);
      yield* raw({ id: 3, method: "Page.startScreencast", sessionId: "t3-preview-page-1" });
      yield* raw({ id: 4, method: "Page.startScreencast", sessionId: "t3-preview-page-2" });
      yield* raw({ id: 5, method: "Page.stopScreencast", sessionId: "t3-preview-page-1" });
      yield* settle;
      debuggee.release();
      yield* settle;
      expect(painting).toEqual([true]);

      yield* raw({
        id: 6,
        method: "Target.detachFromTarget",
        params: { sessionId: "t3-preview-page-2" },
      });
      yield* settle;
      expect(painting).toEqual([true, false]);
    }),
  );

  it.effect("stops a guest's screencast once its last streaming session detaches", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);
      const raw = (message: Record<string, unknown>) =>
        host.handleCommandLine(encodeJson({ type: "cdp", ...key, message: encodeJson(message) }));
      const nativeStops = () =>
        debuggee.methods.filter((method) => method === "Page.stopScreencast").length;

      yield* raw({ id: 1, method: "Target.attachToTarget", params: { targetId: "GUEST" } });
      yield* raw({ id: 2, method: "Target.attachToTarget", params: { targetId: "GUEST" } });
      expect([yield* Queue.take(replies), yield* Queue.take(replies)]).toEqual([1, 2]);
      yield* raw({ id: 3, method: "Page.startScreencast", sessionId: "t3-preview-page-1" });
      yield* raw({ id: 4, method: "Page.startScreencast", sessionId: "t3-preview-page-2" });
      yield* settle;
      debuggee.release();
      // Streamers go without stopping, such as viewers that closed.
      yield* raw({
        id: 5,
        method: "Target.detachFromTarget",
        params: { sessionId: "t3-preview-page-1" },
      });
      yield* settle;
      expect(nativeStops(), "stopped the screencast another session still streams").toBe(0);
      yield* raw({
        id: 6,
        method: "Target.detachFromTarget",
        params: { sessionId: "t3-preview-page-2" },
      });
      const answered = [];
      for (let reply = 0; reply < 4; reply++) answered.push(yield* Queue.take(replies));
      expect(answered.toSorted()).toEqual([3, 4, 5, 6]);
      yield* settle;
      expect(nativeStops()).toBe(1);
    }),
  );

  it.effect("saves a server tab's download under its CDP guid where the server asked", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);
      const paths: Array<string> = [];
      const item = {
        setSavePath: (path: string) => void paths.push(path),
      } as unknown as Electron.DownloadItem;

      expect(host.placeDownload(debuggee.tab.webContents, item)).toBe(false);
      const sent = debuggee.nextSend();
      yield* host.handleCommandLine(
        encodeJson({
          type: "cdp",
          ...key,
          message: encodeJson({
            id: 1,
            method: "Browser.setDownloadBehavior",
            params: { behavior: "allowAndName", downloadPath: "/srv/downloads" },
          }),
        }),
      );
      yield* Effect.promise(() => sent);
      debuggee.release();
      expect(yield* Queue.take(replies)).toBe(1);
      debuggee.emit("Page.downloadWillBegin", { guid: "guid-1", suggestedFilename: "r.csv" });
      expect(host.placeDownload(makeDebuggee().tab.webContents, item)).toBe(false);
      expect(host.placeDownload(debuggee.tab.webContents, item)).toBe(true);
      expect(paths).toEqual(["/srv/downloads/guid-1"]);
      expect(host.placeDownload(debuggee.tab.webContents, item)).toBe(false);
    }),
  );

  it.effect.each(["CDP", "Electron"])(
    "forwards a human download only after its copy finishes when %s completes first",
    (first) =>
      Effect.gen(function* () {
        const host = yield* makeDrawnHost;
        const debuggee = makeDebuggee({ answer: () => ({}) });
        host.attach(key, debuggee.tab);
        const downloads: string[] = [];
        const replies = yield* watchReplies(host, [], downloads);
        yield* enableDownloadEvents(host, replies);

        const copied = yield* Deferred.make<void>();
        let savePath = "";
        const item = Object.assign(new NodeEvents.EventEmitter(), {
          setSavePath: (path: string) => {
            savePath = path;
          },
          getSavePath: () => savePath,
          getFilename: () => "r.csv",
        });
        debuggee.emit("Page.downloadWillBegin", { guid: "human" });
        expect(
          host.placeDownload(
            debuggee.tab.webContents,
            item as unknown as Electron.DownloadItem,
            (source, name) => {
              expect([source, name]).toEqual(["/srv/downloads/human", "r.csv"]);
              return Deferred.await(copied);
            },
          ),
        ).toBe(true);

        const completed = { guid: "human", state: "completed" };
        if (first === "Electron") item.emit("done", {}, "completed");
        debuggee.emit("Page.downloadProgress", completed);
        yield* settle;
        expect(downloads, "Playwright can delete the staged download before the copy").toEqual([]);
        if (first === "CDP") item.emit("done", {}, "completed");

        // Other downloads can complete even while this copy is waiting.
        const agent = { guid: "agent", state: "completed" };
        debuggee.emit("Page.downloadWillBegin", { guid: "agent" });
        expect(
          host.placeDownload(debuggee.tab.webContents, item as unknown as Electron.DownloadItem),
        ).toBe(true);
        debuggee.emit("Page.downloadProgress", agent);
        const progress = (params: typeof completed) =>
          encodeJson({ method: "Browser.downloadProgress", params });
        yield* settle;
        expect(downloads).toEqual([progress(agent)]);
        yield* Deferred.succeed(copied, undefined);
        yield* settle;
        expect(downloads).toEqual([progress(agent), progress(completed)]);
        yield* TestClock.adjust("30 seconds");
        expect(downloads).toEqual([progress(agent), progress(completed)]);
      }),
  );

  it.effect("tells a download the person clicked from one the agent's input started", () =>
    Effect.gen(function* () {
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);

      yield* host.handleCommandLine(
        encodeJson({
          type: "cdp",
          ...key,
          message: encodeJson({ id: 1, method: "DOM.getDocument", params: {} }),
        }),
      );
      expect(host.humanStartedDownload(debuggee.tab.webContents)).toBe(true);
      yield* host.handleCommandLine(
        encodeJson({
          type: "cdp",
          ...key,
          message: encodeJson({
            id: 2,
            method: "Input.dispatchMouseEvent",
            params: { type: "mousePressed", x: 1, y: 1 },
          }),
        }),
      );
      expect(host.humanStartedDownload(debuggee.tab.webContents)).toBe(false);
    }),
  );

  // regression: #47934 a page script the agent still awaits lost its download to the user
  it.effect("keeps a download with the agent while its slow page script is still running", () =>
    Effect.gen(function* () {
      using now = vi.spyOn(performance, "now").mockReturnValue(10_000);
      const host = yield* makeDrawnHost;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const replies = yield* watchReplies(host);

      const sent = debuggee.nextSend();
      yield* command(host, 1, "Runtime.evaluate");
      yield* Effect.promise(() => sent);
      now.mockReturnValue(16_000);
      expect(host.humanStartedDownload(debuggee.tab.webContents)).toBe(false);

      debuggee.release();
      expect(yield* Queue.take(replies)).toBe(1);
      expect(host.humanStartedDownload(debuggee.tab.webContents)).toBe(false);
    }),
  );

  it.effect("keeps downloads with the agent after its script returned, until a person acts", () =>
    Effect.gen(function* () {
      let time = 10_000;
      using _now = vi.spyOn(performance, "now").mockImplementation(() => time);
      const host = yield* makeDrawnHost;
      const { webContents } = makeDebuggee().tab;
      const press = (type: string) => webContents.emit("before-mouse-event" as never, {}, { type });
      const debuggee = makeDebuggee({
        answer: (method) => (method === "Input.dispatchMouseEvent" ? undefined : {}),
      });
      const tab = { ...debuggee.tab, webContents };
      host.attach(key, tab);
      const replies = yield* watchReplies(host);
      const run = (method: string, params: Record<string, unknown>) =>
        Effect.gen(function* () {
          const sent = method === "Input.dispatchMouseEvent" ? debuggee.nextSend() : null;
          yield* host.handleCommandLine(
            encodeJson({
              type: "cdp",
              ...key,
              message: encodeJson({ id: 1, method, params, sessionId: "t3-preview-page" }),
            }),
          );
          if (sent) {
            yield* Effect.promise(() => sent);
            // Over a rounded cross-site frame Electron reports the press only after the send returns.
            press("mouseDown");
            debuggee.release();
          }
          yield* Queue.take(replies);
          time += 60_000;
          return host.humanStartedDownload(webContents);
        });
      const script = { expression: "0", awaitPromise: true, returnByValue: true };
      const read = { expression: "0", returnByValue: true };

      expect(yield* run("Runtime.evaluate", read), "the server's own read").toBe(true);
      expect(yield* run("Runtime.evaluate", { ...read, contextId: 7 })).toBe(true);
      expect(yield* run("Runtime.evaluate", script)).toBe(false);
      press("mouseMove");
      expect(host.humanStartedDownload(webContents), "a pointer passing over").toBe(false);
      press("mouseDown");
      expect(host.humanStartedDownload(webContents), "a person's press").toBe(true);

      const agentPress = { type: "mousePressed", x: 1, y: 1 };
      expect(yield* run("Input.dispatchMouseEvent", agentPress)).toBe(false);
      press("mouseDown");
      expect(host.humanStartedDownload(webContents), "a press after the agent's").toBe(true);
      expect(yield* run("Input.dispatchMouseEvent", agentPress)).toBe(false);
      host.personTookPage(webContents);
      expect(host.humanStartedDownload(webContents), "the window's own toolbar").toBe(true);
    }),
  );

  const startNavigation =
    (isSameDocument: boolean) => (debuggee: ReturnType<typeof makeDebuggee>) =>
      debuggee.tab.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument });
  it.effect.each([
    {
      name: "a new document starts loading",
      before: () => {},
      during: startNavigation(false),
      delivered: [],
    },
    {
      name: "the loading document commits",
      before: startNavigation(false),
      during: (debuggee: ReturnType<typeof makeDebuggee>) => debuggee.navigate(),
      delivered: [],
    },
    {
      name: "the page changes its own history",
      before: () => {},
      during: startNavigation(true),
      delivered: ["Input.dispatchMouseEvent"],
    },
  ])(
    "drops a press waiting on host composition only if the guest leaves its document: $name",
    ({ before, during, delivered }) =>
      Effect.gen(function* () {
        const host = yield* makeDrawnHost;
        const dispatched: Array<string> = [];
        const debuggee = makeDebuggee({
          answer: (method) => {
            if (!method.startsWith("Input.")) return undefined;
            dispatched.push(method);
            return {};
          },
        });
        const started = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        Object.assign(debuggee.tab.webContents, {
          hostWebContents: {
            isDestroyed: () => false,
            executeJavaScript: () => {
              started.resolve();
              return finished.promise;
            },
          },
        });
        host.attach(key, debuggee.tab);
        const replies = yield* watchReplies(host);
        before(debuggee);
        const message = {
          id: 1,
          method: "Input.dispatchMouseEvent",
          sessionId: "t3-preview-page",
          params: { type: "mousePressed" },
        };
        yield* host.handleCommandLine(
          encodeJson({ type: "cdp", ...key, message: encodeJson(message) }),
        );
        yield* Effect.promise(() => started.promise);
        during(debuggee);
        finished.resolve();
        expect(yield* Queue.take(replies)).toBe(1);
        expect(dispatched).toEqual(delivered);
      }).pipe(Effect.scoped),
  );

  it.effect("relays no input to a guest while the person at its window annotates it", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee();
      let annotating = true;
      host.attach(key, { ...debuggee.tab, annotating: () => annotating });
      const refusals: Array<number> = [];
      yield* host.events.pipe(
        Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type !== "cdp") return;
            const { id } = decodeCdpMessage(event.message);
            const { error } = decodeCdpError(event.message);
            if (id !== undefined && error?.message.includes("annotat")) refusals.push(id);
          }),
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      const raw = (message: Record<string, unknown>) =>
        host.handleCommandLine(encodeJson({ type: "cdp", ...key, message: encodeJson(message) }));
      yield* raw({ id: 1, method: "Target.attachToTarget", params: { targetId: "GUEST" } });
      yield* settle;

      // A viewer's own session and the page's, as a person and an agent send them.
      yield* raw({
        id: 10,
        method: "Input.dispatchKeyEvent",
        params: { id: 10, type: "rawKeyDown" },
        sessionId: "t3-preview-page-1",
      });
      yield* command(host, 11, "Input.insertText");
      yield* command(host, 12, "Input.dispatchKeyEvent");
      yield* settle;
      expect(debuggee.methods).toEqual([]);
      expect(refusals).toEqual([10, 11, 12]);

      // The page stays readable meanwhile, and input resumes once the annotation ends.
      yield* command(host, 20, "DOM.getDocument");
      yield* settle;
      expect(debuggee.methods).toEqual(["DOM.getDocument"]);
      annotating = false;
      yield* command(host, 21, "Input.insertText");
      yield* settle;
      expect(debuggee.methods).toHaveLength(2);
      expect(refusals).toEqual([10, 11, 12]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a viewer answer the dialog of a reload the page's unsaved-changes guard blocks",
    () =>
      Effect.gen(function* () {
        const host = yield* DesktopBrowserHost.make;
        const debuggee = makeDebuggee();
        host.attach(key, debuggee.tab);
        const dialogEvents: Array<string> = [];
        yield* host.events.pipe(
          Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event.type !== "cdp") return;
              const { method, sessionId } = decodeCdpMessage(event.message);
              if (method?.includes("Dialog") && sessionId === "t3-preview-page") {
                dialogEvents.push(method.slice("Page.javascriptDialog".length));
              }
            }),
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;
        const raw = (message: Record<string, unknown>) =>
          host.handleCommandLine(encodeJson({ type: "cdp", ...key, message: encodeJson(message) }));
        yield* raw({ id: 1, method: "Target.setAutoAttach", params: {} });
        yield* raw({ id: 2, method: "Target.attachToTarget", params: { targetId: "GUEST" } });
        yield* settle;
        // A streamed viewer reloads on its own session; the dialog is answered on the page's.
        const reload = (id: number) =>
          raw({ id, method: "Page.reload", params: {}, sessionId: "t3-preview-page-1" });
        const answer = (id: number, accept: boolean) =>
          raw({
            id,
            method: "Page.handleJavaScriptDialog",
            params: { accept },
            sessionId: "t3-preview-page",
          });

        // Electron closes the dialog at once; the server must still see it open.
        yield* reload(10);
        yield* settle;
        expect(debuggee.blockUnload()).toBe(false);
        expect(dialogEvents).toEqual(["Opening"]);

        // Stay: the dialog closes and the page is left alone.
        yield* answer(11, false);
        yield* settle;
        expect(dialogEvents).toEqual(["Opening", "Closed"]);
        expect(debuggee.reloads()).toBe(1);

        // Leave: the reload is sent again and passes the guard without a second dialog.
        yield* reload(20);
        yield* settle;
        expect(debuggee.blockUnload()).toBe(false);
        yield* answer(21, true);
        yield* settle;
        expect(dialogEvents).toEqual(["Opening", "Closed", "Opening", "Closed"]);
        expect(debuggee.reloads()).toBe(3);
        expect(debuggee.blockUnload()).toBe(true);
        expect(dialogEvents).toHaveLength(4);

        // An unload no server command asked for stays blocked, and its dialog closes as before.
        expect(debuggee.blockUnload()).toBe(false);
        expect(dialogEvents.slice(4)).toEqual(["Opening", "Closed"]);
        expect(debuggee.methods).not.toContain("Page.handleJavaScriptDialog");
      }).pipe(Effect.scoped),
  );
});
