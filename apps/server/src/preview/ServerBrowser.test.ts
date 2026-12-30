import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Playwright download mocks perform real file operations outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { PreviewTabId, type PreviewNavStatus } from "@t3tools/contracts/preview";
import type {
  PreviewAutomationOperation,
  PreviewAutomationResizeResult,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import type {
  BrowserSecretEscalation,
  PreviewAutomationFillIdentityResult,
  PreviewAutomationFillLoginResult,
  PreviewAutomationFillNewLoginResult,
  PreviewAutomationReadIdentityResult,
  PreviewLoginChoice,
} from "@t3tools/contracts/previewLogin";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type {
  SecretRelayAnswer,
  SecretRelayKind,
  SecretRelayRequest,
  SecretRelayStreamItem,
} from "@t3tools/contracts/secretRelay";
import { SecretProviderKind } from "@t3tools/contracts/settings";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { beforeEach, expect, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as SecretRelay from "../secrets/SecretRelay.ts";
import * as Settings from "../serverSettings.ts";
import * as BrowserLogins from "./BrowserLogins.ts";
import * as BrowserSecretAccess from "./BrowserSecretAccess.ts";
import * as DesktopChannel from "./DesktopBrowserChannel.ts";
import * as Manager from "./Manager.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import * as ServerBrowserLoginFill from "./ServerBrowserLoginFill.ts";
import * as ServerBrowserNewLogin from "./ServerBrowserNewLogin.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import { SessionControl } from "./SessionControl.ts";

const fakeContextsLayer = Layer.succeed(ServerBrowser.ServerBrowserContextsProvider, {
  grantPreviewPermissions: async () => {},
  presentAsChrome: async () => {},
  create: (options) => ({
    async contextFor(profileId: string, isolationKey?: string) {
      if (realContextOverride) return realContextOverride;
      contextRequests.push({ profileId, isolated: isolationKey !== undefined });
      if (realContext) return realContext;
      if (contextFailure) throw contextFailure;
      const context = makeContext(options.onContextClose);
      const setupFailure = pageSetupFailure;
      if (setupFailure) {
        context.newCDPSession = async () => {
          throw setupFailure;
        };
      }
      contexts.push(context);
      return context as unknown as BrowserContext;
    },
    async scratchPage() {
      if (encoderPageOverride) return encoderPageOverride;
      // A real tab's recording is encoded by a real page, so stopping it yields a video.
      if (realContext) return (await realContext.browser()!.newContext()).newPage();
      return makeEncoderPage() as unknown as Page;
    },
    async connectDesktopPage(endpoint: string) {
      if (realContext) {
        const browser = { close: async () => {} } as unknown as Browser;
        return { browser, page: await realContext.newPage() };
      }
      const context = makeContext(undefined, desktopPageUrl);
      context.page.viewportSize.mockReturnValue(null);
      const browser = { close: vi.fn(async () => {}) };
      desktopConnections.push({ endpoint, context, browser });
      return { browser: browser as unknown as Browser, page: context.page as unknown as Page };
    },
    async clearProfile() {},
    async close() {
      for (const context of contexts) await context.close();
    },
  }),
});

const PNG_HEADER = (() => {
  const header = Buffer.alloc(24);
  header.write("IHDR", 12);
  header.writeUInt32BE(1280, 16);
  header.writeUInt32BE(800, 20);
  return header.toString("base64");
})();

const makeJpeg = (width: number, height: number) => {
  const bytes = Buffer.alloc(17);
  bytes.writeUInt16BE(0xffd8, 0);
  bytes.writeUInt16BE(0xffc0, 2);
  bytes.writeUInt16BE(11, 4);
  bytes[6] = 8;
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  bytes[11] = 1;
  bytes.writeUInt16BE(0xffd9, 15);
  return bytes.toString("base64");
};

function makeSession(viewport: { width: number; height: number }) {
  const events = new NodeEvents.EventEmitter();
  return {
    on: vi.fn((name: string, callback: (...args: unknown[]) => void) => events.on(name, callback)),
    off: (name: string, callback: (...args: unknown[]) => void) => events.off(name, callback),
    emit: (name: string, ...args: unknown[]) => events.emit(name, ...args),
    emitAsync: (name: string, ...args: unknown[]) =>
      Promise.all(events.listeners(name).map((listener) => listener(...args))),
    detach: vi.fn(async () => {}),
    send: vi.fn(async (method: string, input?: unknown): Promise<Record<string, unknown>> => {
      if (method === "Page.getNavigationHistory") return { currentIndex: 0, entries: [{}] };
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0 } };
      if (method === "Page.captureScreenshot") {
        if ((input as { format: string }).format === "jpeg" && heldStill) await heldStill();
        // A snapshot sizes its screenshot from the PNG header; viewers get JPEG frames as-is.
        return { data: (input as { format: string }).format === "png" ? PNG_HEADER : "ZnJhbWU=" };
      }
      // Snapshots shrink their screenshot in the page; the header stands in for the result.
      if (method === "Runtime.callFunctionOn") return { result: { value: PNG_HEADER } };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") {
        const worldContexts: Record<string, number> = {
          "t3-preview-viewport": 9,
          "t3-preview-title": 11,
          "t3-preview": 1,
        };
        return {
          executionContextId: worldContexts[(input as { worldName: string }).worldName] ?? 7,
        };
      }
      // A title watch answers at once and reports a change through its binding.
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 11)
        return { result: { type: "undefined" } };
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 1) {
        return { result: { value: [] } };
      }
      // The recorder drops its last copy on every copy or cut key it sees.
      if (
        method === "Input.dispatchKeyEvent" &&
        ["copy", "cut"].includes((input as { commands?: Array<string> }).commands?.[0] ?? "")
      ) {
        pageCopy = keyCopy;
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 7) {
        const value = pageCopy;
        pageCopy = "";
        return { result: { value } };
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 9)
        return desktopSizeAnswer?.() ?? { result: { value: { ...viewport } } };
      return { result: { value: "evaluated" } };
    }),
  };
}

function fileChooserElement(accept: string) {
  return {
    getAttribute: async () => accept,
    evaluate: (probe: (element: { ownerDocument: unknown }) => boolean) =>
      Promise.resolve(
        probe({
          ownerDocument: (globalThis as typeof globalThis & { document?: unknown }).document,
        }),
      ),
  };
}

function makeContext(onClose?: (context: BrowserContext) => void, initialUrl = "about:blank") {
  const events = new NodeEvents.EventEmitter();
  const sessions: ReturnType<typeof makeSession>[] = [];
  let url = initialUrl;
  let viewport: ReturnType<Page["viewportSize"]> = { width: 1280, height: 800 };
  const cssViewport = { width: 1920, height: 1080 };
  let closed = false;
  let contextClosed = false;
  const page = {
    on: (name: string, callback: (...args: unknown[]) => void) => events.on(name, callback),
    once: (name: string, callback: (...args: unknown[]) => void) => events.once(name, callback),
    off: (name: string, callback: (...args: unknown[]) => void) => events.off(name, callback),
    emit: (name: string, ...args: unknown[]) => events.emit(name, ...args),
    emitAsync: (name: string, ...args: unknown[]) =>
      Promise.all(events.listeners(name).map((listener) => listener(...args))),
    setDefaultTimeout: vi.fn(),
    setDefaultNavigationTimeout: vi.fn(),
    context: () => context,
    mainFrame: () => page,
    frames: () => [page],
    url: () => url,
    commit: (next: string) => {
      url = next;
    },
    title: vi.fn(async () => "test page"),
    viewportSize: vi.fn(() => viewport),
    setViewportSize: vi.fn(async (size: typeof viewport) => {
      viewport = size;
    }),
    goto: vi.fn(async (next: string, _options?: { timeout?: number; waitUntil?: string }) => {
      const pending = initialNavigation;
      initialNavigation = null;
      await pending?.();
      url = next;
      events.emit("load");
    }),
    goBack: vi.fn(async () => {}),
    goForward: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    emulateMedia: vi.fn(async () => {}),
    waitForLoadState: vi.fn(async (_state?: string, _options?: { timeout?: number }) => {}),
    evaluate: vi.fn(async () => ({
      url,
      title: "test page",
      loading: false,
      visibleText: "delete",
    })),
    ariaSnapshot: vi.fn(async () => '- button "delete" [ref=e1]'),
    locator: vi.fn((): unknown => {
      throw new Error("Unexpected locator action");
    }),
    isClosed: () => closed,
    // Models Playwright: unload handlers always run, but `beforeunload` only with
    // `runBeforeUnload`, and a guarding page stays open behind a `beforeunload` dialog.
    beforeUnload: "none" as "none" | "listen" | "guard",
    unloadEvents: [] as string[],
    beforeUnloadDialog: null as null | {
      accept: ReturnType<typeof vi.fn>;
      dismiss: ReturnType<typeof vi.fn>;
    },
    // Set to hold the page open after `beforeunload` until resolved, as Playwright's
    // `runBeforeUnload` close resolves before the page actually closes.
    unloadGate: null as PromiseWithResolvers<void> | null,
    pagehideBinding: null as (() => void) | null,
    pagehideWatched: Promise.withResolvers<void>(),
    close: vi.fn(async (options?: { runBeforeUnload?: boolean }) => {
      if (closed) return;
      const finish = () => {
        if (closed) return;
        page.unloadEvents.push("pagehide");
        page.pagehideBinding?.();
        page.unloadEvents.push("visibilitychange");
        closed = true;
        events.emit("close");
      };
      if (!options?.runBeforeUnload || page.beforeUnload === "none") return finish();
      page.unloadEvents.push("beforeunload");
      if (page.beforeUnload === "listen" && page.unloadGate) {
        void page.unloadGate.promise.then(finish);
        return;
      }
      if (page.beforeUnload === "listen") return finish();
      const dialog = {
        type: () => "beforeunload",
        message: () => "",
        defaultValue: () => "",
        accept: vi.fn(async () => finish()),
        dismiss: vi.fn(async () => {}),
      };
      page.beforeUnloadDialog = dialog;
      events.emit("dialog", dialog);
    }),
  };
  const context = {
    page,
    sessions,
    cssViewport,
    newPage: async () => page as unknown as Page,
    grantPermissions: vi.fn(async () => {}),
    newCDPSession: async (_target: unknown) => {
      const session = makeSession(cssViewport);
      const send = session.send.getMockImplementation()!;
      // A desktop close listens for `pagehide` through a binding on this session.
      session.send.mockImplementation(async (method, input) => {
        const binding = (input as { expression?: string } | undefined)?.expression?.match(
          /pagehide", \(\) => (\w+)\(/,
        )?.[1];
        if (method !== "Runtime.evaluate" || !binding) return send(method, input);
        page.pagehideBinding = () => session.emit("Runtime.bindingCalled", { name: binding });
        page.pagehideWatched.resolve();
        return { result: { type: "undefined" } };
      });
      sessions.push(session);
      return session;
    },
    closing: Promise.withResolvers<void>(),
    close: vi.fn(async () => {
      if (contextClosed) return;
      contextClosed = true;
      context.closing.resolve();
      await page.close();
      onClose?.(context as unknown as BrowserContext);
    }),
  };
  return context;
}

// Runs the real encoder script against fake canvas and MediaRecorder globals.
function makeEncoderPage() {
  let paintedFrame = "";
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage(bitmap: { pixels: string }) {
        paintedFrame = bitmap.pixels;
      },
      fillRect() {},
    }),
    captureStream: (frameRate?: number) => ({
      frameRate,
      getTracks: () => [],
      getVideoTracks: () => [{ requestFrame() {} }],
    }),
  };
  const video = {
    play: async () => {},
    pause() {},
    requestVideoFrameCallback: (callback: () => void) => queueMicrotask(callback),
  };
  class FakeMediaRecorder {
    static isTypeSupported = (type: string) => type === "video/webm";
    mimeType = "video/webm";
    state = "inactive";
    onstart: (() => void) | null = null;
    onstop: (() => void) | null = null;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    readonly stream: { frameRate?: number };
    constructor(stream: { frameRate?: number }) {
      this.stream = stream;
    }
    start() {
      this.state = "recording";
      this.onstart?.();
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([paintedFrame]) });
      this.onstop?.();
    }
  }
  const sandbox: Record<string, unknown> = {
    document: { createElement: (tag: string) => (tag === "video" ? video : canvas) },
    Path2D: function Path2D() {},
    MediaRecorder: FakeMediaRecorder,
    createImageBitmap: async (blob: Blob) => ({
      width: 1280,
      height: 800,
      pixels: await blob.text(),
      close() {},
    }),
    atob,
    btoa,
    Blob,
    performance,
    setInterval,
    clearInterval,
  };
  sandbox.window = sandbox;
  const context = NodeVM.createContext(sandbox);
  return {
    ...makeContext().page,
    evaluate: vi.fn(async (script: string | ((arg: unknown) => unknown), arg?: unknown) =>
      typeof script === "string"
        ? NodeVM.runInContext(script, context)
        : NodeVM.runInContext(`(${script.toString()})`, context)(arg),
    ),
  };
}

const contexts: ReturnType<typeof makeContext>[] = [];
let encoderPageOverride: Page | undefined;
let realContextOverride: BrowserContext | undefined;
const contextRequests: Array<{ profileId: string; isolated: boolean }> = [];
let heldStill: (() => Promise<void>) | null = null;
let pageCopy = "";
let keyCopy = "";
let contextFailure: Error | null = null;
let pageSetupFailure: Error | null = null;
let initialNavigation: (() => Promise<void>) | null = null;
let desktopRendersNext = false;
let desktopPageUrl = "about:blank";
/** A real headless Chromium context handed out instead of the fakes, when set. */
let realContext: BrowserContext | null = null;
/** Replaces the answer to the desktop page's size reads. */
let desktopSizeAnswer: (() => Promise<Record<string, unknown>>) | null = null;
const desktopDetaches = new NodeEvents.EventEmitter();
let desktopDetachReady = Promise.withResolvers<void>();
let desktopReleased = Promise.withResolvers<void>();
const desktopTabs = new Set<string>();
const desktopRenders = (tabId: string) => {
  if (desktopRendersNext) {
    desktopRendersNext = false;
    desktopTabs.add(tabId);
  }
  return desktopTabs.has(tabId);
};
const shownDesktopTabs = new (class extends Set<string> {
  override add(tabId: string) {
    super.add(tabId);
    desktopDetaches.emit("shown", tabId);
    return this;
  }
})();
const releasedDesktopTabs: Array<string> = [];
const desktopConnections: Array<{
  endpoint: string;
  context: ReturnType<typeof makeContext>;
  browser: { close: ReturnType<typeof vi.fn> };
}> = [];
const testThread = {
  threadId: ThreadId.make("browser-test-thread"),
  providerSessionId: "agent-a",
  providerInstanceId: ProviderInstanceId.make("codex"),
};
const scope = {
  environmentId: EnvironmentId.make("browser-test-environment"),
  thread: testThread,
  client: undefined,
  requestNamespace: "browser-test",
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const asSession = (providerSessionId: string) => ({
  ...scope,
  thread: { ...testThread, providerSessionId },
});
const dependencies = Layer.mergeAll(
  Broker.layer,
  Manager.layer,
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(scope.environmentId),
    getDescriptor: Effect.die("unused descriptor"),
  }),
  PreviewBrowser.layer.pipe(Layer.provide(FetchHttpClient.layer)),
  Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
    available: true,
    awaitAttached: (key) => Effect.sync(() => desktopRenders(key.tabId)),
    detached: Stream.callback<{ threadId: string; tabId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onDetach = (key: { threadId: string; tabId: string }) =>
            Queue.offerUnsafe(queue, key);
          desktopDetaches.on("detach", onDetach);
          desktopDetachReady.resolve();
          return onDetach;
        }),
        (onDetach) => Effect.sync(() => desktopDetaches.off("detach", onDetach)),
      ),
    ),
    attached: Stream.callback<{ threadId: string; tabId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onAttach = (key: { threadId: string; tabId: string }) =>
            Queue.offerUnsafe(queue, key);
          desktopDetaches.on("attach", onAttach);
          return onAttach;
        }),
        (onAttach) => Effect.sync(() => desktopDetaches.off("attach", onAttach)),
      ),
    ),
    isAttached: (key) => Effect.sync(() => desktopRenders(key.tabId)),
    isShown: (key) => shownDesktopTabs.has(key.tabId),
    isRecording: () => false,
    awaitShown: (key, timeout) =>
      shownDesktopTabs.has(key.tabId)
        ? Effect.succeed(true)
        : Effect.callback<boolean>((resume) => {
            const onShown = (tabId: string) => {
              if (tabId === key.tabId) resume(Effect.succeed(true));
            };
            desktopDetaches.on("shown", onShown);
            return Effect.sync(() => desktopDetaches.off("shown", onShown));
          }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed(false) })),
    loadFailure: () => undefined,
    approveLogin: () => Effect.succeed(false),
    loginFilled: () => Effect.void,
    endpoint: (key) =>
      Effect.acquireRelease(Effect.succeed(`ws://desktop/${key.tabId}`), () =>
        Effect.sync(() => {
          releasedDesktopTabs.push(key.tabId);
          desktopDetaches.emit("release", key.tabId);
          desktopReleased.resolve();
        }),
      ),
    pointer: () => Effect.void,
    viewerSize: () => Effect.void,
    turn: () => Effect.void,
  }),
  PreviewAgentActivity.layer,
  fakeContextsLayer,
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-server-browser-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layer = ServerBrowser.layer.pipe(Layer.provideMerge(dependencies));
const ready = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const broker = yield* Broker.PreviewAutomationBroker;
  yield* Effect.yieldNow;
  const opened = yield* broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "open",
    input: { reuseExistingTab: false, show: false },
  });
  const tabId = PreviewTabId.make(opened.tabId!);
  return { browser, broker, tabId };
});
const viewerInput = (tabId: string, canOperate: boolean) => ({
  threadId: scope.thread.threadId,
  tabId,
  canOperate,
  maxWidth: 1280,
  maxHeight: 800,
  quality: 70,
});
/** Fills a viewer's output with frames; resolves once every one of them is acknowledged. */
const stallViewer = (viewer: ServerBrowser.ServerBrowserViewer) => {
  const output = viewer.output as unknown as Queue.Queue<ServerBrowser.ServerBrowserViewerOutput>;
  const acked = Promise.withResolvers<void>();
  let unacked = 0;
  const ack = Effect.sync(() => {
    if (--unacked === 0) acked.resolve();
  });
  while (Queue.offerUnsafe(output, { _tag: "frame", data: Buffer.alloc(0), ack })) unacked++;
  return Effect.promise(() => acked.promise);
};
const viewportSizes = (items: ReadonlyArray<ServerBrowser.ServerBrowserViewerOutput>) =>
  items.flatMap((item) => (item._tag === "viewport" ? [`${item.width}x${item.height}`] : []));
const openDesktopViewer = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const manager = yield* Manager.PreviewManager;
  desktopRendersNext = true;
  const { tabId } = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
  const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
  const context = desktopConnections[0]!.context;
  const cdp = context.sessions[0]!;
  const resize = (width: number, height: number) => {
    Object.assign(context.cssViewport, { width, height });
    return Effect.promise(() => cdp.emitAsync("Page.frameResized"));
  };
  return { tabId, viewer, context, cdp, resize };
});

beforeEach(() => {
  contexts.length = 0;
  encoderPageOverride = undefined;
  realContextOverride = undefined;
  contextRequests.length = 0;
  heldStill = null;
  contextFailure = null;
  pageSetupFailure = null;
  initialNavigation = null;
  pageCopy = "";
  keyCopy = "";
  desktopTabs.clear();
  shownDesktopTabs.clear();
  desktopRendersNext = false;
  desktopPageUrl = "about:blank";
  realContext = null;
  desktopSizeAnswer = null;
  desktopDetachReady = Promise.withResolvers<void>();
  desktopReleased = Promise.withResolvers<void>();
  releasedDesktopTabs.length = 0;
  desktopConnections.length = 0;
});

it.effect("preview_open reports its navigation timeout instead of the request budget", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      initialNavigation = async () => {
        throw Object.assign(new Error("page.goto: Timeout 15000ms exceeded."), {
          name: "TimeoutError",
        });
      };

      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: {
            url: "http://localhost:1337/",
            reuseExistingTab: false,
            show: false,
          },
        })
        .pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "PreviewAutomationTimeoutError",
        timeoutMs: 15_000,
      });
      expect(error.message).toBe("Preview automation open timed out after 15000ms.");
      // The failed open returned no tabId, so its tab must not linger and block later opens.
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
      expect(contexts[1]!.page.close).toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("navigate returns the committed page while its load event is still pending", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      page.title.mockResolvedValue("Heavy page");
      const heavy = "http://localhost:5173/heavy";
      const timedOut = (method: string, timeout: number | undefined) =>
        Object.assign(new Error(`${method}: Timeout ${timeout}ms exceeded.`), {
          name: "TimeoutError",
        });
      // The document commits and parses, but a stalled subresource holds back `load`.
      page.goto.mockImplementation(async (next, options) => {
        page.commit(next);
        page.emit("request", {
          url: () => next,
          isNavigationRequest: () => true,
          frame: () => page,
        });
        if (options?.waitUntil === "load") throw timedOut("page.goto", options.timeout);
      });
      page.waitForLoadState.mockImplementation(async (state, options) => {
        if (state === undefined || state === "load") {
          throw timedOut("page.waitForLoadState", options?.timeout);
        }
      });

      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "navigate",
        input: { url: heavy, timeoutMs: 4_000 },
      });

      expect(status).toMatchObject({ url: heavy, title: "Heavy page", loading: true });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { name: "an agent navigate", message: null },
  { name: "a viewer Reload", message: { type: "reload" } },
])("$name stops a page script that never yields before it navigates", ({ message }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const viewer = message ? yield* browser.attachViewer(viewerInput(tabId, true)) : null;
      if (viewer) yield* viewer.input({ type: "takeControl" });
      const { page, sessions } = contexts[0]!;
      // As in Chrome: the hung renderer answers nothing, and a terminate reaches it only while
      // no navigation is pending.
      let stopped = false;
      const probed = Promise.withResolvers<void>();
      const navigatedAfterStop: Array<boolean> = [];
      for (const cdp of sessions) {
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation((method, input) => {
          if (
            method === "Runtime.evaluate" &&
            (input as { expression: string }).expression === "0"
          ) {
            probed.resolve();
            return new Promise(() => {});
          }
          if (method === "Runtime.terminateExecution") stopped = true;
          if (method === "Page.reload") navigatedAfterStop.push(stopped);
          return send(method, input);
        });
      }
      const goto = page.goto.getMockImplementation()!;
      page.goto.mockImplementation(async (next, options) => {
        navigatedAfterStop.push(stopped);
        return goto(next, options);
      });
      for (const method of ["goBack", "goForward", "reload"] as const) {
        page[method].mockImplementation(async () => {
          navigatedAfterStop.push(stopped);
        });
      }

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const result = yield* (
        viewer
          ? viewer.input(message)
          : broker.invoke<PreviewAutomationStatus>({
              scope,
              tabId,
              operation: "navigate",
              input: { url: "http://localhost:5173/next", timeoutMs: 5_000 },
            })
      ).pipe(Effect.forkScoped);
      const probing = yield* Effect.raceFirst(
        Effect.promise(() => probed.promise).pipe(Effect.as(true)),
        Fiber.await(result).pipe(Effect.as(false)),
      );
      if (probing) yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1_000));
      yield* Fiber.join(result);

      expect(navigatedAfterStop).toEqual([true]);
    }),
  ).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers())), Effect.provide(layer)),
);

it.effect("navigate fails when the page never commits within its timeout", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      contexts[0]!.page.goto.mockImplementation(async () => {
        throw Object.assign(new Error("page.goto: Timeout 4000ms exceeded."), {
          name: "TimeoutError",
        });
      });

      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "http://10.255.255.1/", timeoutMs: 4_000 },
        })
        .pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "PreviewAutomationTimeoutError", timeoutMs: 4_000 });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab the desktop does not draw is marked headless, so the desktop streams it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      desktopRendersNext = true;
      const desktopTab = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      const headlessOf = (id: string | null) =>
        sessions.find((session) => session.tabId === id)?.headless;

      expect(headlessOf(tabId)).toBe(true);
      expect(headlessOf(desktopTab.tabId)).toBeUndefined();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "a tab the connected desktop never attaches warns that it lacks the desktop profile",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        desktopRendersNext = true;
        const desktopTab = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false },
        });
        const headlessTab = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });

        expect(headlessTab.profileWarning).toContain("no T3 Code window");
        expect(desktopTab.profileWarning).toBeUndefined();

        const events = yield* (yield* Manager.PreviewManager).subscribeEvents;
        contexts[0]!.page.emit("popup", makeContext().page);
        let event = yield* PubSub.take(events);
        while (event.type !== "opened") event = yield* PubSub.take(events);
        const popup = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId: event.snapshot.tabId,
          operation: "status",
          input: {},
        });
        expect(popup.profileWarning).toContain("no T3 Code window");
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a server started without the desktop browser channel marks its tabs headless", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });

      expect(sessions.find((session) => session.tabId === tabId)?.headless).toBe(true);
      expect(status.profileWarning).toBeUndefined();
    }),
  ).pipe(
    // A WSL-only desktop starts its backend without the browser fds.
    Effect.provide(
      ServerBrowser.layer.pipe(
        Layer.provide(DesktopChannel.layer),
        Layer.provideMerge(dependencies),
      ),
    ),
  ),
);

it.effect("viewer navigate Stop settles", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const started = Promise.withResolvers<void>();
      const committed = Promise.withResolvers<void>();
      const page = contexts[0]!.page;
      page.goto.mockImplementationOnce(() => {
        started.resolve();
        return committed.promise;
      });
      const navigation = yield* viewer
        .input({ type: "navigate", url: "http://10.255.255.1/" })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => started.promise);
      const cdp = contexts[0]!.sessions.at(-1)!;
      const send = cdp.send.getMockImplementation()!;
      const request = {
        url: () => "https://example.com/pending",
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        failure: () => ({ errorText: "net::ERR_ABORTED" }),
      };
      const typed = Promise.withResolvers<void>();
      let cancelled = false;
      cdp.send.mockImplementation(async (operation, input) => {
        if (operation === "Input.insertText") typed.resolve();
        if (operation === "Page.stopLoading") {
          cancelled = true;
          committed.reject(new Error("net::ERR_ABORTED"));
          page.emit("requestfailed", request);
        }
        return send(operation, input);
      });
      const correction = yield* Effect.gen(function* () {
        yield* viewer.input({ type: "navigate", url: "http://localhost:5173/fixed" });
        yield* viewer.input({ type: "text", text: "hello" });
      }).pipe(Effect.forkScoped);
      yield* Effect.addFinalizer(() => Effect.sync(() => committed.resolve()));
      // The text reaches the page while the first navigation is still uncommitted.
      yield* Effect.promise(() => typed.promise);
      expect(page.goto).toHaveBeenLastCalledWith(
        "http://localhost:5173/fixed",
        expect.objectContaining({ waitUntil: "commit" }),
      );
      expect(contexts[0]!.sessions.at(-1)!.send).toHaveBeenCalledWith("Input.insertText", {
        text: "hello",
      });
      page.emit("request", request);
      let loadingEvent = yield* PubSub.take(events);
      while (
        loadingEvent.type !== "navigated" ||
        loadingEvent.snapshot.navStatus._tag !== "Loading"
      ) {
        loadingEvent = yield* PubSub.take(events);
      }
      const reader = yield* browser.attachViewer(viewerInput(tabId, false));
      yield* reader.input({ type: "stopLoading" });
      expect(cancelled).toBe(false);
      yield* viewer.input({ type: "stopLoading" });
      expect(cancelled).toBe(true);
      using timeout = vi.spyOn(globalThis, "setTimeout");
      expect(timeout).not.toHaveBeenCalledWith(expect.any(Function), 5_000);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.loading).toBe(false);
      let settled = yield* PubSub.take(events);
      while (settled.type !== "navigated" || settled.snapshot.navStatus._tag !== "Success") {
        settled = yield* PubSub.take(events);
      }
      expect(settled.snapshot.navStatus.url).toBe("http://localhost:5173/fixed");
      expect(page.goto).toHaveBeenCalledTimes(2);
      yield* viewer.input({ type: "releaseControl" });
      yield* Fiber.join(navigation);
      yield* Fiber.join(correction);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("viewer Back does not return to the tab's initial about:blank", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const { page, sessions } = contexts[0]!;
      let firstEntryUrl = "about:blank";
      for (const cdp of sessions) {
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (method, input) =>
          method === "Page.getNavigationHistory"
            ? {
                currentIndex: 1,
                entries: [{ url: firstEntryUrl }, { url: "http://localhost:5173/" }],
              }
            : send(method, input),
        );
      }

      yield* viewer.input({ type: "history", delta: -1 });
      expect(page.goBack).not.toHaveBeenCalled();

      firstEntryUrl = "http://localhost:5173/start";
      yield* viewer.input({ type: "history", delta: -1 });
      expect(page.goBack).toHaveBeenCalledOnce();
      yield* viewer.input({ type: "releaseControl" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("saves a large recording as a binary download and removes its staged file", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const fs = yield* FileSystem.FileSystem;
      const bytes = 8 * 1024 * 1024;
      const payload = Buffer.alloc(bytes, 0x5a);
      let stagedPath: string | undefined;
      const download = Promise.withResolvers<{ saveAs: (path: string) => Promise<void> }>();
      const sandbox = NodeVM.createContext({
        __t3Recorder: {
          frame: async () => true,
          stop: async () => ({ mimeType: "video/webm", count: 1, bytes }),
          chunk: async () => {
            throw new Error("Large recording used Base64 export");
          },
          download: () =>
            download.resolve({
              saveAs: async (path) => {
                stagedPath = path;
                await NodeFSP.writeFile(path, payload);
              },
            }),
        },
      });
      encoderPageOverride = {
        ...makeContext().page,
        evaluate: async (script: string | ((arg: unknown) => unknown), arg?: unknown) =>
          typeof script === "function"
            ? NodeVM.runInContext(`(${script.toString()})`, sandbox)(arg)
            : undefined,
        waitForEvent: () => download.promise,
      } as unknown as Page;

      yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
      const artifact = yield* broker.invoke<{ path: string; sizeBytes: number }>({
        scope,
        tabId,
        operation: "recordingStop",
        input: {},
      });
      expect(artifact.sizeBytes).toBe(bytes);
      expect(Buffer.from(yield* fs.readFile(artifact.path)).equals(payload)).toBe(true);
      expect(stagedPath).toBeDefined();
      expect(yield* fs.exists(stagedPath!)).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("saves the last page state when stopping a recording", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const fs = yield* FileSystem.FileSystem;
      yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });

      const cdp = contexts[0]!.sessions[0]!;
      const send = cdp.send.getMockImplementation()!;
      cdp.send.mockImplementation((method, input) => {
        if (method !== "Page.captureScreenshot") return send(method, input);
        return Promise.resolve({ data: Buffer.from("final frame").toString("base64") });
      });
      const artifact = yield* broker.invoke<{ path: string }>({
        scope,
        tabId,
        operation: "recordingStop",
        input: {},
      });
      expect(yield* fs.readFileString(artifact.path)).toBe("final frame");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("enforces provider ownership and explicit targets when a session has multiple tabs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const foreign = yield* broker
        .invoke<void>({
          scope: asSession("agent-b"),
          tabId,
          operation: "navigate",
          input: { url: "http://localhost:5173/foreign" },
        })
        .pipe(Effect.flip);
      expect(foreign).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "agentMismatch",
      });
      expect(contexts[0]!.page.goto).not.toHaveBeenCalledWith(
        "http://localhost:5173/foreign",
        expect.anything(),
      );
      yield* broker.invoke<PreviewAutomationSnapshot>({
        scope: asSession("agent-b"),
        tabId,
        operation: "snapshot",
        input: {},
      });
      const foreignEvaluate = yield* broker
        .invoke<void>({
          scope: asSession("agent-b"),
          tabId,
          operation: "evaluate",
          input: { expression: "read()" },
        })
        .pipe(Effect.flip);
      expect(foreignEvaluate).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "agentMismatch",
      });
      yield* broker.invoke({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const ambiguous = yield* broker
        .invoke<void>({ scope, operation: "evaluate", input: { expression: "ambiguous()" } })
        .pipe(Effect.flip);
      expect(ambiguous).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "tabRequired",
      });
      const ambiguousStop = yield* broker
        .invoke<void>({ scope, operation: "recordingStop", input: {} })
        .pipe(Effect.flip);
      expect(ambiguousStop).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "tabRequired",
      });
      const explicitStop = yield* broker
        .invoke<void>({ scope, tabId, operation: "recordingStop", input: {} })
        .pipe(Effect.flip);
      expect(explicitStop).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        cause: { _tag: "PreviewAutomationRecordingNotActiveError" },
      });
      const result = yield* broker.invoke({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "owned()" },
      });
      expect(result).toBe("evaluated");
      expect(contexts).toHaveLength(2);

      const manager = yield* Manager.PreviewManager;
      const unclaimed = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
      });
      const closeUnclaimed = yield* broker
        .invoke<void>({
          scope,
          tabId: PreviewTabId.make(unclaimed.tabId),
          operation: "close",
          input: {},
        })
        .pipe(Effect.flip);
      expect(closeUnclaimed).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "unclaimedTab",
      });
      expect(closeUnclaimed.message).toBe(
        "This tab has no agent owner. Ask the user to close it in the browser panel.",
      );
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toContainEqual(
        expect.objectContaining({ tabId: unclaimed.tabId }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("drops duplicate screencast frames while still acking Chromium", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
      const session = contexts[0]!.sessions.at(-1)!;
      yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      yield* Queue.clear(viewer.output);
      session.send.mockClear();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

      const frameA = Buffer.from("frame-A").toString("base64");
      const frameB = Buffer.from("frame-B").toString("base64");
      session.emit("Page.screencastFrame", { data: frameA, sessionId: 1, metadata: {} });
      session.emit("Page.screencastFrame", { data: frameA, sessionId: 2, metadata: {} });
      session.emit("Page.screencastFrame", { data: frameB, sessionId: 3, metadata: {} });

      const delivered = (yield* Queue.takeAll(viewer.output)).filter(
        (item) => item._tag === "frame",
      );
      expect(delivered.map((item) => item.data.toString())).toEqual(["frame-A", "frame-B"]);
      for (const item of delivered) yield* Effect.forkScoped(item.ack);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(100));
      const ackedIds = session.send.mock.calls
        .filter(([method]) => method === "Page.screencastFrameAck")
        .map(([, payload]) => (payload as { sessionId: number }).sessionId);
      expect(ackedIds.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("sends a settle still when a duplicate frame overlaps an in-flight frame", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
      const session = contexts[0]!.sessions.at(-1)!;
      yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      yield* Queue.clear(viewer.output);
      session.send.mockClear();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

      // Frame 1 stays unacked, so Chromium may drop the changed frame after the duplicate.
      const green = Buffer.from("green").toString("base64");
      session.emit("Page.screencastFrame", { data: green, sessionId: 1, metadata: {} });
      session.emit("Page.screencastFrame", { data: green, sessionId: 2, metadata: {} });
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));

      expect(session.send.mock.calls.some(([method]) => method === "Page.captureScreenshot")).toBe(
        true,
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("refuses a press aimed at a picture of another page size until a new one arrives", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      const session = contexts[0]!.sessions.at(-1)!;
      yield* viewer.input({ type: "takeControl" });
      const receiveFrame = Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
        Effect.map((frame) => Option.getOrThrow(frame).onReceived?.()),
      );
      const resize = (width: number, height: number) =>
        viewer.input({ type: "viewport", setting: { _tag: "freeform", width, height } });
      const mouse = (action: "down" | "up" | "move") =>
        viewer.input({ type: "mouse", action, button: "left", x: 5, y: 5, buttons: 1 });
      const sentMouse = () =>
        session.send.mock.calls.flatMap(([method, input]) =>
          method === "Input.dispatchMouseEvent" ? [(input as { type: string }).type] : [],
        );
      yield* receiveFrame;
      yield* resize(768, 1024);
      session.emit("Page.screencastFrame", {
        data: makeJpeg(512, 683),
        sessionId: 1,
        metadata: { deviceWidth: 768, deviceHeight: 1024 },
      });
      yield* receiveFrame;
      yield* mouse("down");
      expect(sentMouse()).toEqual(["mousePressed"]);

      // The same shape, and Chromium draws nothing: only the refused press asks for a picture.
      yield* resize(540, 720);
      yield* mouse("up");
      yield* mouse("down");
      yield* mouse("move");
      yield* mouse("up");
      expect(sentMouse()).toEqual(["mousePressed", "mouseReleased", "mouseMoved"]);

      yield* receiveFrame;
      yield* mouse("down");
      expect(sentMouse().at(-1)).toBe("mousePressed");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("caps oversized viewer stills to the viewer's negotiated bounds without clip scale", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const oversized = makeJpeg(2560, 1600);
      const shrunk = makeJpeg(1280, 800);
      const context = contexts[0]!;
      const originalNewCdp = context.newCDPSession.bind(context);
      let viewerCdp: ReturnType<typeof makeSession> | undefined;
      context.newCDPSession = async (target) => {
        const cdp = await originalNewCdp(target);
        viewerCdp = cdp;
        const baseSend = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (method, input) => {
          if (
            method === "Page.captureScreenshot" &&
            (input as { format?: string })?.format === "jpeg"
          ) {
            return { data: oversized };
          }
          if (method === "Runtime.callFunctionOn") {
            return { result: { value: shrunk } };
          }
          return baseSend(method, input);
        });
        return cdp;
      };

      const viewer = yield* browser.attachViewer({
        ...viewerInput(tabId, false),
        maxWidth: 1280,
        maxHeight: 800,
        quality: 70,
      });
      const frame = yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      expect(Option.isSome(frame)).toBe(true);
      if (Option.isSome(frame)) {
        expect(Buffer.from(frame.value.data).equals(Buffer.from(shrunk, "base64"))).toBe(true);
      }
      expect(viewerCdp).toBeDefined();
      const captureCall = viewerCdp!.send.mock.calls.find(
        ([method]) => method === "Page.captureScreenshot",
      );
      expect(captureCall?.[1]).not.toHaveProperty("clip");
      expect(viewerCdp!.send).toHaveBeenCalledWith(
        "Runtime.callFunctionOn",
        expect.objectContaining({
          arguments: [
            { value: oversized },
            { value: "image/jpeg" },
            { value: 1280 },
            { value: 800 },
            { value: 0.7 },
          ],
        }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "downscales sustained non-scroll high-FPS motion and restores crisp quality on settle",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
        const session = contexts[0]!.sessions.at(-1)!;
        yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
        );
        session.send.mockClear();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

        for (const sessionId of [1, 2, 3, 4]) {
          session.emit("Page.screencastFrame", {
            data: Buffer.from(`anim-${sessionId}`).toString("base64"),
            sessionId,
            metadata: {},
          });
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(33));
        }

        const screencastCalls = () =>
          session.send.mock.calls
            .filter(([method]) => method === "Page.startScreencast")
            .map(([, params]) => params);
        expect(screencastCalls()).toContainEqual({
          format: "jpeg",
          quality: 50,
          maxWidth: 640,
          maxHeight: 400,
        });

        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1));
        expect(screencastCalls().at(-1)).toEqual({
          format: "jpeg",
          quality: 70,
          maxWidth: 1280,
          maxHeight: 800,
        });
        expect(
          session.send.mock.calls.some(([method]) => method === "Page.captureScreenshot"),
        ).toBe(true);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("pushes a crisp still when motion exits on slowdown and the page goes idle", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
      const session = contexts[0]!.sessions.at(-1)!;
      yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      yield* Queue.clear(viewer.output);
      session.send.mockClear();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

      const emitAndAck = Effect.fnUntraced(function* (sessionId: number, advanceMs: number) {
        session.emit("Page.screencastFrame", {
          data: Buffer.from(`slowdown-${sessionId}`).toString("base64"),
          sessionId,
          metadata: {},
        });
        const item = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((entry) => entry._tag === "frame"),
          Stream.runHead,
        );
        if (Option.isSome(item)) yield* Effect.forkScoped(item.value.ack);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(advanceMs));
      });

      // Enter downscaled motion with zero frames in flight so mayHaveDropped stays false.
      yield* emitAndAck(1, 35);
      yield* emitAndAck(2, 35);
      yield* emitAndAck(3, 190);
      yield* emitAndAck(4, 190);
      const screencastCalls = () =>
        session.send.mock.calls
          .filter(([method]) => method === "Page.startScreencast")
          .map(([, params]) => params);
      expect(screencastCalls()).toContainEqual({
        format: "jpeg",
        quality: 50,
        maxWidth: 640,
        maxHeight: 400,
      });

      // Frame 5 arrives as motion slows (<= 2 frames in window), restoring scale=1 while still delivering a 0.5x frame.
      yield* emitAndAck(5, 1);
      expect(screencastCalls().at(-1)).toEqual({
        format: "jpeg",
        quality: 70,
        maxWidth: 1280,
        maxHeight: 800,
      });
      expect(session.send.mock.calls.some(([method]) => method === "Page.captureScreenshot")).toBe(
        false,
      );

      // Page goes idle after frame 5: settle must still capture a crisp still.
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
      expect(session.send.mock.calls.some(([method]) => method === "Page.captureScreenshot")).toBe(
        true,
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("falls back to the unshrunk still when isolated-world shrinking stalls", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const oversized = makeJpeg(2560, 1600);
      const context = contexts[0]!;
      const originalNewCdp = context.newCDPSession.bind(context);
      context.newCDPSession = async (target) => {
        const cdp = await originalNewCdp(target);
        const baseSend = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (method, input) => {
          if (
            method === "Page.captureScreenshot" &&
            (input as { format?: string })?.format === "jpeg"
          ) {
            return { data: oversized };
          }
          if (method === "Runtime.callFunctionOn") {
            return await new Promise<never>(() => {});
          }
          return baseSend(method, input);
        });
        return cdp;
      };

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

      const viewer = yield* browser.attachViewer({
        ...viewerInput(tabId, false),
        maxWidth: 1280,
        maxHeight: 800,
        quality: 70,
      });
      const frameFiber = yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
        Effect.forkScoped,
      );
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1));
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(505));
      const frame = yield* Fiber.join(frameFiber);
      expect(Option.isSome(frame)).toBe(true);
      if (Option.isSome(frame)) {
        expect(Buffer.from(frame.value.data).equals(Buffer.from(oversized, "base64"))).toBe(true);
      }
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("skips isolated-world still shrinking while a JavaScript dialog is open", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const oversized = makeJpeg(2560, 1600);
      const context = contexts[0]!;
      context.page.emit("dialog", {
        type: () => "alert",
        message: () => "blocked",
        defaultValue: () => "",
        accept: vi.fn(async () => {}),
        dismiss: vi.fn(async () => {}),
      });
      const originalNewCdp = context.newCDPSession.bind(context);
      let viewerCdp: ReturnType<typeof makeSession> | undefined;
      context.newCDPSession = async (target) => {
        const cdp = await originalNewCdp(target);
        viewerCdp = cdp;
        const baseSend = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (method, input) => {
          if (
            method === "Page.captureScreenshot" &&
            (input as { format?: string })?.format === "jpeg"
          ) {
            return { data: oversized };
          }
          if (method === "Runtime.callFunctionOn") {
            return await new Promise<never>(() => {});
          }
          return baseSend(method, input);
        });
        return cdp;
      };

      const viewer = yield* browser.attachViewer({
        ...viewerInput(tabId, false),
        maxWidth: 1280,
        maxHeight: 800,
        quality: 70,
      });
      const frame = yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      expect(Option.isSome(frame)).toBe(true);
      if (Option.isSome(frame)) {
        expect(Buffer.from(frame.value.data).equals(Buffer.from(oversized, "base64"))).toBe(true);
      }
      expect(
        viewerCdp?.send.mock.calls.some(([method]) => method === "Runtime.callFunctionOn"),
      ).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);
it.effect(
  "bounds still shrink wait to the remaining viewer deadline so a slow capture is not dropped",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const oversized = makeJpeg(2560, 1600);
        const captureEntered = Promise.withResolvers<void>();
        const finishCapture = Promise.withResolvers<void>();
        yield* Effect.addFinalizer(() => Effect.sync(() => finishCapture.resolve()));
        const context = contexts[0]!;
        const originalNewCdp = context.newCDPSession.bind(context);
        context.newCDPSession = async (target) => {
          const cdp = await originalNewCdp(target);
          const baseSend = cdp.send.getMockImplementation()!;
          cdp.send.mockImplementation(async (method, input) => {
            if (
              method === "Page.captureScreenshot" &&
              (input as { format?: string })?.format === "jpeg"
            ) {
              captureEntered.resolve();
              await finishCapture.promise;
              return { data: oversized };
            }
            if (method === "Runtime.callFunctionOn") {
              return await new Promise<never>(() => {});
            }
            return baseSend(method, input);
          });
          return cdp;
        };

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
        vi.setSystemTime(100_000);
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

        const viewer = yield* browser.attachViewer({
          ...viewerInput(tabId, false),
          maxWidth: 1280,
          maxHeight: 800,
          quality: 70,
        });
        const frameFiber = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* Effect.promise(() => captureEntered.promise);
        // Capture completes at 1700ms; only 300ms remain before the 2000ms viewer deadline.
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1_700));
        // A backward wall-clock step must not inflate the remaining monotonic shrink budget.
        vi.setSystemTime(95_000);
        finishCapture.resolve();
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(299));
        expect(frameFiber.pollUnsafe()).toBeUndefined();
        // At 2000ms the shrink fallback resolves with the original JPEG instead of dropping the frame.
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1));
        const frame = yield* Fiber.join(frameFiber);
        expect(Option.isSome(frame)).toBe(true);
        if (Option.isSome(frame)) {
          expect(Buffer.from(frame.value.data).equals(Buffer.from(oversized, "base64"))).toBe(true);
        }
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("discards a stale initial still that finishes after a newer live screencast frame", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const oversized = makeJpeg(2560, 1600);
      const staleStill = makeJpeg(1280, 800);
      const liveFrame = Buffer.from("newer-live-frame").toString("base64");
      const shrinkEntered = Promise.withResolvers<void>();
      const finishShrink = Promise.withResolvers<{ result: { value: string } }>();
      const stillCaptureCompleted = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => finishShrink.resolve({ result: { value: staleStill } })),
      );
      const originalCaptureViewport = ServerBrowserPage.captureViewport;
      const captureSpy = vi
        .spyOn(ServerBrowserPage, "captureViewport")
        .mockImplementation((...args) => {
          const promise = originalCaptureViewport(...args);
          if (args[1].format === "jpeg") {
            return promise.finally(() => {
              Deferred.doneUnsafe(stillCaptureCompleted, Exit.void);
            });
          }
          return promise;
        });
      yield* Effect.addFinalizer(() => Effect.sync(() => captureSpy.mockRestore()));
      const context = contexts[0]!;
      const originalNewCdp = context.newCDPSession.bind(context);
      let viewerCdp: ReturnType<typeof makeSession> | undefined;
      context.newCDPSession = async (target) => {
        const cdp = await originalNewCdp(target);
        viewerCdp = cdp;
        const baseSend = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (method, input) => {
          if (
            method === "Page.captureScreenshot" &&
            (input as { format?: string })?.format === "jpeg"
          ) {
            return { data: oversized };
          }
          if (method === "Runtime.callFunctionOn") {
            shrinkEntered.resolve();
            return await finishShrink.promise;
          }
          return baseSend(method, input);
        });
        return cdp;
      };

      const viewer = yield* browser.attachViewer({
        ...viewerInput(tabId, false),
        maxWidth: 1280,
        maxHeight: 800,
        quality: 70,
      });
      yield* Effect.promise(() => shrinkEntered.promise);

      viewerCdp!.emit("Page.screencastFrame", { data: liveFrame, sessionId: 1, metadata: {} });
      const firstFrame = yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      expect(Option.isSome(firstFrame)).toBe(true);
      if (Option.isSome(firstFrame)) {
        expect(firstFrame.value.data.toString()).toBe("newer-live-frame");
      }

      // Let the older still finish shrinking, then wait for its capture path and the tab capture
      // lock to drain before inspecting the queue.
      finishShrink.resolve({ result: { value: staleStill } });
      yield* Deferred.await(stillCaptureCompleted);
      yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
      const extraFrames = (yield* Queue.clear(viewer.output)).filter(
        (item) => item._tag === "frame",
      );
      expect(extraFrames).toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each(["offer-failure", "compaction"] as const)(
  "recovers with a current still when the first live frame is dropped during initial still capture (%s)",
  (dropMode) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const oversized = makeJpeg(2560, 1600);
        const staleStill = makeJpeg(1280, 800);
        const recoveredStill = makeJpeg(1278, 800);
        const liveFrame = Buffer.from("dropped-first-live-frame").toString("base64");
        const shrinkEntered = Promise.withResolvers<void>();
        const finishShrink = Promise.withResolvers<{ result: { value: string } }>();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => finishShrink.resolve({ result: { value: staleStill } })),
        );
        let captures = 0;
        const context = contexts[0]!;
        const originalNewCdp = context.newCDPSession.bind(context);
        let viewerCdp: ReturnType<typeof makeSession> | undefined;
        context.newCDPSession = async (target) => {
          const cdp = await originalNewCdp(target);
          viewerCdp = cdp;
          const baseSend = cdp.send.getMockImplementation()!;
          cdp.send.mockImplementation(async (method, input) => {
            if (
              method === "Page.captureScreenshot" &&
              (input as { format?: string })?.format === "jpeg"
            ) {
              captures += 1;
              return { data: captures === 1 ? oversized : recoveredStill };
            }
            if (method === "Runtime.callFunctionOn") {
              shrinkEntered.resolve();
              return await finishShrink.promise;
            }
            return baseSend(method, input);
          });
          return cdp;
        };

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

        const viewer = yield* browser.attachViewer({
          ...viewerInput(tabId, true),
          maxWidth: 1280,
          maxHeight: 800,
          quality: 70,
        });
        yield* Effect.promise(() => shrinkEntered.promise);
        yield* Queue.clear(viewer.output);
        const output = viewer.output as Queue.Queue<ServerBrowser.ServerBrowserViewerOutput>;

        if (dropMode === "offer-failure") {
          let idx = 0;
          while (Queue.offerUnsafe(output, { _tag: "clipboard", text: `fill-${idx}` })) idx += 1;
          viewerCdp!.emit("Page.screencastFrame", { data: liveFrame, sessionId: 1, metadata: {} });
          const drained = (yield* Queue.clear(viewer.output)).filter(
            (item) => item._tag === "frame",
          );
          expect(drained).toEqual([]);
        } else {
          viewerCdp!.emit("Page.screencastFrame", { data: liveFrame, sessionId: 1, metadata: {} });
          let idx = 0;
          while (Queue.offerUnsafe(output, { _tag: "clipboard", text: `fill-${idx}` })) idx += 1;
          // Trigger synchronous queue compaction on the full backlog, dropping the queued live frame.
          yield* viewer.input({ type: "takeControl" });
          const drained = (yield* Queue.clear(viewer.output)).filter(
            (item) => item._tag === "frame",
          );
          expect(drained).toEqual([]);
        }

        // The stale initial still finishes and is discarded; settle must deliver a recovery still.
        finishShrink.resolve({ result: { value: staleStill } });
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
        const recovered = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
        );
        expect(captures).toBe(2);
        expect(Option.isSome(recovered)).toBe(true);
        if (Option.isSome(recovered)) {
          expect(
            Buffer.from(recovered.value.data).equals(Buffer.from(recoveredStill, "base64")),
          ).toBe(true);
        }
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect(
  "pauses screencast frames while keeping an idle headless agent tab protected from idle sweep",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
        yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
        const { browser, broker, tabId } = yield* ready;
        const viewerScope = yield* Scope.fork(yield* Effect.scope);
        const viewer = yield* browser
          .attachViewer({ ...viewerInput(tabId, false), paused: true })
          .pipe(Scope.provide(viewerScope));
        const viewerCdp = contexts[0]!.sessions.at(-1)!;
        expect(viewerCdp.send).not.toHaveBeenCalledWith("Page.startScreencast", expect.anything());
        expect((yield* Queue.clear(viewer.output)).filter((item) => item._tag === "frame")).toEqual(
          [],
        );

        // Late CDP screencast frames while paused are acked without queueing frames to the viewer.
        viewerCdp.emit("Page.screencastFrame", {
          data: Buffer.from("paused-frame").toString("base64"),
          sessionId: 1,
          metadata: {},
        });
        expect(viewerCdp.send).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 1 });
        expect((yield* Queue.clear(viewer.output)).filter((item) => item._tag === "frame")).toEqual(
          [],
        );

        // Snapshots must not resume screencast for a paused viewer.
        yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
        expect(viewerCdp.send).not.toHaveBeenCalledWith("Page.startScreencast", expect.anything());

        // Even well past the 30-minute idle cutoff, the paused viewer protects the headless tab.
        now.mockReturnValue(31 * 60 * 1000 + 1_000);
        yield* TestClock.adjust("2 minutes");
        const alive = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(alive.available).toBe(true);
        expect(alive.tabId).toBe(tabId);

        // Resuming restarts screencast and delivers a fresh still frame.
        yield* viewer.setPaused(false);
        expect(viewerCdp.send).toHaveBeenCalledWith("Page.startScreencast", expect.anything());
        const resumedFrame = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
        );
        expect(Option.isSome(resumedFrame)).toBe(true);

        // Pausing again stops screencast and suppresses subsequent frames.
        viewerCdp.send.mockClear();
        yield* viewer.setPaused(true);
        expect(viewerCdp.send).toHaveBeenCalledWith("Page.stopScreencast");
        viewerCdp.emit("Page.screencastFrame", {
          data: Buffer.from("paused-again").toString("base64"),
          sessionId: 2,
          metadata: {},
        });
        expect((yield* Queue.clear(viewer.output)).filter((item) => item._tag === "frame")).toEqual(
          [],
        );

        // Once the viewer actually detaches, the next idle sweep drops the idle headless tab.
        yield* Scope.close(viewerScope, Exit.void);
        now.mockReturnValue(62 * 60 * 1000 + 1_000);
        yield* TestClock.adjust("2 minutes");
        expect(
          yield* browser.attachViewer(viewerInput(tabId, false)).pipe(Effect.flip),
        ).toMatchObject({ _tag: "ServerBrowserTabNotFoundError" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a new frame cap restarts the screencast for the same viewer, which keeps control", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const viewerCdp = contexts[0]!.sessions.at(-1)!;
      yield* Queue.clear(viewer.output);
      viewerCdp.send.mockClear();

      yield* viewer.setFrameCap(1920, 1200);
      expect(viewerCdp.send).toHaveBeenCalledWith(
        "Page.startScreencast",
        expect.objectContaining({ maxWidth: 1920, maxHeight: 1200 }),
      );
      expect(
        (yield* Queue.clear(viewer.output)).filter(
          (item) => item._tag === "control" && item.controller !== "you",
        ),
      ).toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "pausing a controlling viewer releases held keys and mouse buttons in order while keeping control",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.input({ type: "resize", width: 1000, height: 700 });
        yield* Queue.clear(viewer.output);

        const session = contexts[0]!.sessions.at(-1)!;
        const send = session.send.getMockImplementation()!;
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        yield* Effect.addFinalizer(() => Effect.sync(() => finish.resolve()));
        session.send.mockClear();
        let holdFirstMove = true;
        session.send.mockImplementation(async (method, input) => {
          if (
            holdFirstMove &&
            method === "Input.dispatchMouseEvent" &&
            (input as { type?: string } | undefined)?.type === "mouseMoved"
          ) {
            holdFirstMove = false;
            started.resolve();
            await finish.promise;
          }
          return send(method, input);
        });

        const running = yield* viewer
          .input({ type: "mouse", action: "move", x: 10, y: 20, button: "none", buttons: 0 })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Effect.promise(() => started.promise);

        const mouseDown = yield* viewer
          .input({ type: "mouse", action: "down", x: 40, y: 50, button: "left", buttons: 1 })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        const keyDown = yield* viewer
          .input({ type: "key", action: "down", key: "Shift", code: "ShiftLeft" })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        const pausing = yield* viewer
          .setPaused(true)
          .pipe(Effect.forkScoped({ startImmediately: true }));

        finish.resolve();
        yield* Effect.forEach([running, mouseDown, keyDown, pausing], Fiber.join);

        const dispatched = session.send.mock.calls.flatMap(([method, input]) =>
          method.startsWith("Input.") ? [input] : [],
        );
        expect(dispatched).toEqual([
          expect.objectContaining({ type: "mouseMoved", x: 10, y: 20 }),
          expect.objectContaining({
            type: "mousePressed",
            button: "left",
            x: 40,
            y: 50,
            buttons: 1,
          }),
          expect.objectContaining({ type: "rawKeyDown", key: "Shift", code: "ShiftLeft" }),
          { type: "keyUp", key: "Shift", code: "ShiftLeft" },
          {
            type: "mouseReleased",
            button: "left",
            x: 40,
            y: 50,
            buttons: 0,
            clickCount: 1,
          },
        ]);
        expect(session.send).toHaveBeenCalledWith("Page.stopScreencast");

        // Pausing keeps the viewer attached and preserves its control ownership.
        const controlEvents = (yield* Queue.clear(viewer.output)).filter(
          (item) => item._tag === "control",
        );
        expect(controlEvents).toEqual([]);
        const blocked = yield* broker
          .invoke<void>({ scope, tabId, operation: "press", input: { key: "Enter" } })
          .pipe(Effect.flip);
        expect(blocked).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });

        // Resuming keeps control and requested viewport size; pausing after explicit release is idempotent.
        yield* viewer.setPaused(false);
        yield* viewer.input({
          type: "viewport",
          setting: { _tag: "freeform", width: 390, height: 844 },
        });
        yield* viewer.input({ type: "viewport", setting: { _tag: "fill" } });
        expect(contexts[0]!.page.viewportSize()).toEqual({ width: 1000, height: 700 });

        yield* viewer.input({ type: "key", action: "down", key: "Control", code: "ControlLeft" });
        yield* viewer.input({ type: "key", action: "up", key: "Control", code: "ControlLeft" });
        yield* viewer.input({
          type: "mouse",
          action: "down",
          x: 60,
          y: 70,
          button: "right",
          buttons: 2,
        });
        yield* viewer.input({
          type: "mouse",
          action: "up",
          x: 60,
          y: 70,
          button: "right",
          buttons: 0,
        });

        session.send.mockClear();
        yield* viewer.setPaused(true);
        expect(session.send.mock.calls.filter(([method]) => method.startsWith("Input."))).toEqual(
          [],
        );

        // Releasing control later must not re-emit already released keys or buttons.
        yield* viewer.input({ type: "releaseControl" });
        expect(session.send.mock.calls.filter(([method]) => method.startsWith("Input."))).toEqual(
          [],
        );
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each(["before-settle", "after-settle"] as const)(
  "discards a stale settle still after a newer live frame and requests a fresh crisp still (%s)",
  (completionTiming) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const oversized1 = makeJpeg(2560, 1600);
        const oversized2 = makeJpeg(2560, 1602);
        const staleCrisp = makeJpeg(1280, 800);
        const freshCrisp = makeJpeg(1280, 801);
        const firstShrinkEntered = Promise.withResolvers<void>();
        const finishFirstShrink = Promise.withResolvers<{ result: { value: string } }>();
        const firstCaptureCompleted = yield* Deferred.make<void>();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => finishFirstShrink.resolve({ result: { value: staleCrisp } })),
        );
        let settleCaptures = 0;
        let interceptSettle = false;
        const originalCaptureViewport = ServerBrowserPage.captureViewport;
        const captureSpy = vi
          .spyOn(ServerBrowserPage, "captureViewport")
          .mockImplementation((...args) => {
            const promise = originalCaptureViewport(...args);
            if (interceptSettle && settleCaptures === 1) {
              return promise.finally(() => {
                Deferred.doneUnsafe(firstCaptureCompleted, Exit.void);
              });
            }
            return promise;
          });
        yield* Effect.addFinalizer(() => Effect.sync(() => captureSpy.mockRestore()));
        const context = contexts[0]!;
        const originalNewCdp = context.newCDPSession.bind(context);
        let viewerCdp: ReturnType<typeof makeSession> | undefined;
        context.newCDPSession = async (target) => {
          const cdp = await originalNewCdp(target);
          viewerCdp = cdp;
          const baseSend = cdp.send.getMockImplementation()!;
          cdp.send.mockImplementation(async (method, input) => {
            if (
              interceptSettle &&
              method === "Page.captureScreenshot" &&
              (input as { format?: string })?.format === "jpeg"
            ) {
              settleCaptures += 1;
              return { data: settleCaptures === 1 ? oversized1 : oversized2 };
            }
            if (interceptSettle && method === "Runtime.callFunctionOn") {
              if (settleCaptures === 1) {
                firstShrinkEntered.resolve();
                return await finishFirstShrink.promise;
              }
              return { result: { value: freshCrisp } };
            }
            return baseSend(method, input);
          });
          return cdp;
        };

        const viewer = yield* browser.attachViewer({
          ...viewerInput(tabId, false),
          maxWidth: 1280,
          maxHeight: 800,
          quality: 70,
        });
        yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
        );
        yield* Queue.clear(viewer.output);
        interceptSettle = true;

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

        const emitAndAck = Effect.fnUntraced(function* (id: number, label: string) {
          viewerCdp!.emit("Page.screencastFrame", {
            data: Buffer.from(label).toString("base64"),
            sessionId: id,
            metadata: {},
          });
          const item = yield* Stream.fromQueue(viewer.output).pipe(
            Stream.filter((entry) => entry._tag === "frame"),
            Stream.runHead,
          );
          if (Option.isSome(item)) yield* Effect.forkScoped(item.value.ack);
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(40));
          return item;
        });

        // 4 rapid frames enter motion mode so settle will capture a crisp still.
        for (let id = 1; id <= 4; id += 1) {
          yield* emitAndAck(id, `motion-${id}`);
        }
        // Settle timer fires and begins the first crisp-recovery capture (blocked in shrink).
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
        yield* Effect.promise(() => firstShrinkEntered.promise);
        expect(settleCaptures).toBe(1);

        // A newer live frame arrives while the settle still is still shrinking.
        const newerLive = yield* emitAndAck(5, "newer-live-after-settle");
        expect(Option.isSome(newerLive)).toBe(true);

        if (completionTiming === "after-settle") {
          // Settle timer after newerLive fires early while the stale capture is still running.
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
          expect(settleCaptures).toBe(1);
        }

        // The older settle still completes now and must be discarded (not overwrite newerLive).
        finishFirstShrink.resolve({ result: { value: staleCrisp } });
        yield* Deferred.await(firstCaptureCompleted);

        if (completionTiming === "before-settle") {
          expect(settleCaptures).toBe(1);
          // Once the settle window after newerLive elapses, a fresh crisp still is captured and pushed.
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
        }

        const recovered = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
        );
        expect(settleCaptures).toBe(2);
        expect(Option.isSome(recovered)).toBe(true);
        if (Option.isSome(recovered)) {
          expect(Buffer.from(recovered.value.data).equals(Buffer.from(freshCrisp, "base64"))).toBe(
            true,
          );
        }
      }),
    ).pipe(Effect.provide(layer)),
);
it.effect(
  "discards an in-flight settle still when a duplicate live frame arrives before capture finishes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const firstLive = makeJpeg(1276, 800);
        const queuedLive = makeJpeg(1280, 800);
        const staleStill = makeJpeg(1278, 800);
        const firstCaptureEntered = Promise.withResolvers<void>();
        const finishFirstCapture = Promise.withResolvers<{ data: string }>();
        const firstCaptureCompleted = yield* Deferred.make<void>();
        const secondCaptureCompleted = yield* Deferred.make<void>();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => finishFirstCapture.resolve({ data: staleStill })),
        );
        let settleCaptures = 0;
        let interceptSettle = false;
        let viewerCdp: ReturnType<typeof makeSession> | undefined;
        const originalCaptureViewport = ServerBrowserPage.captureViewport;
        const captureSpy = vi
          .spyOn(ServerBrowserPage, "captureViewport")
          .mockImplementation((...args) => {
            const previousCaptures = settleCaptures;
            const promise = originalCaptureViewport(...args);
            if (interceptSettle && settleCaptures > previousCaptures) {
              const captureNumber = settleCaptures;
              return promise.finally(() => {
                if (captureNumber === 1) {
                  Deferred.doneUnsafe(firstCaptureCompleted, Exit.void);
                } else if (captureNumber === 2) {
                  Deferred.doneUnsafe(secondCaptureCompleted, Exit.void);
                }
              });
            }
            return promise;
          });
        yield* Effect.addFinalizer(() => Effect.sync(() => captureSpy.mockRestore()));
        const context = contexts[0]!;
        const originalNewCdp = context.newCDPSession.bind(context);
        context.newCDPSession = async (target) => {
          const cdp = await originalNewCdp(target);
          viewerCdp = cdp;
          const baseSend = cdp.send.getMockImplementation()!;
          cdp.send.mockImplementation(async (method, input) => {
            if (
              interceptSettle &&
              method === "Page.captureScreenshot" &&
              (input as { format?: string })?.format === "jpeg"
            ) {
              settleCaptures += 1;
              if (settleCaptures === 1) {
                firstCaptureEntered.resolve();
                return await finishFirstCapture.promise;
              }
              return { data: queuedLive };
            }
            return baseSend(method, input);
          });
          return cdp;
        };

        const viewer = yield* browser.attachViewer({
          ...viewerInput(tabId, false),
          maxWidth: 1280,
          maxHeight: 800,
          quality: 70,
        });
        yield* Stream.fromQueue(viewer.output).pipe(
          Stream.filter((item) => item._tag === "frame"),
          Stream.runHead,
        );
        yield* Queue.clear(viewer.output);
        interceptSettle = true;

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

        // Overlapping frames set mayHaveDropped so settle runs a recovery still after queuedLive.
        viewerCdp!.emit("Page.screencastFrame", { data: firstLive, sessionId: 1, metadata: {} });
        viewerCdp!.emit("Page.screencastFrame", { data: queuedLive, sessionId: 2, metadata: {} });
        const delivered = (yield* Queue.takeAll(viewer.output)).filter(
          (item) => item._tag === "frame",
        );
        expect(delivered).toHaveLength(2);
        for (const item of delivered) yield* Effect.forkScoped(item.ack);

        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
        yield* Effect.promise(() => firstCaptureEntered.promise);
        expect(settleCaptures).toBe(1);

        // The page returns to queuedLive while the older settle capture is still in flight.
        viewerCdp!.emit("Page.screencastFrame", { data: queuedLive, sessionId: 3, metadata: {} });
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(40));
        expect(viewerCdp!.send).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 3 });

        finishFirstCapture.resolve({ data: staleStill });
        yield* Deferred.await(firstCaptureCompleted);
        yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
        const framesAfterFirst = (yield* Queue.clear(viewer.output)).filter(
          (item) => item._tag === "frame",
        );
        expect(framesAfterFirst).toEqual([]);
        expect(settleCaptures).toBe(1);

        // Additional duplicate frames stay debounced behind the settle timer instead of spinning capture retries.
        for (let sessionId = 4; sessionId <= 13; sessionId += 1) {
          viewerCdp!.emit("Page.screencastFrame", {
            data: queuedLive,
            sessionId,
            metadata: {},
          });
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(50));
        }
        expect(settleCaptures).toBe(1);

        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
        yield* Deferred.await(secondCaptureCompleted);
        yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
        expect(settleCaptures).toBe(2);
        const framesAfterSecond = (yield* Queue.clear(viewer.output)).filter(
          (item) => item._tag === "frame",
        );
        expect(framesAfterSecond).toEqual([]);
      }),
    ).pipe(Effect.provide(layer)),
);
it.effect(
  "streams to a read-only viewer without allowing takeover, input, or viewport changes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
        const page = contexts[0]!.page;
        page.setViewportSize.mockClear();
        const session = contexts[0]!.sessions.at(-1)!;
        session.send.mockClear();
        for (const message of [
          { type: "takeControl" },
          { type: "key", action: "down", key: "a", text: "a" },
          { type: "resize", width: 390, height: 844 },
          { type: "viewport", setting: { _tag: "freeform", width: 390, height: 844 } },
        ])
          yield* viewer.input(message);
        expect(page.setViewportSize).not.toHaveBeenCalled();
        expect(session.send.mock.calls.some(([method]) => method.startsWith("Input."))).toBe(false);
        const outputs = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.takeUntil((output) => output._tag === "frame"),
          Stream.runCollect,
        );
        expect(outputs).toContainEqual(
          expect.objectContaining({ _tag: "frame", data: Buffer.from("frame") }),
        );
        expect(outputs).toContainEqual(expect.objectContaining({ _tag: "viewport" }));
        expect(outputs).toContainEqual(
          expect.objectContaining({ _tag: "control", canOperate: false, controller: "agent" }),
        );
        const operator = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* operator.input({ type: "takeControl" });
        yield* operator.input({ type: "text", text: "typed" });
        yield* operator.input({ type: "resize", width: 390, height: 844 });
        expect(contexts[0]!.sessions.at(-1)!.send).toHaveBeenCalledWith("Input.insertText", {
          text: "typed",
        });
        expect(page.setViewportSize).toHaveBeenCalledWith({ width: 390, height: 844 });
        yield* operator.input({ type: "releaseControl" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { kind: "viewer", lateAnswer: false },
  { kind: "viewer", lateAnswer: true },
  { kind: "recording", lateAnswer: true },
  { kind: "recording", lateAnswer: false },
] as const)(
  "a $kind does not block snapshots after a stalled stop, with late answer: $lateAnswer",
  ({ kind, lateAnswer }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
        const viewerScope = yield* Scope.fork(yield* Effect.scope);
        const encoder = makeEncoderPage();
        if (kind === "viewer") {
          yield* browser.attachViewer(viewerInput(tabId, false)).pipe(Scope.provide(viewerScope));
        } else {
          encoderPageOverride = encoder as unknown as Page;
          yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
          encoderPageOverride = undefined;
        }
        const session = contexts[0]!.sessions.at(-1)!;
        // Keep the stop unanswered through both handoff deadlines. It either
        // answers while still attached or stays stalled until after detach.
        const stalled = Promise.withResolvers<Record<string, unknown>>();
        yield* Effect.addFinalizer(() => Effect.sync(() => stalled.resolve({})));
        const stops = yield* Queue.unbounded<void>();
        const resumes = yield* Queue.unbounded<void>();
        const send = session.send.getMockImplementation()!;
        let stalling = true;
        let stopPending = false;
        let startsBeforeStop = 0;
        session.send.mockImplementation((method, input) => {
          if (method === "Page.stopScreencast" && stalling) {
            stalling = false;
            stopPending = true;
            Queue.offerUnsafe(stops, undefined);
            return stalled.promise.finally(() => {
              stopPending = false;
            });
          }
          if (method === "Page.startScreencast") {
            if (stopPending) startsBeforeStop++;
            Queue.offerUnsafe(resumes, undefined);
          }
          return send(method, input);
        });
        const captures = () =>
          contexts[0]!.sessions.flatMap((item) =>
            item.send.mock.calls.filter(
              ([method, input]) =>
                method === "Page.captureScreenshot" &&
                (input as { format: string }).format === "png",
            ),
          ).length;
        const snapshot = broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const first = yield* snapshot.pipe(Effect.forkScoped);
        yield* Queue.take(stops);
        expect(captures()).toBe(0);
        // The pause gives up on the stalled session and the snapshot captures without it.
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(2_000));
        expect(captures()).toBe(1);
        // Its resume waits behind the stalled stop and gives up too, releasing the tab.
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(2_000));
        expect((yield* Fiber.join(first)).accessibilityTree).toEqual(expect.any(String));
        expect(startsBeforeStop).toBe(0);
        expect(yield* Queue.size(resumes)).toBe(0);
        if (lateAnswer) {
          stalled.resolve({});
          yield* Queue.take(resumes);
          // Recovery needs no additional clock advance, and the next snapshot
          // leaves the same session streaming again.
          expect((yield* snapshot).accessibilityTree).toEqual(expect.any(String));
          expect(
            session.send.mock.calls
              .filter(
                ([method]) => method === "Page.stopScreencast" || method === "Page.startScreencast",
              )
              .at(-1)?.[0],
          ).toBe("Page.startScreencast");
          expect(startsBeforeStop).toBe(0);
        } else if (kind === "recording") {
          // Even cleanup acknowledgements may stall. Retiring the recording
          // must release the capture lock before any of these promises answer.
          // Let the pre-fix path finish cleanly if a failed assertion releases the stop.
          encoder.evaluate.mockResolvedValue({ mimeType: null, count: 0, bytes: 0 });
          session.detach.mockImplementation(() => stalled.promise.then(() => {}));
          encoder.close.mockImplementation(() => stalled.promise.then(() => {}));
          const started = yield* Queue.unbounded<void>();
          const agent = SessionControl.prototype.agent;
          using _started = vi.spyOn(SessionControl.prototype, "agent").mockImplementation(function <
            A,
          >(this: SessionControl, agentId: string, run: () => Promise<A>, deadlineMs?: number) {
            const invoke = agent.bind(this);
            return invoke(
              agentId,
              () => {
                const result = run();
                Queue.offerUnsafe(started, undefined);
                return result;
              },
              deadlineMs,
            );
          });
          const stopping = yield* broker
            .invoke<void>({
              scope,
              tabId,
              operation: "recordingStop",
              input: {},
            })
            .pipe(Effect.flip, Effect.forkScoped);
          yield* Queue.take(started);
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(2_000));
          expect(session.detach).toHaveBeenCalledTimes(1);
          expect(encoder.close).toHaveBeenCalledTimes(1);
          const queued = yield* snapshot.pipe(Effect.forkScoped);
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(2_000));
          expect(yield* Fiber.join(stopping)).toMatchObject({
            _tag: "PreviewAutomationExecutionError",
            cause: {
              _tag: "PreviewAutomationExecutionError",
              message: "The recording's screencast stop timed out; the recording was discarded.",
            },
          });
          expect((yield* Fiber.join(queued)).accessibilityTree).toEqual(expect.any(String));
          expect(captures()).toBe(2);
          const retry = yield* broker
            .invoke<void>({
              scope,
              tabId,
              operation: "recordingStop",
              input: {},
            })
            .pipe(Effect.flip);
          expect(retry).toMatchObject({
            _tag: "PreviewAutomationExecutionError",
            cause: { _tag: "PreviewAutomationRecordingNotActiveError" },
          });
          stalled.resolve({});
          yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
          // Late answers from the retired recording cannot restart its session.
          expect(yield* Queue.size(resumes)).toBe(0);
          return;
        }
        yield* Scope.close(viewerScope, Exit.void);
        expect((yield* snapshot).accessibilityTree).toEqual(expect.any(String));
        expect(captures()).toBe(lateAnswer ? 3 : 2);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect(
  "takeover waits for the running agent and revokes snapshot refs before returning control",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const snapshot = yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const ref = /\[ref=([^\]]+)\]/.exec(String(snapshot.accessibilityTree))![1]!;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<Record<string, unknown>>();
        const session = contexts[0]!.sessions[0]!;
        session.send.mockImplementationOnce(async () => {
          started.resolve();
          return finish.promise;
        });
        const running = yield* broker
          .invoke({ scope, tabId, operation: "evaluate", input: { expression: "pending()" } })
          .pipe(Effect.forkScoped);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => finish.resolve({ result: { value: "finished" } })),
        );
        yield* Effect.promise(() => started.promise);
        const takeover = yield* viewer.input({ type: "takeControl" }).pipe(Effect.forkScoped);
        let control = yield* Queue.take(viewer.output);
        while (control._tag !== "control" || control.controller !== "you") {
          control = yield* Queue.take(viewer.output);
        }
        const rejected = yield* broker
          .invoke<void>({ scope, tabId, operation: "evaluate", input: { expression: "racing()" } })
          .pipe(Effect.flip);
        expect(rejected).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        finish.resolve({ result: { value: "finished" } });
        expect(yield* Fiber.join(running)).toBe("finished");
        yield* Fiber.join(takeover);
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(status.control).toMatchObject({ owner: "human", ownedByCaller: true });
        const observed = yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const observedRef = /\[ref=([^\]]+)\]/.exec(String(observed.accessibilityTree))![1]!;
        yield* viewer.input({ type: "releaseControl" });
        for (const staleRef of [ref, observedRef]) {
          const stale = yield* broker
            .invoke<void>({
              scope,
              tabId,
              operation: "click",
              input: { locator: `aria-ref=${staleRef}` },
            })
            .pipe(Effect.flip);
          expect(stale._tag).toBe("PreviewAutomationInvalidSelectorError");
        }
        expect(contexts[0]!.page.locator).not.toHaveBeenCalled();
        expect(
          yield* broker.invoke({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "resumed()" },
          }),
        ).toBe("evaluated");
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("reports a pending dialog without evaluating the page and resolves it explicitly", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      yield* broker.invoke({
        scope,
        tabId,
        operation: "navigate",
        input: { url: "http://localhost:5173" },
      });
      const started = Promise.withResolvers<void>();
      const resolvedEvaluation = Promise.withResolvers<Record<string, unknown>>();
      const session = contexts[0]!.sessions[0]!;
      const send = session.send.getMockImplementation()!;
      session.send.mockImplementation(async (method, input) => {
        if (method !== "Runtime.evaluate") return send(method, input);
        started.resolve();
        return resolvedEvaluation.promise;
      });
      const blockedAction = yield* broker
        .invoke<void>({
          scope,
          tabId,
          operation: "evaluate",
          input: { expression: 'confirm("Delete row?")' },
        })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => resolvedEvaluation.resolve({ result: { value: true } })),
      );
      yield* Effect.promise(() => started.promise);
      // The 4,000-character cap falls between the halves of the emoji, and of the flag.
      const message = `Delete row?${" ".repeat(3_988)}😀`;
      const defaultValue = `Delete row?${" ".repeat(3_987)}🇺🇸`;
      const dialog = {
        type: () => "confirm",
        message: () => message,
        defaultValue: () => defaultValue,
        accept: vi.fn(async () => {
          resolvedEvaluation.resolve({ result: { value: true } });
        }),
        dismiss: vi.fn(async () => {}),
      };
      page.emit("dialog", dialog);
      expect(yield* Fiber.join(blockedAction)).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "dialogPending",
      });
      page.title.mockClear();
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.dialog).toMatchObject({
        type: "confirm",
        message: message.slice(0, 3_999),
        defaultValue: defaultValue.slice(0, 3_998),
      });
      expect(page.title).not.toHaveBeenCalled();
      expect(dialog.dismiss).not.toHaveBeenCalled();
      const reuse = yield* broker
        .invoke<void>({
          scope,
          tabId,
          operation: "open",
          input: { url: "http://localhost:5173/other" },
        })
        .pipe(Effect.flip);
      expect(reuse).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "dialogPending",
      });
      expect(page.goto).toHaveBeenCalledTimes(1);
      yield* broker.invoke({ scope, tabId, operation: "dialog", input: { accept: true } });
      expect(dialog.accept).toHaveBeenCalledTimes(1);
      const resolved = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(resolved.dialog).toBeNull();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "assigns a stable dialogId across reconnects for a pending JS prompt and a new dialogId for the next prompt",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const page = contexts[0]!.page;
        const openPrompt = () => ({
          type: () => "prompt",
          message: () => "Enter token",
          defaultValue: () => "initial",
          accept: vi.fn(async () => {}),
          dismiss: vi.fn(async () => {}),
        });
        const firstDialog = openPrompt();
        page.emit("dialog", firstDialog);

        const readControlDialogId = Effect.fnUntraced(function* () {
          const viewerScope = yield* Scope.fork(yield* Effect.scope);
          const viewer = yield* browser
            .attachViewer(viewerInput(tabId, false))
            .pipe(Scope.provide(viewerScope));
          const control = yield* Stream.fromQueue(viewer.output).pipe(
            Stream.filter((item) => item._tag === "control"),
            Stream.runHead,
          );
          yield* Scope.close(viewerScope, Exit.void);
          expect(Option.isSome(control)).toBe(true);
          return Option.isSome(control) ? control.value.dialog?.dialogId : undefined;
        });

        const firstId = yield* readControlDialogId();
        const reconnectedId = yield* readControlDialogId();
        expect(firstId).toBeTypeOf("string");
        expect(reconnectedId).toBe(firstId);

        yield* broker.invoke({ scope, tabId, operation: "dialog", input: { accept: false } });
        page.emit("dialog", openPrompt());

        const secondId = yield* readControlDialogId();
        expect(secondId).toBeTypeOf("string");
        expect(secondId).not.toBe(firstId);
      }),
    ).pipe(Effect.provide(layer)),
);

const basicChallenge = {
  requestId: "auth-1",
  frameId: "main",
  resourceType: "Document",
  request: { url: "http://localhost:18914/", method: "GET", headers: {} },
  authChallenge: {
    source: "Server",
    origin: "http://localhost:18914",
    scheme: "basic",
    realm: "test",
  },
};

it.effect("an HTTP Basic challenge asks for credentials and sends them to Chromium", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, browser, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const session = contexts[0]!.sessions[0]!;
      // Without handleAuthRequests, Chromium renders the 401 body and never asks.
      expect(session.send).toHaveBeenCalledWith(
        "Fetch.enable",
        expect.objectContaining({ handleAuthRequests: true }),
      );
      const signedIn = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => signedIn.resolve()));
      // Chromium holds the navigation until the challenge is answered.
      page.goto.mockImplementationOnce(async () => {
        session.emit("Fetch.authRequired", basicChallenge);
        await signedIn.promise;
      });
      yield* broker.invoke({
        scope,
        tabId,
        operation: "navigate",
        input: { url: "http://localhost:18914/" },
      });
      const pending = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(pending.dialog).toMatchObject({
        type: "auth",
        message: "http://localhost:18914 asks you to sign in. It says: test",
      });
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      expect(pending.dialog?.authChallengeId).toBeTypeOf("string");
      yield* viewer.input({ type: "dialog", accept: false, authChallengeId: "stale" });
      expect(session.send).not.toHaveBeenCalledWith("Fetch.continueWithAuth", expect.anything());
      yield* viewer.input({
        type: "dialog",
        accept: true,
        authChallengeId: pending.dialog?.authChallengeId,
        username: "tester",
        password: "hunter2",
      });
      expect(session.send).toHaveBeenCalledWith("Fetch.continueWithAuth", {
        requestId: "auth-1",
        authChallengeResponse: {
          response: "ProvideCredentials",
          username: "tester",
          password: "hunter2",
        },
      });
      expect(yield* Queue.clear(viewer.output)).toContainEqual(
        expect.objectContaining({ _tag: "control", dialog: null }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("closing a tab with an unsaved-changes guard still closes it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      // A profile context is shared, so closing the tab cannot fall back to closing its context.
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      const page = contexts[0]!.page;
      page.beforeUnload = "guard";
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      // The mock raises the dialog inside `close`, so an unanswered guard leaves the page open here.
      expect(page.beforeUnloadDialog).not.toBeNull();
      expect(page.beforeUnloadDialog!.accept).toHaveBeenCalledTimes(1);
      expect(page.isClosed()).toBe(true);
      expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a request whose frame is not available yet is not a main navigation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const frameless = {
        url: () => "https://example.com/early",
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => {
          throw new Error("Frame for this navigation request is not available");
        },
        failure: () => ({ errorText: "net::ERR_CONNECTION_REFUSED" }),
      };
      expect(() => page.emit("request", frameless)).not.toThrow();
      const statusAfterRequest = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(statusAfterRequest.loading).toBe(false);
      expect(() => page.emit("requestfailed", frameless)).not.toThrow();
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.loading).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  {
    name: "hover burst before a click",
    inputs: [
      ...Array.from({ length: 120 }, (_, x) => ({
        type: "mouse",
        action: "move",
        x,
        buttons: 0,
        button: "none",
      })),
      { type: "mouse", action: "down", x: 119, buttons: 1, button: "left" },
      { type: "mouse", action: "up", x: 119, buttons: 0, button: "left" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseMoved", x: 119 },
      { type: "mousePressed", x: 119 },
      { type: "mouseReleased", x: 119 },
    ],
  },
  {
    name: "wheel burst before a click",
    inputs: [
      ...Array.from({ length: 120 }, () => ({
        type: "wheel",
        x: 100,
        y: 200,
        deltaX: 0,
        deltaY: 12,
      })),
      { type: "mouse", action: "down", x: 100, buttons: 1, button: "left" },
      { type: "mouse", action: "up", x: 100, buttons: 0, button: "left" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseWheel", x: 100, y: 200, deltaX: 0, deltaY: 1440 },
      { type: "mousePressed", x: 100 },
      { type: "mouseReleased", x: 100 },
    ],
  },
  {
    name: "modifier changes and drag points",
    inputs: [
      { type: "mouse", action: "move", x: 1, buttons: 0, button: "none" },
      { type: "mouse", action: "move", x: 2, buttons: 0, button: "none", modifiers: 2 },
      { type: "mouse", action: "move", x: 3, buttons: 0, button: "none", modifiers: 2 },
      { type: "mouse", action: "down", x: 3, buttons: 1, button: "left" },
      { type: "mouse", action: "move", x: 4, buttons: 1, button: "left" },
      { type: "mouse", action: "move", x: 5, buttons: 1, button: "left" },
      { type: "mouse", action: "up", x: 5, buttons: 0, button: "left" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseMoved", x: 1, modifiers: 0 },
      { type: "mouseMoved", x: 3, modifiers: 2 },
      { type: "mousePressed", x: 3 },
      { type: "mouseMoved", x: 4 },
      { type: "mouseMoved", x: 5 },
      { type: "mouseReleased", x: 5 },
    ],
  },
])("orders streamed input correctly for $name", (testCase) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const session = contexts[0]!.sessions.at(-1)!;
      const send = session.send.getMockImplementation()!;
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => finish.resolve()));
      session.send.mockClear();
      session.send.mockImplementationOnce(async (method, input) => {
        started.resolve();
        await finish.promise;
        return send(method, input);
      });
      const running = yield* viewer
        .input({ type: "mouse", action: "move", x: -1, button: "none", buttons: 0 })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Effect.promise(() => started.promise);
      const waiting = yield* Effect.forEach(testCase.inputs, (input) =>
        viewer.input(input).pipe(Effect.forkScoped({ startImmediately: true })),
      );
      finish.resolve();
      yield* Effect.forEach([running, ...waiting], Fiber.join);
      const dispatched = session.send.mock.calls.flatMap(([method, input]) =>
        method.startsWith("Input.") ? [input] : [],
      );
      expect(dispatched).toHaveLength(testCase.expected.length);
      expect(dispatched).toMatchObject(testCase.expected);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("only the controlling viewer's copy and cut keys reach its clipboard", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const watcher = yield* browser.attachViewer(viewerInput(tabId, false));
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const clipboard = (queue: typeof viewer.output) =>
        Queue.clear(queue).pipe(
          Effect.map((items) => items.filter((item) => item._tag === "clipboard")),
        );
      pageCopy = "unprompted";
      yield* viewer.input({ type: "mouse", action: "move", x: 10, y: 10 });
      yield* viewer.input({ type: "wheel", x: 10, y: 10, deltaY: 40 });
      yield* viewer.input({ type: "key", action: "down", key: "v", code: "KeyV", modifiers: 4 });
      yield* viewer.input({ type: "unknown" });
      expect(yield* clipboard(viewer.output)).toEqual([]);
      keyCopy = "copied";
      yield* viewer.input({ type: "key", action: "down", key: "c", code: "KeyC", modifiers: 4 });
      const cdp = contexts[0]!.sessions.at(-1)!;
      expect(cdp.send).toHaveBeenCalledWith(
        "Input.dispatchKeyEvent",
        expect.objectContaining({ key: "c", commands: ["copy"] }),
      );
      expect(yield* clipboard(viewer.output)).toEqual([{ _tag: "clipboard", text: "copied" }]);
      keyCopy = "cut";
      yield* viewer.input({ type: "key", action: "down", key: "x", code: "KeyX", modifiers: 2 });
      expect(yield* clipboard(viewer.output)).toEqual([{ _tag: "clipboard", text: "cut" }]);
      pageCopy = "left over";
      keyCopy = "";
      yield* viewer.input({ type: "key", action: "down", key: "c", code: "KeyC", modifiers: 4 });
      expect(yield* clipboard(viewer.output)).toEqual([]);
      expect(yield* clipboard(watcher.output)).toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a page download is saved, offered to the controller, and listed for the agent", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* Queue.clear(viewer.output);
      const fs = yield* FileSystem.FileSystem;
      const original = `${yield* fs.makeTempDirectoryScoped()}/chromium-download`;
      yield* fs.writeFileString(original, "a,b");
      const released = Promise.withResolvers<void>();
      page.emit("download", {
        failure: async () => null,
        delete: async () => {
          try {
            await NodeFSP.rm(original);
          } finally {
            released.resolve();
          }
        },
        saveAs: (path: string) => NodeFSP.copyFile(original, path),
        suggestedFilename: () => "report.csv",
        url: () => 'data:text/csv;charset="a,b",a b\'c',
      });
      let offered = yield* Queue.take(viewer.output);
      while (offered._tag !== "download") offered = yield* Queue.take(viewer.output);
      expect(offered).toMatchObject({ _tag: "download", fileName: "report.csv", sizeBytes: 3 });
      yield* Effect.promise(() => released.promise);
      expect(yield* fs.exists(original)).toBe(false);
      const file = yield* browser.openDownload({
        threadId: scope.thread.threadId,
        tabId,
        downloadId: offered.id,
      });
      expect(Option.isSome(file) && file.value.fileName).toBe("report.csv");
      expect(yield* fs.readFileString(Option.getOrThrow(file).path)).toBe("a,b");
      if ((yield* HostProcess.Platform) !== "win32") {
        expect((yield* fs.stat(Option.getOrThrow(file).path)).mode & 0o777).toBe(0o600);
      }
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.downloads).toEqual([
        expect.objectContaining({
          fileName: "report.csv",
          sizeBytes: 3,
          url: "data:text/csv,…",
        }),
      ]);
      expect(
        Option.isNone(
          yield* browser.openDownload({
            threadId: scope.thread.threadId,
            tabId,
            downloadId: "guess",
          }),
        ),
      ).toBe(true);
      if ((yield* HostProcess.Platform) !== "win32") {
        const folder = (yield* Path.Path).dirname(Option.getOrThrow(file).path);
        yield* fs.chmod(folder, 0o755);
        page.emit("download", {
          failure: async () => null,
          delete: async () => {},
          saveAs: (path: string) => NodeFSP.writeFile(path, "c"),
          suggestedFilename: () => "again.csv",
          url: () => "https://example.test/again.csv",
        });
        let again = yield* Queue.take(viewer.output);
        while (again._tag !== "download") again = yield* Queue.take(viewer.output);
        expect((yield* fs.stat(folder)).mode & 0o777).toBe(0o700);
      }
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a saved download keeps its file extension so clients can open its path", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* Queue.clear(viewer.output);
      page.emit("download", {
        failure: async () => null,
        delete: async () => {},
        saveAs: (path: string) => NodeFSP.writeFile(path, "%PDF-1.4"),
        suggestedFilename: () => "document.pdf",
        url: () => "https://example.test/document.pdf",
      });
      let offered = yield* Queue.take(viewer.output);
      while (offered._tag !== "download") offered = yield* Queue.take(viewer.output);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      const saved = status.downloads?.find((entry) => entry.fileName === "document.pdf");
      expect(saved?.path).toMatch(/\.pdf$/);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab showing a data: page reports its URL without the content", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const sibling = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      yield* Effect.promise(() => contexts[1]!.page.goto("data:text/html,<p>SIBLING-SECRET</p>"));
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => contexts[0]!.page.goto("data:text/html,<p>SECRET-KEY</p>"));
      let event = yield* PubSub.take(events);
      while (
        event.type !== "navigated" ||
        event.tabId !== tabId ||
        event.snapshot.navStatus._tag !== "Success"
      ) {
        event = yield* PubSub.take(events);
      }
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(event.snapshot.navStatus).toMatchObject({ url: "data:text/html,…" });
      expect(status.url).toBe("data:text/html,…");
      expect(status.tabs?.find((entry) => entry.tabId === tabId)?.url).toBe("data:text/html,…");
      expect(status.tabs?.find((entry) => entry.tabId === sibling.tabId)?.url).toBe(
        "data:text/html,…",
      );
      expect(JSON.stringify([event, status])).not.toContain("SECRET-KEY");
      expect(JSON.stringify([event, status])).not.toContain("SIBLING-SECRET");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a restarted server removes the previous run's downloads and keeps its profiles", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const previousTab = path.join(stateDir, "server-browser", "downloads", "previous-tab");
      const profile = path.join(stateDir, "server-browser", "profiles", "default");
      yield* fs.makeDirectory(previousTab, { recursive: true });
      yield* fs.makeDirectory(profile, { recursive: true });
      yield* fs.writeFileString(path.join(previousTab, "report.csv"), "a,b");
      yield* fs.writeFileString(path.join(profile, "Preferences"), "{}");

      yield* Layer.build(ServerBrowser.layer);

      expect(yield* fs.exists(previousTab)).toBe(false);
      expect(yield* fs.readFileString(path.join(profile, "Preferences"))).toBe("{}");
    }),
  ).pipe(Effect.provide(dependencies)),
);

it.effect("a page's file picker goes to the controller and takes its uploaded files", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const setFiles = vi.fn(async (_files: unknown) => {});
      page.emit("filechooser", {
        isMultiple: () => false,
        element: () => fileChooserElement(".csv"),
        setFiles,
      });
      let offered = yield* Queue.take(viewer.output);
      while (offered._tag !== "fileChooser") offered = yield* Queue.take(viewer.output);
      expect(offered).toMatchObject({ multiple: false, accept: ".csv" });
      const file = (name: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(name) });
      const answer = (chooserId: string) =>
        browser.answerFileChooser({
          threadId: scope.thread.threadId,
          tabId,
          chooserId,
          files: [file("a.csv"), file("b.csv")],
        });
      expect(yield* answer("other")).toBe(false);
      expect(yield* answer(offered.id)).toBe(true);
      expect(setFiles).toHaveBeenCalledExactlyOnceWith([file("a.csv")]);
      let closed = yield* Queue.take(viewer.output);
      while (closed._tag !== "fileChooserClosed") closed = yield* Queue.take(viewer.output);
      expect(closed.id).toBe(offered.id);
      expect(yield* answer(offered.id)).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

/** A controlling viewer on a real Chromium page; `click` presses and releases at a point. */
const realSelectPage = (html: string) =>
  Effect.gen(function* () {
    const chromiumBrowser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (launched) => Effect.promise(() => launched.close()),
    );
    const context = yield* Effect.promise(() => chromiumBrowser.newContext());
    realContextOverride = context;
    const { browser, tabId } = yield* ready;
    const page = context.pages()[0]!;
    yield* Effect.promise(() => page.setContent(html));
    const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
    yield* viewer.input({ type: "takeControl" });
    yield* Queue.clear(viewer.output);
    const click = (x: number, y: number, modifiers = 0) =>
      Effect.gen(function* () {
        const press = { type: "mouse", button: "left", x, y, clickCount: 1, modifiers };
        yield* viewer.input({ ...press, action: "down", buttons: 1 });
        yield* viewer.input({ ...press, action: "up", buttons: 0 });
      });
    const output = (tag: string) =>
      Queue.clear(viewer.output).pipe(
        Effect.map((items) => items.filter((item) => (item as { _tag: string })._tag === tag)),
      ) as Effect.Effect<Array<{ _tag: string; id: string; options?: unknown }>>;
    const evaluate = (expression: string) => Effect.promise(() => page.evaluate(expression));
    return { page, viewer, click, output, evaluate };
  });

it.live("a click on a native select offers its options to the viewer and takes its choice", () =>
  Effect.scoped(
    Effect.gen(function* () {
      // Chromium draws the select popup outside the page, so the screencast never shows it.
      const { viewer, click, output, evaluate } = yield* realSelectPage(
        `<select style="position: absolute; left: 40px; top: 60px; width: 200px; height: 30px">
          <option>One</option><option disabled>Two</option><option selected>Three</option>
          <option>${"a".repeat(149)}😀</option>
        </select>
        <script>
          for (const type of ["input", "change"])
            document.querySelector("select").addEventListener(type, () => {
              document.body.dataset.events = (document.body.dataset.events ?? "") + type + " ";
            });
        </script>`,
      );
      yield* click(140, 75);
      const offers = yield* output("selectMenu");
      expect(offers, "the viewer is offered the select's options").toEqual([
        {
          _tag: "selectMenu",
          id: expect.any(String),
          options: [
            { label: "One", disabled: false },
            { label: "Two", disabled: true },
            { label: "Three", disabled: false },
            { label: "a".repeat(149), disabled: false },
          ],
          selectedIndex: 2,
          x: 40,
          y: 60,
          width: 200,
          height: 30,
        },
      ]);
      expect(
        yield* evaluate(`document.querySelector("select").matches(":open")`),
        "the native picker stays closed",
      ).toBe(false);
      const chosen = () =>
        evaluate(
          `({ value: document.querySelector("select").value, events: document.body.dataset.events ?? "" })`,
        );
      yield* viewer.input({ type: "selectMenu", id: "unknown", index: 0 });
      expect(yield* chosen()).toEqual({ value: "Three", events: "" });
      yield* viewer.input({ type: "selectMenu", id: offers[0]!.id, index: 0 });
      expect(yield* chosen()).toEqual({ value: "One", events: "input change " });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a select in a same-origin frame is offered where the viewer sees it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const frame = `<body style='margin: 0'><select style='position: absolute; left: 10px; top: 20px; width: 100px; height: 20px'><option>One</option><option selected>Two</option></select>`;
      const { viewer, click, output, evaluate } = yield* realSelectPage(
        `<iframe style="position: absolute; left: 20px; top: 30px; width: 300px; height: 200px; border: 5px solid; padding: 0; transform: scale(2); transform-origin: 0 0" srcdoc="${frame}"></iframe>
        <iframe sandbox style="position: absolute; left: 20px; top: 500px; width: 300px; height: 200px; border: 0" srcdoc="${frame}"></iframe>`,
      );
      yield* click(100, 100);
      const offers = yield* output("selectMenu");
      expect(offers, "the frame's select is mapped into the streamed viewport").toEqual([
        expect.objectContaining({ selectedIndex: 1, x: 50, y: 80, width: 200, height: 40 }),
      ]);
      yield* viewer.input({ type: "selectMenu", id: offers[0]!.id, index: 0 });
      expect(
        yield* evaluate(
          `document.querySelector("iframe").contentDocument.querySelector("select").value`,
        ),
      ).toBe("One");
      yield* click(80, 535);
      expect(yield* output("selectMenu"), "an opaque-origin frame keeps the native press").toEqual(
        [],
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a select that page handlers leave empty or unopenable offers no menu", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { click, output } = yield* realSelectPage(
        `<select id="emptied" style="position: absolute; left: 40px; top: 60px; width: 200px; height: 30px">
          <option>One</option><option>Two</option>
        </select>
        <select id="disabled" style="position: absolute; left: 40px; top: 160px; width: 200px; height: 30px">
          <option>One</option>
        </select>
        <script>
          emptied.addEventListener("mousedown", () => {
            for (const option of emptied.options) option.hidden = true;
          });
          disabled.addEventListener("mousedown", () => { disabled.disabled = true; });
        </script>`,
      );
      yield* click(140, 75);
      expect(yield* output("selectMenu"), "every option was hidden").toEqual([]);
      yield* click(140, 175);
      expect(yield* output("selectMenu"), "the select was disabled").toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a snapshot's console entries include what the page threw and never caught", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const chromiumBrowser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (launched) => Effect.promise(() => launched.close()),
      );
      const context = yield* Effect.promise(() => chromiumBrowser.newContext());
      realContextOverride = context;
      const { broker, tabId } = yield* ready;
      const page = context.pages()[0]!;
      yield* Effect.promise(() =>
        page.setContent(`<button onclick="cart.total()">Total</button>
          <script>console.error("Cart failed to load")</script>`),
      );
      yield* Effect.promise(() =>
        Promise.all([page.waitForEvent("pageerror"), page.click("button")]),
      );
      const { consoleEntries } = yield* broker.invoke<PreviewAutomationSnapshotMetadata>({
        scope,
        tabId,
        operation: "snapshot",
        input: { pixelsRequired: false },
      });
      expect(consoleEntries.map(({ level, text }) => ({ level, text }))).toEqual([
        { level: "error", text: "Cart failed to load" },
        { level: "error", text: "Uncaught ReferenceError: cart is not defined" },
      ]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live.each([
  {
    operation: "navigate" as const,
    input: { url: "http://preview.test/next" },
    dialog: "beforeunload",
  },
  { operation: "evaluate" as const, input: { expression: "alert('hi')" }, dialog: "alert" },
])("$operation returns when the page opens a dialog", ({ operation, input, dialog }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const chromiumBrowser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (launched) => Effect.promise(() => launched.close()),
      );
      const context = yield* Effect.promise(() => chromiumBrowser.newContext());
      realContextOverride = context;
      const { broker, tabId } = yield* ready;
      const page = context.pages()[0]!;
      yield* Effect.promise(async () => {
        await context.route("http://preview.test/**", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<input><script>onbeforeunload = (event) => event.preventDefault()</script>",
          }),
        );
        await page.goto("http://preview.test/");
        // Chromium only asks before leaving a page the user has interacted with.
        await page.locator("input").press("a");
      });
      const outcome = yield* broker
        .invoke({ scope, tabId, operation, input, timeoutMs: 2_000 })
        .pipe(Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "returned" }));
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.dialog?.type).toBe(dialog);
      expect(outcome).not.toBe("PreviewAutomationTimeoutError");
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("opening a new tab returns when its page opens a dialog", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const chromiumBrowser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (launched) => Effect.promise(() => launched.close()),
      );
      const context = yield* Effect.promise(() => chromiumBrowser.newContext());
      realContextOverride = context;
      yield* Effect.promise(() =>
        context.route("http://preview.test/**", (route) =>
          route.fulfill({ contentType: "text/html", body: "<script>alert('hi')</script>" }),
        ),
      );
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      const opened = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: "http://preview.test/", show: false },
          timeoutMs: 30_000,
        })
        .pipe(Effect.timeout("10 seconds"));
      expect(opened.dialog).toMatchObject({ type: "alert", message: "hi" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a desktop tab reports the size the desktop draws after a resize", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const failReads = () => Promise.reject(new Error("Cannot find context with specified id"));
      desktopSizeAnswer = failReads;
      desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      const { context } = desktopConnections.at(-1)!;
      const cdp = context.sessions[0]!;
      const events = yield* manager.subscribeEvents;
      const status = broker
        .invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} })
        .pipe(Effect.map((result) => result.viewport));
      // The desktop draws the new size once the session update reaches it.
      const resize = (input: Record<string, unknown>, width: number, height: number) =>
        Effect.gen(function* () {
          const result = yield* broker
            .invoke<PreviewAutomationResizeResult>({ scope, tabId, operation: "resize", input })
            .pipe(Effect.forkScoped);
          let event = yield* PubSub.take(events);
          while (event.type !== "resized" || event.tabId !== tabId) {
            event = yield* PubSub.take(events);
          }
          Object.assign(context.cssViewport, { width, height });
          yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
          return (yield* Fiber.join(result)).viewport;
        });

      // A size no read measured after the resize is unknown, never a default or the last one.
      expect(
        yield* resize({ mode: "freeform", width: 900, height: 600 }, 900, 600),
      ).toBeUndefined();
      // A hidden guest takes the new size only while the desktop paints it, which a capture asks for.
      expect(cdp.send).toHaveBeenCalledWith(
        "Page.captureScreenshot",
        expect.objectContaining({ clip: expect.anything() }),
      );
      desktopSizeAnswer = null;
      expect(yield* resize({ mode: "freeform", width: 1280, height: 760 }, 1280, 760)).toEqual({
        width: 1280,
        height: 760,
      });
      desktopSizeAnswer = failReads;
      expect(yield* status).toEqual({ width: 1280, height: 760 });
      expect(
        yield* resize({ mode: "freeform", width: 1000, height: 700 }, 1000, 700),
      ).toBeUndefined();
      desktopSizeAnswer = null;
      // A page can keep another size than the fixed one asked for; both report the page's.
      expect(yield* resize({ mode: "freeform", width: 844, height: 390 }, 560, 760)).toEqual({
        width: 560,
        height: 760,
      });
      expect(yield* status).toEqual({ width: 560, height: 760 });
      const unpainted = Promise.withResolvers<void>();
      heldStill = () => unpainted.promise;
      // Fill asks for no size, so a page that keeps its size without a resize is not undrawn.
      const kept = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "fill" },
        })
        .pipe(Effect.forkScoped);
      let keptEvent = yield* PubSub.take(events);
      while (keptEvent.type !== "resized" || keptEvent.tabId !== tabId) {
        keptEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(kept)).viewport).toEqual({ width: 560, height: 760 });
      // A desktop that never draws the new size, such as a minimized window, fails the resize.
      const undrawn = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "freeform", width: 1440, height: 900 },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      let undrawnEvent = yield* PubSub.take(events);
      while (undrawnEvent.type !== "resized" || undrawnEvent.tabId !== tabId) {
        undrawnEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect(Exit.isFailure(yield* Fiber.join(undrawn))).toBe(true);
      // The same size again still waits for a draw rather than reporting the old size.
      const retried = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "freeform", width: 1440, height: 900 },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      let retriedEvent = yield* PubSub.take(events);
      while (retriedEvent.type !== "resized" || retriedEvent.tabId !== tabId) {
        retriedEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect(Exit.isFailure(yield* Fiber.join(retried))).toBe(true);
      heldStill = null;
      unpainted.resolve();
      expect(yield* resize({ mode: "fill" }, 1234, 700)).toEqual({ width: 1234, height: 700 });
      // No page resize or load since that read, so status answers without reading again.
      let reads = 0;
      desktopSizeAnswer = async () => {
        reads += 1;
        return { result: { value: { width: 1, height: 1 } } };
      };
      expect(yield* status).toEqual({ width: 1234, height: 700 });
      expect(reads).toBe(0);
      // A status during a read waits for it rather than answer the size before it.
      const pending = yield* Queue.unbounded<PromiseWithResolvers<Record<string, unknown>>>();
      const heldAnswer = () => {
        const read = Promise.withResolvers<Record<string, unknown>>();
        Queue.offerUnsafe(pending, read);
        return read.promise;
      };
      desktopSizeAnswer = heldAnswer;
      const answer = (width: number, height: number) => ({ result: { value: { width, height } } });
      const refill = broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "fill" },
        })
        .pipe(
          Effect.map((result) => result.viewport),
          Effect.forkScoped,
        );
      // Status reads the URL just before it picks the size.
      const url = context.page.url();
      using urlRead = vi.spyOn(context.page, "url");
      const startStatus = Effect.gen(function* () {
        const started = Promise.withResolvers<void>();
        urlRead.mockImplementationOnce(() => {
          started.resolve();
          return url;
        });
        const fiber = yield* Effect.forkScoped(status);
        yield* Effect.promise(() => started.promise);
        return fiber;
      });
      const filled = yield* refill;
      const read = yield* Queue.take(pending);
      const during = yield* startStatus;
      read.resolve(answer(1100, 650));
      expect(yield* Fiber.join(during)).toEqual({ width: 1100, height: 650 });
      expect(yield* Fiber.join(filled)).toEqual({ width: 1100, height: 650 });
      // A page resize during that read makes its answer old: status reads again, and the
      // resize result has no size.
      const outdated = yield* refill;
      const oldRead = yield* Queue.take(pending);
      const later = yield* startStatus;
      yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
      desktopSizeAnswer = async () => answer(1000, 600);
      oldRead.resolve(answer(1100, 650));
      expect(yield* Fiber.join(later)).toEqual({ width: 1000, height: 600 });
      expect(yield* Fiber.join(outdated)).toBeUndefined();
      // So does a load during that read, which may have measured the page before it.
      desktopSizeAnswer = heldAnswer;
      const reloaded = yield* refill;
      const pageRead = yield* Queue.take(pending);
      const navigated = yield* startStatus;
      yield* Effect.promise(() => cdp.emitAsync("Page.loadEventFired"));
      desktopSizeAnswer = async () => answer(900, 560);
      pageRead.resolve(answer(1000, 600));
      expect(yield* Fiber.join(navigated)).toEqual({ width: 900, height: 560 });
      expect(yield* Fiber.join(reloaded)).toBeUndefined();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("tells a desktop tab's viewers when the desktop closes a dialog", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { viewer, context, cdp } = yield* openDesktopViewer;
      context.page.emit("dialog", {
        type: () => "beforeunload",
        message: () => "",
        defaultValue: () => "",
        accept: async () => undefined,
        dismiss: async () => undefined,
      });
      expect(yield* Queue.clear(viewer.output)).toContainEqual(
        expect.objectContaining({
          _tag: "control",
          dialog: expect.objectContaining({ type: "beforeunload" }),
        }),
      );
      // The person at the desktop answered it there, so no viewer did.
      yield* Effect.promise(() => cdp.emitAsync("Page.javascriptDialogClosed"));
      expect(yield* Queue.clear(viewer.output)).toContainEqual(
        expect.objectContaining({ _tag: "control", dialog: null }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a stalled desktop viewer still gets its size, control and reconnect", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { tabId, viewer, context, resize } = yield* openDesktopViewer;
      const output =
        viewer.output as unknown as Queue.Queue<ServerBrowser.ServerBrowserViewerOutput>;
      // Ready once the sizes measured on attach and on a first resize both arrived.
      yield* resize(1920, 1080);
      expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual([
        "1920x1080",
        "1920x1080",
      ]);
      yield* Effect.promise(() => desktopDetachReady.promise);
      yield* viewer.input({ type: "takeControl" });
      context.page.emit("filechooser", {
        isMultiple: () => false,
        element: () => fileChooserElement(".csv"),
        setFiles: vi.fn(async () => {}),
      });
      let chooser = yield* Queue.take(viewer.output);
      while (chooser._tag !== "fileChooser") chooser = yield* Queue.take(viewer.output);
      yield* Queue.clear(viewer.output);
      // A resize compacts a full backlog but keeps control, the open picker and
      // one-time notifications in order.
      yield* viewer.input({ type: "takeControl" });
      const notifications: Array<ServerBrowser.ServerBrowserViewerOutput> = [
        { _tag: "fileChooserClosed", id: "chooser-0" },
        { _tag: "popup", tabId: "popup-1" },
        { _tag: "download", id: "download-1", fileName: "report.csv", sizeBytes: 3 },
        { _tag: "clipboard", text: "copied" },
      ];
      for (const item of notifications) Queue.offerUnsafe(output, item);
      let acked = stallViewer(viewer);
      yield* resize(1000, 600);
      expect(yield* Queue.takeAll(viewer.output)).toEqual([
        chooser,
        ...notifications,
        expect.objectContaining({ _tag: "control", controller: "you" }),
        { _tag: "viewport", width: 1000, height: 600 },
      ]);
      yield* acked;
      // A control change keeps only the newest size.
      yield* resize(900, 500);
      yield* resize(1200, 700);
      acked = stallViewer(viewer);
      yield* viewer.input({ type: "releaseControl" });
      expect(yield* Queue.takeAll(viewer.output)).toEqual([
        expect.objectContaining({ _tag: "control", controller: "unclaimed" }),
        { _tag: "viewport", width: 1200, height: 700 },
      ]);
      yield* acked;
      // Notifications that no longer fit go oldest first, never the size.
      let copies = 0;
      while (Queue.offerUnsafe(output, { _tag: "clipboard", text: `copy ${copies}` })) copies++;
      yield* resize(1000, 600);
      const compacted = yield* Queue.takeAll(viewer.output);
      expect(compacted.at(0)).toEqual({ _tag: "clipboard", text: "copy 1" });
      expect(compacted.at(-1)).toEqual({ _tag: "viewport", width: 1000, height: 600 });
      // The desktop takes the page back; a resize after it cannot bury the reconnect.
      acked = stallViewer(viewer);
      desktopDetaches.emit("detach", { threadId: scope.thread.threadId, tabId });
      yield* Effect.promise(() => desktopReleased.promise);
      yield* resize(1000, 600);
      expect(yield* Queue.takeAll(viewer.output)).toEqual([{ _tag: "reconnect" }]);
      yield* acked;
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("the tab the desktop shows is visible and picked for agents without a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const openDesktopTab = Effect.fn("openDesktopTab")(function* (url: string) {
        desktopRendersNext = true;
        const opened = yield* manager.open({
          threadId: scope.thread.threadId,
          url,
          runtime: "server",
        });
        const tabId = PreviewTabId.make(opened.tabId);
        yield* broker.invoke({ scope, tabId, operation: "status", input: {} });
        return tabId;
      });
      const recentTab = yield* openDesktopTab("http://localhost:5173/recent");
      const shownTab = yield* openDesktopTab("http://localhost:5173/shown");
      // Opened first and used last, so recency or insertion order alone picks it.
      yield* broker.invoke({ scope, tabId: recentTab, operation: "status", input: {} });

      shownDesktopTabs.add(shownTab);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "status",
        input: {},
      });
      expect(status).toMatchObject({
        tabId: shownTab,
        visible: true,
        tabs: [
          expect.objectContaining({ tabId: recentTab, visible: false }),
          expect.objectContaining({ tabId: shownTab, visible: true }),
        ],
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "agents read a human's tab with no arguments and act on it only while nobody drives",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const opened = yield* manager.open({
          threadId: scope.thread.threadId,
          url: "http://localhost:5173/mine",
          runtime: "server",
        });
        const tabId = PreviewTabId.make(opened.tabId);
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "status",
          input: {},
        });
        expect(status).toMatchObject({
          tabId,
          control: { owner: "human", ownedByCaller: false },
        });
        expect(status.tabs).toEqual([
          expect.objectContaining({ tabId, owner: "human", ownedByCaller: false, visible: true }),
        ]);
        const evaluated = yield* broker
          .invoke<void>({ scope, operation: "evaluate", input: { expression: "read()" } })
          .pipe(Effect.flip);
        expect(evaluated).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const refused = yield* broker
          .invoke<void>({
            scope,
            tabId,
            operation: "navigate",
            input: { url: "http://localhost:5173/agent" },
          })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        yield* viewer.input({ type: "releaseControl" });
        const released = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(released.control).toMatchObject({ owner: "unclaimed", ownedByCaller: false });
        yield* broker.invoke({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "http://localhost:5173/agent" },
        });
        expect(contexts[0]!.page.goto).toHaveBeenCalledWith(
          "http://localhost:5173/agent",
          expect.anything(),
        );
        yield* viewer.input({ type: "takeControl" });
        const retaken = yield* broker
          .invoke<void>({ scope, tabId, operation: "press", input: { key: "Enter" } })
          .pipe(Effect.flip);
        expect(retaken).toMatchObject({ reason: "humanControl" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("preview_open reports a tab it shows as visible once the client attaches", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.yieldNow;
      // Like a real client, the stream attaches asynchronously after the reveal request arrives.
      yield* Effect.gen(function* () {
        let event;
        do event = yield* PubSub.take(events);
        while (event.type !== "navigated" || !event.snapshot.revealRequest);
        yield* browser.attachViewer(viewerInput(event.tabId, false)).pipe(Effect.forkScoped);
      }).pipe(Effect.forkScoped);

      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, open: true },
      });

      expect(opened.visible).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("browser automation stays available without an open tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const emptyScope = {
        ...scope,
        thread: { ...scope.thread, threadId: ThreadId.make("empty-browser-thread") },
      };
      const empty = yield* broker.invoke<PreviewAutomationStatus>({
        scope: emptyScope,
        operation: "status",
        input: {},
      });
      expect(empty).toMatchObject({ available: true, visible: false, tabId: null });
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      const closed = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(closed).toMatchObject({ available: true, visible: false, tabId: null });
      expect(contexts).toHaveLength(1);
      const reopened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { open: false },
      });
      expect(reopened.available).toBe(true);
      expect(reopened.tabId).not.toBeNull();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a session's own tab stays its default while other sessions' tabs are listed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const other = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(tabId);
      expect(status.tabs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tabId, owner: "agent", ownedByCaller: true }),
          expect.objectContaining({ tabId: other.tabId, owner: "agent", ownedByCaller: false }),
        ]),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "preview_open picks a reported profile by id or name and defaults to the reported one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const reportProfiles = yield* browser.profileReporter;
        yield* reportProfiles({
          profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
          defaultProfileId: "profile-work",
        });
        const openWith = (profileId?: string) =>
          broker.invoke<PreviewAutomationStatus>({
            scope,
            operation: "open",
            input: {
              reuseExistingTab: false,
              show: false,
              ...(profileId === undefined ? {} : { profileId }),
            },
          });
        const byDefault = yield* openWith();
        const byName = yield* openWith("WORK");
        const byId = yield* openWith("incognito");
        const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
        const profileOf = (tabId: string | null) =>
          sessions.find((session) => session.tabId === tabId)?.profileId;
        expect(profileOf(byDefault.tabId)).toBe("profile-work");
        expect(profileOf(byName.tabId)).toBe("profile-work");
        expect(profileOf(byId.tabId)).toBe("incognito");
        expect(contextRequests).toEqual([
          { profileId: "profile-work", isolated: false },
          { profileId: "profile-work", isolated: false },
          { profileId: "incognito", isolated: true },
        ]);
        expect(byDefault).toMatchObject({
          defaultProfileId: "profile-work",
          profiles: [
            { id: "default", name: "Default" },
            { id: "incognito", name: "Incognito", incognito: true },
            { id: "profile-work", name: "Work" },
          ],
        });
        const unknown = yield* openWith("Personal").pipe(Effect.flip);
        expect(unknown).toMatchObject({
          _tag: "PreviewAutomationExecutionError",
          reason:
            'No browser profile is named "Personal". Use one of: Default (id default), Incognito (id incognito), Work (id profile-work).',
        });
      }),
    ).pipe(Effect.provide(layer)),
);

// Holds the next profile save at its temp-file cleanup, after the rename, until released.
const gateSaveCleanup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cleanupStarted = yield* Deferred.make<void>();
  const releaseCleanup = yield* Deferred.make<void>();
  let paused = false;
  return {
    cleanupStarted,
    releaseCleanup,
    pauseNext: () => {
      paused = true;
    },
    fs: FileSystem.FileSystem.of({
      ...fs,
      remove: (target, options) =>
        fs.remove(target, options).pipe(
          Effect.tap(() => {
            if (!paused) return Effect.void;
            paused = false;
            return Deferred.succeed(cleanupStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseCleanup)),
            );
          }),
        ),
    }),
  };
});

it.effect(
  "an agent opens a reported profile after a restart, before any client reports again",
  () =>
    Effect.gen(function* () {
      const gate = yield* gateSaveCleanup;
      const persistent = (name: string) =>
        ({ id: `profile-${name.toLowerCase()}`, name, kind: "persistent" }) as const;
      // Together the two clients report more profiles than one report may hold.
      const fromA = [
        persistent("Work"),
        ...Array.from({ length: 12 }, (_, n) => persistent(`A${n}`)),
      ];
      const fromB = [
        persistent("Shared"),
        ...Array.from({ length: 12 }, (_, n) => persistent(`B${n}`)),
      ];
      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const clientA = yield* Scope.make();
        const reportFromA = yield* browser.profileReporter.pipe(
          Effect.provideService(Scope.Scope, clientA),
        );
        const reportFromB = yield* browser.profileReporter;
        const reportFromC = yield* browser.profileReporter;
        yield* reportFromA({ profiles: fromA, defaultProfileId: "profile-work" });
        gate.pauseNext();
        const savingB = yield* reportFromB({
          profiles: fromB,
          defaultProfileId: "profile-shared",
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        // A save that ends without reaching the gate fails the test instead of hanging it.
        yield* Effect.raceFirst(
          Deferred.await(gate.cleanupStarted),
          Fiber.join(savingB).pipe(
            Effect.andThen(Effect.die("save finished before the cleanup gate")),
          ),
        );
        // C's save waits behind B's while the client that reported Work disconnects, as at shutdown.
        const savingC = yield* reportFromC({
          profiles: [],
          defaultProfileId: "profile-shared",
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Scope.close(clientA, Exit.void);
        yield* Deferred.succeed(gate.releaseCleanup, undefined);
        yield* Fiber.join(savingB);
        yield* Fiber.join(savingC);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.fresh(ServerBrowser.layer).pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, gate.fs)),
          ),
        ),
      );

      const restarted = yield* Effect.gen(function* () {
        const broker = yield* Broker.PreviewAutomationBroker;
        yield* ServerBrowser.ServerBrowser;
        yield* Effect.yieldNow;
        return yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "Work" },
        });
      }).pipe(Effect.provide(Layer.fresh(ServerBrowser.layer)));

      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      expect(restarted.tabs).toMatchObject([{ profileId: "profile-work" }]);
      expect(restarted).toMatchObject({
        defaultProfileId: "profile-shared",
        profiles: [
          { id: "default", name: "Default" },
          { id: "incognito", name: "Incognito", incognito: true },
          ...[...fromA, ...fromB].map(({ id, name }) => ({ id, name })),
        ],
      });
    }).pipe(Effect.provide(dependencies)),
);

it.effect("failed session and browser launches release capacity, as does closing a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const open = broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      for (let count = 1; count < 7; count++) yield* open;
      const failSession = vi
        .spyOn(manager, "open")
        .mockImplementationOnce(() => Effect.die(new Error("session creation failed")));
      yield* Effect.addFinalizer(() => Effect.sync(() => failSession.mockRestore()));
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      failSession.mockRestore();
      const events = yield* manager.subscribeEvents;
      contextFailure = new Error("Chromium launch failed");
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      let failedSession = yield* PubSub.take(events);
      while (failedSession.type !== "opened") failedSession = yield* PubSub.take(events);
      // A failed launch must not leave a session a viewer can relaunch past the budget.
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(7);
      contextFailure = null;
      pageSetupFailure = new Error("Target page, context or browser has been closed");
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      pageSetupFailure = null;
      // Setup that fails after the page exists must not leave the page or its context open.
      expect(contexts.at(-1)!.close).toHaveBeenCalled();
      expect(contexts.at(-1)!.page.isClosed()).toBe(true);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(7);
      expect((yield* open).available).toBe(true);
      expect(yield* open.pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(
        yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            tabId: PreviewTabId.make(failedSession.tabId),
            operation: "open",
            input: { show: false },
          })
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "PreviewAutomationTabNotFoundError" });
      const browser = yield* ServerBrowser.ServerBrowser;
      expect(
        yield* browser.attachViewer(viewerInput(failedSession.tabId, false)).pipe(Effect.flip),
      ).toMatchObject({ _tag: "ServerBrowserTabNotFoundError" });
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      expect((yield* open).available).toBe(true);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabs).toHaveLength(8);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a full server takes back the slot of the longest idle agent tab nobody views", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const now = vi.spyOn(Date, "now").mockReturnValue(0);
      yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
      const open = (providerSessionId: string) => {
        desktopRendersNext = true;
        return broker.invoke<PreviewAutomationStatus>({
          scope: asSession(providerSessionId),
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        });
      };
      const opened: Array<string> = [];
      for (let index = 0; index < 32; index++) {
        now.mockReturnValue(index);
        opened.push((yield* open(`agent-${Math.floor(index / 8)}`)).tabId!);
      }

      now.mockReturnValue(100);
      yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-observer"),
        operation: "status",
        tabId: PreviewTabId.make(opened[0]!),
        input: {},
      });

      // Inside the idle window every desktop tab keeps its slot.
      now.mockReturnValue(29 * 60 * 1000);
      expect(yield* open("agent-new").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);

      now.mockReturnValue(31 * 60 * 1000);
      // A session at its own limit couldn't use a freed slot, so nothing closes for it.
      expect(yield* open("agent-3").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);
      // Tabs a desktop window shows keep their slots however long they sit idle.
      for (const tabId of opened) shownDesktopTabs.add(tabId);
      expect(yield* open("agent-new").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);
      shownDesktopTabs.clear();
      shownDesktopTabs.add(opened[1]!);
      desktopConnections[2]!.context.page.beforeUnload = "listen";
      const events = yield* manager.subscribeEvents;
      const releases = yield* Queue.unbounded<string>();
      const recordRelease = (tabId: string) => Queue.offerUnsafe(releases, tabId);
      desktopDetaches.on("release", recordRelease);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => desktopDetaches.off("release", recordRelease)),
      );
      const fresh = yield* open("agent-new");
      expect(fresh.tabId).toBeDefined();
      expect(yield* Queue.take(releases)).toBe(opened[2]);
      expect(desktopConnections[2]!.context.page.unloadEvents).toEqual([
        "beforeunload",
        "pagehide",
        "visibilitychange",
      ]);
      yield* Stream.fromSubscription(events).pipe(
        Stream.filter((event) => event.type === "closed" && event.tabId === opened[2]),
        Stream.runHead,
      );
      expect(releasedDesktopTabs).toEqual([opened[2]]);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId).toSorted()).toEqual(
        [...opened.filter((tabId) => tabId !== opened[2]), fresh.tabId!].toSorted(),
      );

      // A second open must reclaim a different tab while the first page is unloading.
      const closingPage = desktopConnections[3]!.context.page;
      closingPage.beforeUnload = "listen";
      closingPage.unloadGate = Promise.withResolvers<void>();
      const closeRequests = yield* Queue.unbounded<void>();
      const close = manager.close;
      const closeSpy = vi
        .spyOn(manager, "close")
        .mockImplementation((input) =>
          Queue.offer(closeRequests, undefined).pipe(Effect.andThen(close(input))),
        );
      yield* Effect.addFinalizer(() => Effect.sync(() => closeSpy.mockRestore()));
      const firstOpen = yield* open("agent-concurrent").pipe(Effect.forkScoped);
      yield* Queue.take(closeRequests);
      yield* Effect.promise(() => closingPage.pagehideWatched.promise);
      const secondOpen = yield* open("agent-concurrent").pipe(Effect.forkScoped);
      yield* Queue.take(closeRequests);
      closingPage.unloadGate.resolve();
      const concurrent = yield* Effect.all([Fiber.join(firstOpen), Fiber.join(secondOpen)]);
      expect(concurrent.every((status) => status.available)).toBe(true);
      const remaining = (yield* manager.list({ threadId: scope.thread.threadId })).sessions;
      expect(remaining).toHaveLength(32);
      const closedBeforeReturn = yield* Deferred.make<void>();
      const finishClose = yield* Deferred.make<void>();
      let heldClose = false;
      closeSpy.mockImplementation((input) => {
        const hold = !heldClose;
        heldClose = true;
        return close(input).pipe(
          Effect.andThen(
            hold
              ? Deferred.succeed(closedBeforeReturn, undefined).pipe(
                  Effect.andThen(Deferred.await(finishClose)),
                )
              : Effect.void,
          ),
        );
      });
      const reclaimingOpen = yield* open("agent-reclaiming").pipe(Effect.forkScoped);
      yield* Deferred.await(closedBeforeReturn);
      const takingFreedSlot = yield* open("agent-taking-free-slot");
      expect(takingFreedSlot.available).toBe(true);
      yield* Deferred.succeed(finishClose, undefined);
      expect((yield* Fiber.join(reclaimingOpen)).available).toBe(true);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(32);
      expect(remaining.some((session) => session.tabId === opened[3])).toBe(false);
      expect(remaining.some((session) => session.tabId === opened[4])).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

const certificateError = {
  url: "https://device.local/",
  code: -202,
  description: "ERR_CERT_AUTHORITY_INVALID",
};
const dataUrl = `data:text/html,${"PAYLOAD".repeat(300)}`;

it.effect("reports why a page failed to load while the tab shows the error page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const request = {
        url: () => certificateError.url,
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        failure: () => ({ errorText: "net::ERR_CERT_AUTHORITY_INVALID" }),
      };
      const status = () =>
        broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} });
      const snapshot = () =>
        broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
      expect(yield* status()).not.toHaveProperty("loadError");
      expect(yield* snapshot()).not.toHaveProperty("loadError");
      page.emit("request", request);
      page.emit("requestfailed", request);
      page.url = () => "chrome-error://chromewebdata/";
      expect(yield* status()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });
      expect(yield* snapshot()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });

      const subframeRequest = {
        ...request,
        url: () => "https://frame.local/",
        frame: () => ({}),
      };
      page.emit("request", subframeRequest);
      page.emit("requestfailed", subframeRequest);
      expect(yield* status()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });

      // Clearing must happen before the next navigation replaces the error page.
      page.emit("request", { ...request, url: () => "https://device.local/login" });
      expect(yield* status()).not.toHaveProperty("loadError");
      expect(yield* snapshot()).not.toHaveProperty("loadError");

      const dataRequest = { ...request, url: () => dataUrl };
      page.emit("request", dataRequest);
      page.emit("requestfailed", dataRequest);
      expect((yield* status()).loadError?.url).toBe("data:text/html,…");
      initialNavigation = async () => {
        page.emit("request", request);
        page.emit("requestfailed", request);
      };
      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "navigate",
          input: { url: certificateError.url },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason: `Navigation to ${certificateError.url} failed: ${certificateError.description}`,
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open rejects a desktop navigation that failed before automation attached", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const channel = yield* DesktopChannel.DesktopBrowserChannel;
      desktopRendersNext = true;
      desktopPageUrl = "chrome-error://chromewebdata/";
      const failure = {
        ...certificateError,
        url: "https://user:secret@device.local/?token=private#fragment",
      };
      using _failure = vi.spyOn(channel, "loadFailure").mockReturnValue(failure);
      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: failure.url, reuseExistingTab: false, open: false },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason: `Navigation to ${certificateError.url} failed: ${certificateError.description}`,
      });
      expect(JSON.stringify(error)).not.toMatch(/secret|private|fragment/);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a popup opens in its opener's appearance and names its opener", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      yield* Effect.yieldNow;
      const opened = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
        colorScheme: "dark",
      });
      yield* browser.attachViewer(viewerInput(opened.tabId, true));
      const events = yield* manager.subscribeEvents;
      contexts[0]!.page.emit("popup", makeContext().page);
      let event = yield* PubSub.take(events);
      while (event.type !== "opened") event = yield* PubSub.take(events);
      expect(event.snapshot.colorScheme).toBe("dark");
      expect(event.snapshot.openerTabId).toBe(opened.tabId);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a popup that loaded before it was adopted reports success", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      yield* Effect.yieldNow;
      const opened = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
      yield* browser.attachViewer(viewerInput(opened.tabId, true));
      const events = yield* manager.subscribeEvents;
      const popup = makeContext().page;
      popup.commit("http://localhost:5173/popup");
      contexts[0]!.page.emit("popup", popup);
      let event = yield* PubSub.take(events);
      while (event.type !== "navigated" || event.snapshot.navStatus._tag !== "Success")
        event = yield* PubSub.take(events);
      expect(event.snapshot.openerTabId).toBe(opened.tabId);
      expect(event.snapshot.navStatus).toMatchObject({ url: "http://localhost:5173/popup" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "a page nobody watches stops painting until an agent or a viewer needs it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const chromiumBrowser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch({ headless: true })),
          (launched) => Effect.promise(() => launched.close()),
        );
        const context = yield* Effect.promise(() => chromiumBrowser.newContext());
        realContextOverride = context;
        const now = vi.spyOn(Date, "now").mockReturnValue(0);
        yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
        const { browser, broker, tabId } = yield* ready;
        const page = context.pages()[0]!;
        yield* Effect.promise(() =>
          page.setContent(`<button onclick="document.title += 'clicked'">Go</button><p>old</p>
          <select disabled><option>a<option>b</select>
          <script>
            const [news, choice] = document.querySelectorAll("p, select");
            let changes = 0;
            document.addEventListener("visibilitychange", async () => {
              const current = ++changes;
              choice.disabled = true;
              for (let frame = 1; !document.hidden && current === changes; frame++) {
                await new Promise(requestAnimationFrame);
                if (frame === 10) news.textContent = "new";
                if (frame === 60) choice.disabled = false;
              }
            });
          </script>`),
        );
        const becomes = (state: "hidden" | "visible") =>
          Effect.promise(() =>
            page.evaluate(`new Promise((resolve, reject) => {
            const check = () => document.visibilityState === "${state}" && resolve();
            document.addEventListener("visibilitychange", check);
            check();
            setTimeout(() => reject(new Error("The page is not ${state}.")), 5_000);
          })`),
          );
        const leaveAlone = Effect.gen(function* () {
          now.mockReturnValue(now() + 2 * 60_000);
          yield* TestClock.adjust("1 minute");
          yield* becomes("hidden");
        });
        yield* leaveAlone;

        // Many pages show their news some frames after their return, and an agent must see it.
        expect(
          yield* broker.invoke({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: `document.querySelector("p").textContent` },
          }),
        ).toBe("new");
        yield* leaveAlone;

        // This click expires while the page wakes up. Sent late, it would act twice after a retry.
        const click = { scope, tabId, operation: "click", input: { x: 20, y: 18 } } as const;
        yield* broker.invoke<void>({ ...click, timeoutMs: 250 }).pipe(Effect.flip);
        yield* leaveAlone;
        // Chromium never answers a click on a page that does not paint.
        yield* broker.invoke(click);
        expect(yield* Effect.promise(() => page.title())).toBe("clicked");
        yield* leaveAlone;

        // Its clock includes the wake-up, so it ends before the dropdown becomes active.
        const select = { locator: "select", values: ["b"] };
        yield* broker
          .invoke<void>({ scope, tabId, operation: "select", input: select, timeoutMs: 900 })
          .pipe(Effect.flip);
        yield* leaveAlone;

        const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
        yield* becomes("visible");
        yield* viewer.setPaused(true);
        yield* leaveAlone;
        yield* viewer.setPaused(false);
        yield* becomes("visible");
        yield* viewer.setPaused(true);
        yield* leaveAlone;

        // This page never answers, so the wake-up takes its full 2 seconds. A navigation with next to
        // no time left would open the page after the agent gave up.
        yield* Effect.promise(() => page.evaluate("void setTimeout(() => { for (;;); })"));
        const goto = vi.spyOn(page, "goto");
        const next = { url: "http://localhost:1/", readiness: "none" };
        yield* broker
          .invoke<void>({ scope, tabId, operation: "navigate", input: next, timeoutMs: 2_500 })
          .pipe(Effect.exit);
        expect(goto.mock.calls[0]?.[1]?.timeout).not.toBe(1);
      }),
    ).pipe(Effect.provide(layer)),
);

it.live(
  "a recording whose encoder crashes mid-take reports the crash instead of a raw Playwright error",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const chromiumBrowser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch({ headless: true })),
          (launched) => Effect.promise(() => launched.close()),
        );
        realContextOverride = yield* Effect.promise(() => chromiumBrowser.newContext());
        const encoderContext = yield* Effect.promise(() => chromiumBrowser.newContext());
        const encoder = yield* Effect.promise(() => encoderContext.newPage());
        encoderPageOverride = encoder;
        const { broker, tabId } = yield* ready;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
        // The encoder's renderer dies (as on out-of-memory); the recorded tab stays healthy.
        const crashed = new Promise<void>((resolve) => encoder.once("crash", () => resolve()));
        yield* Effect.promise(() => encoder.goto("chrome://crash").catch(() => undefined));
        yield* Effect.promise(() => crashed);
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(status.tabId).toBe(tabId);
        const failure = yield* broker
          .invoke<void>({ scope, tabId, operation: "recordingStop", input: {} })
          .pipe(Effect.flip);
        expect(JSON.stringify(failure)).not.toContain("page.evaluate: Target crashed");
        expect(JSON.stringify(failure)).toMatch(/recorder|encoder/i);
      }),
    ).pipe(Effect.provide(layer)),
);
const loginKind = SecretProviderKind.make("fake_vault");
const loginProvider = SecretProviderId.make("work");
const LOGIN_PAGE = `<title>Sign in</title><input id="user" autocomplete="username"><input id="password" type="password" oninput="document.title = this.value">`;
const SIGNUP_PAGE = `<title>Sign up</title><input id="first" autocomplete="given-name"><input id="email" type="email" autocomplete="email" oninput="document.title = this.value">`;
// A framework draws the code field again, without the attribute the fill set on it.
const CODE_FIELD = `<input id="otp" autocomplete="one-time-code" oninput="
    const fresh = document.createElement('input');
    fresh.value = this.value;
    this.replaceWith(fresh);
  ">`;
/** Pages other than the login page, by the first part of their path. */
const LOGIN_SITE: Partial<Record<string, string>> = {
  "/first": "<title>password-1</title>",
  // Copies the password into its log, an error it never catches and its text, near their length
  // limits, then clears the field.
  "/echo": `<input id="user" autocomplete="username"><input id="password" type="password" oninput="
    const value = this.value;
    console.log('x'.repeat(1995) + value);
    setTimeout(() => { throw new Error('x'.repeat(1979) + value); });
    setTimeout(() => { this.value = ''; document.body.append('x'.repeat(19995) + value); });
  ">`,
  "/long": `<title>${"x".repeat(508)}password-value</title>`,
  "/otp": `${CODE_FIELD}<a href="/next">next</a>`,
  // The same, in an app that gives itself a new address each time it loads.
  "/moves": `<script>history.replaceState({}, "", "/moves/" + Math.random())</script>${CODE_FIELD}`,
  // The same, in an app that moves on at once when Back brings it up.
  "/hops": `<script>
    if (performance.getEntriesByType("navigation")[0].type === "back_forward") location.replace("/other");
  </script>${CODE_FIELD}`,
  "/next": "<p>next</p>",
  "/other": "<p>other</p>",
  // Opens the login page in a window of its own, which keeps this page as its opener.
  "/opens": `<a id="open" href="/login" target="signin">open</a>`,
  // The login page, with a link that opens another page of the site in a window of its own.
  "/watched": `${LOGIN_PAGE}<a id="open" href="/next" target="side">open</a>`,
  // The login page, whose own script can open a blank window. That window is on this site too.
  "/blank": `${LOGIN_PAGE}<button id="blank" onclick="window.open('about:blank')">blank</button>`,
  // Logs the password as JSON and names a button with it, then clears the field.
  "/quote": `<input id="user" autocomplete="username"><input id="password" type="password" oninput="
    console.log(JSON.stringify({ password: this.value }));
    document.getElementById('echo').setAttribute('aria-label', this.value);
    setTimeout(() => { this.value = ''; document.body.append('cleared'); });
  "><button id="echo">echo</button>`,
  "/signup": SIGNUP_PAGE,
};

/** Real headless Chromium for the mocked contexts to hand out, serving a login page. */
const realLoginBrowser = Effect.acquireRelease(
  Effect.promise(async () => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.route("**/*", (route) => route.abort());
    await context.route("https://good.test/**", (route) => {
      const path = `/${new URL(route.request().url()).pathname.split("/")[1]}`;
      // Never answered, so a window opened on it stays blank and the browser reports no page.
      if (path === "/hang") return;
      return route.fulfill({
        contentType: "text/html",
        // A policy that forbids pages to run text as script.
        ...(path === "/strict"
          ? {
              headers: {
                "content-security-policy": "script-src 'self'; require-trusted-types-for 'script'",
              },
            }
          : {}),
        body: LOGIN_SITE[path] ?? LOGIN_PAGE,
      });
    });
    // Another site, which no login is saved for.
    await context.route("https://other.test/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>another site</p>" }),
    );
    realContext = context;
    return { browser, context };
  }),
  ({ browser }) => Effect.promise(() => browser.close()),
);

const personalProvider = SecretProviderId.make("personal");
/** What each password manager holds: its login for https://good.test and its identity. */
const HELD = {
  Work: {
    login: {
      id: "g1",
      title: "Good",
      username: "username-value",
      vaultId: "v1",
      urls: ["https://good.test"],
    },
    identity: { id: "me", title: "Me", vaultId: "v1" },
    values: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
  },
  Personal: {
    login: { id: "p1", title: "Good", vaultId: "v3", urls: ["https://good.test"] },
    identity: { id: "you", title: "You", vaultId: "v3" },
    values: { firstName: "Grace", lastName: "Hopper", email: "grace@example.com" },
  },
} as const;

/**
 * A server whose password manager "Work" holds a login for https://good.test and one identity,
 * found by site or by `op://Work/Good` and `op://Work/Me`. "Personal" holds its own of each.
 */
const loginServer = (
  desktopChannel: Layer.Layer<
    DesktopChannel.DesktopBrowserChannel,
    never,
    ServerConfig.ServerConfig
  >,
  options: {
    /** Work signs in with a service account, so nobody is asked about its items. */
    readonly unattended?: boolean;
    readonly escalation?: BrowserSecretEscalation;
    /** What the password manager holds for a field, on its nth read. */
    readonly secret?: (field: string, read: number) => string;
    readonly hasTotp?: boolean | undefined;
    /** Whether saving a new login, or giving it a new password, shows the password. */
    readonly showsNewPassword?: boolean;
    /** Also chooses Personal, which a person unlocks. */
    readonly personal?: boolean;
    /** Work holds no login, as for a site it was never used on. */
    readonly noWorkLogin?: boolean;
    /** Password managers whose reads fail, as a locked or rate-limited one's do. */
    readonly unreadable?: ReadonlyArray<keyof typeof HELD>;
    /** Where calls to the password managers are recorded, shared with `approvingDesktop`. */
    readonly trail?: Array<string>;
    readonly websites?: Partial<Record<keyof typeof HELD, ReadonlyArray<string>>>;
    /** What a listing waits for, as a password manager waits for its own approval. */
    readonly unlocked?: Effect.Effect<void>;
  } = {},
) => {
  const { secret = (field: string) => `${field}-value`, showsNewPassword = true } = options;
  const reads: Array<string> = [];
  const readFields: Array<{ readonly id: string; readonly fields: ReadonlyArray<string> }> = [];
  const logs: Array<string> = [];
  /** Every call to a password manager, in order; `approvingDesktop` adds its questions. */
  const trail = options.trail ?? [];
  const failing = (account: keyof typeof HELD) => options.unreadable?.includes(account) === true;
  const loginFor = (account: keyof typeof HELD) => ({
    ...HELD[account].login,
    urls: options.websites?.[account] ?? HELD[account].login.urls,
  });
  const driver = defineSecretProviderDriver({
    kind: loginKind,
    definition: defineSecretProvider({
      kind: loginKind,
      label: "Fake Vault",
      configSchema: Schema.Struct({ account: Schema.Literals(["Work", "Personal"]) }),
      isReference: () => true,
      referencePlaceholder: "",
      invalidReferenceMessage: "",
      supportsLogins: true,
    }),
    read: (_config, references) => Effect.succeed(references.map(() => undefined)),
    unattended: ({ account }) => account === "Work" && options.unattended === true,
    logins: {
      list: ({ account }) =>
        Effect.gen(function* () {
          trail.push(`list ${account} logins`);
          yield* options.unlocked ?? Effect.void;
          return account === "Work" && options.noWorkLogin ? [] : [loginFor(account)];
        }),
      lookup: ({ account }, reference) =>
        Effect.sync(() => {
          trail.push(`look up ${reference} in ${account}`);
          return reference === `op://${account}/Good` ? loginFor(account) : undefined;
        }),
      read: ({ account }, login, fields) =>
        Effect.sync(() => {
          trail.push(`read ${account} ${login.id}`);
          reads.push(login.id);
          readFields.push({ id: login.id, fields });
          if (failing(account) || (account === "Work" && options.noWorkLogin)) return undefined;
          const values = fields.map((field) => [field, secret(field, reads.length)] as const);
          // An empty value reads as one the password manager did not return.
          return {
            ...Object.fromEntries(values.filter(([, value]) => value.length > 0)),
            ...(options.hasTotp === undefined ? {} : { hasTotp: options.hasTotp }),
          };
        }),
      create: (_config, { title, url, username, vault, recipe }) =>
        Effect.sync(() => {
          trail.push("create");
          reads.push(`create ${title} ${url} ${username} ${recipe.length}`);
          return {
            login: { id: "n1", title, vault, vaultId: "v2", urls: [url] },
            password: showsNewPassword ? `generated-${recipe.length}` : undefined,
          };
        }),
      regeneratePassword: (_config, login, recipe) =>
        Effect.sync(() => {
          reads.push(`regenerate ${login.id}@${login.vaultId} ${recipe.length}`);
          return { password: showsNewPassword ? `renewed-${recipe.length}` : undefined };
        }),
    },
    identities: {
      list: ({ account }) =>
        Effect.sync(() => {
          trail.push(`list ${account} identities`);
          return [HELD[account].identity];
        }),
      lookup: ({ account }, reference) =>
        Effect.sync(() => {
          trail.push(`look up ${reference} in ${account}`);
          return reference === `op://${account}/${HELD[account].identity.title}`
            ? HELD[account].identity
            : undefined;
        }),
      read: ({ account }, identity) =>
        Effect.sync(() => {
          trail.push(`read ${account} ${identity.id}`);
          reads.push(identity.id);
          return failing(account) ? undefined : HELD[account].values;
        }),
    },
  });
  const logins = Layer.effect(BrowserLogins.BrowserLogins, BrowserLogins.make([driver])).pipe(
    Layer.provideMerge(
      Settings.layerTest({
        secretProviders: {
          [loginProvider]: { kind: loginKind, label: "Work", config: { account: "Work" } },
          ...(options.personal
            ? {
                [personalProvider]: {
                  kind: loginKind,
                  label: "Personal",
                  config: { account: "Personal" },
                },
              }
            : {}),
        },
        browserLogins: {
          secretProviderIds: [loginProvider, ...(options.personal ? [personalProvider] : [])],
          approval: "thread",
          newLogins: { secretProviderId: loginProvider, vault: "Sign-ups" },
          ...(options.escalation === undefined ? {} : { escalation: options.escalation }),
        },
      }),
    ),
  );
  return {
    reads,
    readFields,
    logs,
    trail,
    layer: ServerBrowser.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(desktopChannel, logins, SecretRelay.layer)),
      Layer.provideMerge(dependencies),
      Layer.provideMerge(
        Logger.layer([Logger.map(Logger.formatJson, (line) => void logs.push(line))], {
          mergeWithExisting: false,
        }),
      ),
    ),
  };
};

/**
 * The user's device, connected to the server: it answers each relayed request in turn and
 * records what it was asked.
 */
const connectedDevice = (
  answers: ReadonlyArray<SecretRelayAnswer>,
  kinds: ReadonlyArray<SecretRelayKind> = ["login", "identity"],
) =>
  Effect.gen(function* () {
    const relay = yield* SecretRelay.SecretRelay;
    const asked: Array<SecretRelayRequest> = [];
    yield* relay.subscribe(kinds, "device").pipe(
      Stream.runForEach((item) =>
        item.type === "request"
          ? relay.answer(item.request.requestId, answers[asked.push(item.request) - 1]!, "device")
          : Effect.void,
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    return asked;
  });

/** The agent's id for an item a device offered: made here, it names neither provider nor item. */
const DEVICE_ITEM_ID = /^device:[0-9a-f-]{36}$/;

type AutomationBroker = Broker.PreviewAutomationBroker["Service"];

/** Runs operations on one of the thread's tabs. */
const onTab =
  (broker: AutomationBroker, tabId: PreviewTabId) =>
  <A = void>(operation: PreviewAutomationOperation, input: object = {}) =>
    broker.invoke<A>({ scope, tabId, operation, input });

/** Opens an agent tab on the login page; with no desktop to draw it, it is headless. */
const openLoginTab = Effect.gen(function* () {
  const { broker, tabId } = yield* ready;
  const invoke = onTab(broker, tabId);
  yield* invoke("navigate", { url: "https://good.test/login" });
  return { tabId, invoke };
});

/** Opens an agent tab in the default profile, whose browser stays open when the tab closes. */
const openProfileTab = Effect.gen(function* () {
  yield* ServerBrowser.ServerBrowser;
  const broker = yield* Broker.PreviewAutomationBroker;
  yield* Effect.yieldNow;
  const opened = yield* broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "open",
    input: { reuseExistingTab: false, show: false, profileId: DEFAULT_BROWSER_PROFILE_ID },
  });
  return onTab(broker, PreviewTabId.make(opened.tabId!));
});

/** Yields the tab the server makes of the next window a page opens. Run it before the window opens. */
const nextPopupTab = Effect.gen(function* () {
  const broker = yield* Broker.PreviewAutomationBroker;
  const events = yield* (yield* Manager.PreviewManager).subscribeEvents;
  return PubSub.take(events).pipe(
    Effect.repeat({ until: (event) => event.type === "opened" }),
    Effect.map((event) => onTab(broker, PreviewTabId.make(event.tabId))),
  );
});

const passwordField = (context: BrowserContext) =>
  Effect.promise(() =>
    context
      .pages()[0]!
      .locator("#password")
      .evaluate((element) => {
        const field = element as unknown as {
          readonly value: string;
          readonly style: { getPropertyValue: (name: string) => string };
        };
        return {
          value: field.value,
          security: field.style.getPropertyValue("-webkit-text-security"),
        };
      }),
  );

/** The main document the tab's page shows, as the browser names it. */
const shownDocument = (context: BrowserContext) =>
  Effect.promise(async () => {
    const session = await context.newCDPSession(context.pages()[0]!);
    const { frameTree } = await session.send("Page.getFrameTree");
    await session.detach();
    return frameTree.frame.loaderId;
  });

/** What a desktop is told of a page: the browser's own id, which leads a fill's name for it. */
const toldDocument = (named: string) => named.split(" ", 1)[0];

it.live.each([true, false, undefined] as const)(
  "filled login reports known TOTP metadata %s without exposing values",
  (hasTotp) => {
    const server = loginServer(DesktopChannel.layer, { unattended: true, hasTotp });
    return Effect.scoped(
      Effect.gen(function* () {
        yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
          expect(filled).toMatchObject({ status: "filled" });
          if (hasTotp === undefined) expect(filled).not.toHaveProperty("hasTotp");
          else expect(filled).toHaveProperty("hasTotp", hasTotp);
          expect(JSON.stringify(filled)).not.toMatch(/password-value|username-value|totp-value/);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live(
  "a headless tab is filled from a service account without asking, behind the same page guards",
  () => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
          expect(filled).toMatchObject({ status: "filled", filled: ["username", "password"] });
          // Nothing else about the login, such as its vault id, reaches the agent.
          expect(filled.status === "filled" && filled.login).toEqual({
            id: "work/g1",
            title: "Good",
            account: "Work",
          });
          expect(yield* passwordField(context)).toEqual({
            value: "password-value",
            security: "disc",
          });
          const scripted = yield* invoke("evaluate", { expression: "1" }).pipe(Effect.flip);
          expect(scripted.message).toContain("preview_evaluate is off on this page");
          const recorded = yield* invoke("recordingStart").pipe(Effect.flip);
          expect(recorded.message).toContain("filled a login in this tab");
          // The page copied the password into its title.
          const status = yield* invoke<PreviewAutomationStatus>("status");
          expect(status.title).toBe("[filled by password manager]");
          // Its pixels could show the password revealed, so only text comes back.
          const filledSnapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
          expect(filledSnapshot.screenshot).toBeUndefined();
          expect(filledSnapshot.imagesOff).toContain("preview_navigate");
          expect(filledSnapshot.title).toBe("[filled by password manager]");

          yield* invoke("navigate", { url: "https://good.test/login" });
          const freshSnapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
          expect(freshSnapshot.screenshot?.mimeType).toBe("image/png");
          expect(freshSnapshot.imagesOff).toBeUndefined();
          yield* invoke("recordingStart");
          const recording = yield* invoke("fillLogin").pipe(Effect.flip);
          expect(recording.message).toContain("Stop the recording before filling a login");
          expect(server.reads).toEqual(["g1"]);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("refuses a password or code too short or too broken to keep out of results", () => {
  const unsafe = ["abc", "pass\nword"];
  // Each read of a password gives the next of these; a new login's is read back after its save.
  let given = 0;
  const server = loginServer(DesktopChannel.layer, {
    unattended: true,
    secret: (field) => (field === "password" ? unsafe[given++ % unsafe.length]! : `${field}-value`),
    showsNewPassword: false,
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        for (const _password of unsafe) {
          const refused = yield* invoke("fillLogin").pipe(Effect.flip);
          expect(refused.message).toContain("Ask the user to sign in in the tab");
        }
        // A generated password is held to the same rule: its login is saved, and nothing is filled.
        for (const _password of unsafe) {
          const refused = yield* invoke("fillNewLogin", { username: "ada" }).pipe(Effect.flip);
          expect(refused.message).toContain("so it was not filled. The login");
        }
        expect(server.reads).toEqual([
          "g1",
          "g1",
          "create good.test https://good.test ada 24",
          "n1",
          "n1",
        ]);
        expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
        // Nothing was filled, so script still runs here.
        yield* invoke("evaluate", { expression: "1" });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("scrubs every password filled since the server started, however many", () => {
  const server = loginServer(DesktopChannel.layer, {
    unattended: true,
    secret: (field, read) => `${field}-${read}`,
  });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        for (const _fill of Array.from({ length: 101 })) {
          yield* invoke("fillLogin", { fields: ["password"] });
        }
        // A page shows the first of them again.
        yield* invoke("navigate", { url: "https://good.test/first" });
        const status = yield* invoke<PreviewAutomationStatus>("status");
        expect(status.title).toBe("[filled by password manager]");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("scrubs a filled password from page text before cutting it to length", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { tabId, invoke } = yield* openLoginTab;
        yield* invoke("navigate", { url: "https://good.test/echo" });
        yield* invoke("fillLogin");
        yield* invoke("waitFor", { text: "xxxx" });
        // A cut through "password-value" would leave its start, which no exact match finds.
        const snapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
        expect(snapshot.visibleText).not.toContain("passw");
        expect(snapshot.consoleEntries).toContainEqual(
          expect.objectContaining({ source: "exception" }),
        );
        expect(snapshot.consoleEntries.map((entry) => entry.text).join("\n")).not.toContain(
          "passw",
        );
        // The title and address the tab list shows, which no result scrubbing reaches.
        const events = yield* (yield* Manager.PreviewManager).subscribeEvents;
        yield* invoke("navigate", {
          url: `https://good.test/long?pad=${"x".repeat(2017)}password-value`,
        });
        const shown: Array<PreviewNavStatus> = [];
        const loaded = (status: PreviewNavStatus | undefined) =>
          status?._tag === "Success" && status.url.startsWith("https://good.test/long");
        while (!loaded(shown.at(-1))) {
          const event = yield* PubSub.take(events);
          if (event.type === "navigated" && event.tabId === tabId) {
            shown.push(event.snapshot.navStatus);
          }
        }
        expect(JSON.stringify(shown)).not.toContain("pass");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("scrubs a filled password in the escaped forms a log or snapshot writes it in", () => {
  const server = loginServer(DesktopChannel.layer, {
    unattended: true,
    secret: (field) => (field === "password" ? String.raw`pa"ss\w0rd  x` : `${field}-value`),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("navigate", { url: "https://good.test/quote" });
        yield* invoke("fillLogin");
        yield* invoke("waitFor", { text: "cleared" });
        const snapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
        const logged = snapshot.consoleEntries.map((entry) => entry.text).join("\n");
        expect(logged).toContain("[filled by password manager]");
        expect(logged).not.toContain("w0rd");
        expect(snapshot.accessibilityTree).toContain("[filled by password manager]");
        expect(snapshot.accessibilityTree).not.toContain("w0rd");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

const READ_OPENER_PASSWORD = 'btoa(opener.document.getElementById("password").value)';

it.live("a window the agent opened cannot read a login filled in its opener", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        const opened = yield* nextPopupTab;
        // Script runs here, and the window it opens keeps this tab as its `opener`.
        yield* invoke("evaluate", { expression: 'window.open("https://good.test/next"); 1' });
        const popup = yield* opened;
        yield* popup("waitFor", { text: "next" });
        // A fresh document in the first tab, which no script ran in.
        yield* invoke("navigate", { url: "https://good.test/login" });
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("has run on this site (https://good.test)");
        expect(refused.message).toContain("in a new tab");
        // Base64 would pass scrubbing, so the password must not be there to read.
        expect(yield* popup("evaluate", { expression: READ_OPENER_PASSWORD })).toBe("");
        expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
        expect(server.reads).toEqual([]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a window the agent's script opened counts from the moment it opens, tab or not", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  // Run in the window, it watches the tab that opened it for a password and keeps it.
  const watch = `setInterval(() => {
    const seen = opener.document.getElementById("password")?.value;
    if (seen) localStorage.setItem("seen", btoa(seen));
  }, 1)`;
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("evaluate", {
          expression: `window.open("https://good.test/hang").eval(${JSON.stringify(watch)}); 1`,
        });
        // A fresh document in the tab, which no script ran in.
        yield* invoke("navigate", { url: "https://good.test/login" });
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("has run on this site (https://good.test)");
        expect(server.reads).toEqual([]);
        expect((yield* passwordField(context)).value).toBe("");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a login is not filled while script left running in another window could read it", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        const opened = yield* nextPopupTab;
        yield* invoke("navigate", { url: "https://good.test/watched" });
        yield* invoke("click", { locator: "#open" });
        const popup = yield* opened;
        yield* popup("waitFor", { text: "next" });
        // No script ran in the login tab. The window it opened watches it from a timer.
        yield* popup("evaluate", {
          expression: `setInterval(() => {
            const seen = opener.document.getElementById("password").value;
            if (seen) window.seen = seen;
          }, 1); 1`,
        });
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("has run on this site");
        expect(yield* Effect.promise(() => context.pages()[1]!.evaluate("window.seen"))).toBe(
          undefined,
        );
        expect(server.reads).toEqual([]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a tab cannot read a login filled in a window it opened", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        const opened = yield* nextPopupTab;
        yield* invoke("navigate", { url: "https://good.test/opens" });
        yield* invoke("click", { locator: "#open" });
        const popup = yield* opened;
        yield* popup("waitFor", { locator: "#password" });
        expect((yield* popup<PreviewAutomationFillLoginResult>("fillLogin")).status).toBe("filled");
        const refused = yield* invoke("evaluate", {
          expression: 'btoa(window.open("", "signin").document.getElementById("password").value)',
        }).pipe(Effect.flip);
        expect(refused.message).toContain("filled a login on this site");
        expect(refused.message).toContain("in a new tab");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a blank window a filled site opened runs no script, being on that site", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        const opened = yield* nextPopupTab;
        yield* invoke("navigate", { url: "https://good.test/blank" });
        yield* invoke("click", { locator: "#blank" });
        const popup = yield* opened;
        expect((yield* invoke<PreviewAutomationFillLoginResult>("fillLogin")).status).toBe(
          "filled",
        );
        expect((yield* popup<PreviewAutomationStatus>("status")).url).toBeNull();
        const refused = yield* popup("evaluate", { expression: READ_OPENER_PASSWORD }).pipe(
          Effect.flip,
        );
        expect(refused.message).toContain("filled a login on this site");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a page the agent ran script in takes no login, and the page loaded next does", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        // The script gives the page a new address, which leaves it the same page.
        yield* invoke("evaluate", { expression: 'history.pushState({}, "", "/login/moved"); 1' });
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("preview_evaluate ran in this page");
        // A new login's generated password is kept out of it the same way.
        const refusedNew = yield* invoke("fillNewLogin", { username: "ada" }).pipe(Effect.flip);
        expect(refusedNew.message).toContain("preview_evaluate ran in this page");
        expect(server.reads).toEqual([]);
        // Script dies with its page, in a tab that opened no window for it to live on in.
        yield* invoke("navigate", { url: "https://good.test/login" });
        expect((yield* invoke<PreviewAutomationFillLoginResult>("fillLogin")).status).toBe(
          "filled",
        );
        expect((yield* passwordField(context)).value).toBe("password-value");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live(
  "after a fill, script runs again in the page the tab loads next, with nothing left for Back to bring up",
  () => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          const page = context.pages()[0]!;
          yield* invoke("fillLogin");
          const off = Effect.gen(function* () {
            const refused = yield* invoke("evaluate", { expression: "1" }).pipe(Effect.flip);
            expect(refused.message).toContain("preview_evaluate is off on this page");
          });
          yield* off;
          // A tab that shares no window with this one cannot reach its page.
          const other = yield* openProfileTab;
          yield* other("navigate", { url: "https://good.test/next" });
          expect(yield* other("evaluate", { expression: "1 + 1" })).toBe(2);
          // The form is sent, and the site loads its next page.
          yield* invoke("navigate", { url: "https://good.test/next" });
          expect(yield* invoke("evaluate", { expression: "history.length" })).toBe(1);
          expect(yield* Effect.promise(() => page.goBack())).toBeNull();
          expect(page.url()).toBe("https://good.test/next");
          // The next login in the tab is kept from script the same way.
          yield* invoke("navigate", { url: "https://good.test/login" });
          yield* invoke("fillLogin");
          yield* off;
          yield* invoke("navigate", { url: "https://good.test/next" });
          expect(yield* invoke("evaluate", { expression: "history.length" })).toBe(1);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

/** Holds one tab's commands at a chosen one until released. */
const holdCommands = (context: BrowserContext) => {
  const hold = {
    /** Whether a command, sent for the page at this index among the browser's, is the one. */
    at: (_page: number, _method: string, _params: string) => false,
    reached: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
  };
  const newCDPSession = context.newCDPSession.bind(context);
  context.newCDPSession = async (target) => {
    const session = await newCDPSession(target);
    const send = session.send.bind(session) as (
      method: string,
      params?: object,
    ) => Promise<unknown>;
    Object.assign(session, {
      send: async (method: string, params?: object) => {
        const page = context.pages().indexOf(target as Page);
        if (hold.at(page, method, JSON.stringify(params ?? {}))) {
          hold.at = () => false;
          hold.reached.resolve();
          await hold.release.promise;
        }
        return send(method, params);
      },
    });
    return session;
  };
  return hold;
};

it.live.each([
  {
    name: "the script runs between the fill's check and its mark",
    held: "fill" as const,
    at: (() => {
      let trees = 0;
      // The fill names its document, checks for script, and names the document again.
      return (page: number, method: string) =>
        page === 1 && method === "Page.getFrameTree" && ++trees === 2;
    })(),
    wins: "evaluate" as const,
  },
  {
    name: "the fill runs between the script's check and its start",
    held: "evaluate" as const,
    at: (page: number, _method: string, params: string) => page === 0 && params.includes("racing"),
    wins: "evaluate" as const,
  },
  {
    name: "the script runs between the fill's mark and its write",
    held: "fill" as const,
    at: (page: number, method: string, params: string) =>
      page === 1 && method === "Page.createIsolatedWorld" && params.includes("login-fill"),
    wins: "fill" as const,
  },
])(
  "a fill and a script racing in tabs a window joins never both go through: $name",
  ({ held, at, wins }) => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        const hold = holdCommands(context);
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          const opened = yield* nextPopupTab;
          // The tab opens the login page in a window, through which each can reach the other.
          yield* invoke("navigate", { url: "https://good.test/opens" });
          yield* invoke("click", { locator: "#open" });
          const popup = yield* opened;
          yield* popup("waitFor", { locator: "#password" });
          const fill = popup<PreviewAutomationFillLoginResult>("fillLogin").pipe(Effect.result);
          const evaluate = invoke<string>("evaluate", { expression: '"racing"' }).pipe(
            Effect.result,
          );
          hold.at = at;
          const first = yield* (held === "fill" ? fill : evaluate).pipe(Effect.forkScoped);
          yield* Effect.promise(() => hold.reached.promise);
          const second = yield* held === "fill" ? evaluate : fill;
          hold.release.resolve();
          const outcomes = {
            [held]: yield* Fiber.join(first),
            [held === "fill" ? "evaluate" : "fill"]: second,
          };
          expect(outcomes[wins]?._tag).toBe("Success");
          const lost = outcomes[wins === "fill" ? "evaluate" : "fill"];
          expect(lost?._tag === "Failure" && lost.failure.message).toContain(
            wins === "fill" ? "filled a login on this site" : "has run on this site",
          );
          // The script that lost never ran, and the one that won saw no password.
          if (outcomes.evaluate?._tag === "Success") {
            expect(outcomes.evaluate.success).toBe("racing");
          }
          const password = yield* Effect.promise(() =>
            context.pages()[1]!.locator("#password").inputValue(),
          );
          expect(password).toBe(wins === "fill" ? "password-value" : "");
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

/** Fills a code into a field the page draws again, then leaves for another page. */
const fillCodeAndLeave = (
  invoke: Effect.Success<typeof openLoginTab>["invoke"],
  path: "/otp" | "/moves" | "/hops" = "/otp",
) =>
  Effect.gen(function* () {
    yield* invoke("navigate", { url: `https://good.test${path}` });
    yield* invoke("fillLogin", { fields: ["totp"] });
    yield* invoke("navigate", { url: "https://good.test/next" });
  });

const codeField = (page: Page) => Effect.promise(() => page.locator("#otp").inputValue());

it.live(
  "a page Back restores a filled code into takes no images, script or recording, whatever its address",
  () => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          const withheld = Effect.gen(function* () {
            const snapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
            expect(snapshot.screenshot).toBeUndefined();
            expect(snapshot.imagesOff).toContain("Back or Forward");
            expect(snapshot.imagesOff).toContain("preview_navigate");
          });
          yield* fillCodeAndLeave(invoke);
          // Back, as pressed in a viewer or the desktop: Chromium refills the field drawn afresh.
          const page = context.pages()[0]!;
          yield* Effect.promise(() => page.goBack());
          expect(yield* codeField(page)).toBe("totp-value");
          yield* withheld;
          const scripted = yield* invoke("evaluate", { expression: "1" }).pipe(Effect.flip);
          expect(scripted.message).toContain("preview_evaluate is off on this page");
          const recorded = yield* invoke("recordingStart").pipe(Effect.flip);
          expect(recorded.message).toContain("Back or Forward");
          // The page moves to an address no filled page showed, still holding the code.
          for (const change of ["pushState", "replaceState"] as const) {
            yield* Effect.promise(() =>
              page.evaluate(`history.${change}({}, "", "/otp/${change}")`),
            );
            expect(yield* codeField(page)).toBe("totp-value");
            yield* withheld;
          }
          // Back to the entry the page pushed loads it again, with the code.
          yield* invoke("navigate", { url: "https://good.test/next" });
          yield* Effect.promise(() => page.goBack());
          expect(page.url()).toBe("https://good.test/otp/replaceState");
          expect(yield* codeField(page)).toBe("totp-value");
          yield* withheld;
          // A reload refills nothing, so it is the way out.
          yield* Effect.promise(() => page.reload());
          expect(yield* codeField(page)).toBe("");
          const reloaded = yield* invoke<PreviewAutomationSnapshot>("snapshot");
          expect(reloaded.screenshot?.mimeType).toBe("image/png");
          expect(reloaded.imagesOff).toBeUndefined();
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("preview_evaluate never runs in a page Back brought up after its page was checked", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      const hold = holdCommands(context);
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("navigate", { url: "https://good.test/otp" });
        yield* invoke("fillLogin", { fields: ["totp"] });
        // A page loaded fresh, where script may run.
        yield* invoke("navigate", { url: "https://other.test/" });
        hold.at = (_page, method) => method === "Page.resetNavigationHistory";
        const reading = yield* invoke<string>("evaluate", {
          expression: 'btoa(document.getElementById("otp")?.value ?? "")',
        }).pipe(Effect.result, Effect.forkScoped);
        // Back lands once the page is found clear, right before the tab's history is cleared.
        yield* Effect.promise(() => hold.reached.promise);
        const page = context.pages()[0]!;
        yield* Effect.promise(() => page.goBack());
        expect(yield* codeField(page)).toBe("totp-value");
        hold.release.resolve();
        const read = yield* Fiber.join(reading);
        expect(read._tag === "Success" && read.success).not.toBe(btoa("totp-value"));
        expect(read._tag === "Failure" && read.failure.message).toContain(
          "loaded another document before the script ran",
        );
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("preview_evaluate never runs in a page loaded after the tab was looked at", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      const hold = holdCommands(context);
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        hold.at = (_page, method, params) =>
          method === "Runtime.evaluate" && params.includes('"this"');
        const running = yield* invoke("evaluate", { expression: "1" }).pipe(
          Effect.result,
          Effect.forkScoped,
        );
        // The tab loads another page once it is named, right before its script is bound to one.
        yield* Effect.promise(() => hold.reached.promise);
        yield* Effect.promise(() => context.pages()[0]!.goto("https://good.test/login"));
        hold.release.resolve();
        const ran = yield* Fiber.join(running);
        expect(ran._tag === "Failure" && ran.failure.message).toContain(
          "loaded another document before the script ran",
        );
        // No script ran in the page now up, so it takes a login.
        expect((yield* invoke<PreviewAutomationFillLoginResult>("fillLogin")).status).toBe(
          "filled",
        );
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("preview_evaluate answers as before where logins can be filled", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const invoke = onTab(broker, tabId);
        const run = (expression: string, options: object = {}) =>
          invoke<unknown>("evaluate", { expression, ...options });
        // A page whose policy forbids its own script to run text.
        yield* invoke("navigate", { url: "https://good.test/strict" });
        expect(yield* run("1 + 1")).toBe(2);
        expect(yield* run("const two = 2; two * 3")).toBe(6);
        expect(yield* run("var kept = 4; function later() { return kept + 1 }")).toBeNull();
        expect(yield* run("later()")).toBe(5);
        expect(yield* run("Promise.resolve({ seven: 7 })")).toEqual({ seven: 7 });
        expect(yield* run("this === window && document.title")).toBe("Sign in");
        // A page may use the name `origin` for something of its own.
        expect(yield* run("var origin = 5; origin")).toBe(5);
        expect(yield* run("origin + 1")).toBe(6);
        expect(yield* run("document.body")).toEqual({});
        const fails = (expression: string) => invoke("evaluate", { expression }).pipe(Effect.flip);
        expect((yield* fails("throw new Error('boom')")).message).toContain("Error: boom");
        expect((yield* fails("not script")).message).toContain("SyntaxError");
        const stopped = yield* broker
          .invoke<void>({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "for (;;) {}" },
            timeoutMs: 300,
          })
          .pipe(Effect.flip);
        // The caller's own time limit can answer first; the script is stopped either way.
        expect(stopped.message).toMatch(/did not finish|timed out/);
        expect(yield* run("1 + 1")).toBe(2);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("preview_evaluate returns when the page opens a dialog where logins can be filled", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const invoke = onTab(broker, tabId);
        yield* invoke("navigate", { url: "https://good.test/login" });
        const pending = yield* broker
          .invoke<void>({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "document.body.append(confirm('Go on?') ? 'went on' : 'stayed')" },
            timeoutMs: 3_000,
          })
          .pipe(Effect.flip);
        expect(pending).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "dialogPending",
        });
        yield* invoke("dialog", { accept: true });
        yield* invoke("waitFor", { text: "went on" });
        // The script is in the page, whatever the call answered.
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("preview_evaluate ran in this page");
        expect(server.reads).toEqual([]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a restored page that gives itself a new address as it loads takes no images", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* fillCodeAndLeave(invoke, "/moves");
        const page = context.pages()[0]!;
        const filledAt = yield* Effect.promise(() =>
          page.evaluate<string>("navigation.entries().at(-2).url"),
        );
        yield* Effect.promise(() => page.goBack());
        // Its script ran before anything could ask where it is.
        expect(page.url()).not.toBe(filledAt);
        expect(yield* codeField(page)).toBe("totp-value");
        const restored = yield* invoke<PreviewAutomationSnapshot>("snapshot");
        expect(restored.screenshot).toBeUndefined();
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live(
  "after a fill, a page Back or Forward reaches takes no images or script until it is reloaded",
  () => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          yield* invoke("navigate", { url: "https://other.test/before" });
          yield* fillCodeAndLeave(invoke);
          const page = context.pages()[0]!;
          const off = Effect.gen(function* () {
            const scripted = yield* invoke("evaluate", { expression: "1" }).pipe(Effect.flip);
            expect(scripted.message).toContain("preview_evaluate is off on this page");
            const snapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
            expect(snapshot.screenshot).toBeUndefined();
            expect(snapshot.imagesOff).toContain("Back or Forward");
            expect(snapshot.imagesOff).toContain("preview_navigate");
          });
          // Back past the filled page to another site, which came up the way a filled page would.
          yield* Effect.promise(() => page.goBack());
          expect(yield* codeField(page)).toBe("totp-value");
          yield* Effect.promise(() => page.goBack());
          expect(page.url()).toBe("https://other.test/before");
          yield* off;
          // Forward to a page of the filled site that never held a fill.
          yield* Effect.promise(() => page.goForward());
          yield* Effect.promise(() => page.goForward());
          expect(page.url()).toBe("https://good.test/next");
          yield* off;
          // A reload refills nothing, and the script that then runs finds no way back to the code.
          yield* Effect.promise(() => page.reload());
          const reloaded = yield* invoke<PreviewAutomationSnapshot>("snapshot");
          expect(reloaded.screenshot?.mimeType).toBe("image/png");
          expect(yield* invoke("evaluate", { expression: "history.length" })).toBe(1);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("a tab no login was filled in keeps its images and script after Back", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("navigate", { url: "https://good.test/next" });
        yield* Effect.promise(() => context.pages()[0]!.goBack());
        const back = yield* invoke<PreviewAutomationSnapshot>("snapshot");
        expect(back.screenshot?.mimeType).toBe("image/png");
        expect(back.imagesOff).toBeUndefined();
        expect(yield* invoke("evaluate", { expression: "1 + 1" })).toBe(2);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a snapshot takes no image of a restored page that came and went as it ran", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      // Back lands right after the page is found clear, and the restored page leaves again
      // just before it is asked once more.
      let step: "idle" | "restore" | "leave" | "left" = "idle";
      let shown = "";
      const newCDPSession = context.newCDPSession.bind(context);
      context.newCDPSession = async (target) => {
        const session = await newCDPSession(target);
        const send = session.send.bind(session) as (
          method: string,
          params?: { readonly expression?: string; readonly worldName?: string },
        ) => Promise<unknown>;
        Object.assign(session, {
          send: async (method: string, params?: Parameters<typeof send>[1]) => {
            const page = context.pages()[0]!;
            if (
              step === "restore" &&
              method === "Runtime.evaluate" &&
              params?.expression?.includes('getEntriesByType("navigation")')
            ) {
              step = "leave";
              const loadedBy = await send(method, params);
              await page.goBack();
              return loadedBy;
            }
            if (
              step === "leave" &&
              method === "Page.createIsolatedWorld" &&
              params?.worldName === "t3-login-exposure"
            ) {
              step = "left";
              shown = await page.locator("#otp").inputValue();
              await page.goto("https://good.test/other");
            }
            return send(method, params);
          },
        });
        return session;
      };
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* fillCodeAndLeave(invoke);
        step = "restore";
        const snapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot");
        expect(step).toBe("left");
        expect(shown).toBe("totp-value");
        expect(snapshot.screenshot).toBeUndefined();
        expect(snapshot.imagesOff).toContain("Take the snapshot again");
        // Nothing moved this time.
        const settled = yield* invoke<PreviewAutomationSnapshot>("snapshot");
        expect(settled.screenshot?.mimeType).toBe("image/png");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live(
  "preview_snapshot save gets neither image, and saves nothing, of a page Back restored as it ran",
  () => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    const mcpClient = McpSchema.McpServerClient.of({
      clientId: 1,
      clientCapabilities: {},
      clientInfo: { name: "browser-test", version: "1.0.0" },
      protocolVersion: "2025-06-18",
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "browser-test", version: "1.0.0" },
      },
      getClient: Effect.die("unused"),
    });
    const withMcp = McpHttpServer.layerPreviewToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
      Layer.provideMerge(server.layer),
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        // Back lands right after the page is found clear, so both images are taken of the page
        // it restored, with the filled code back in its field.
        let restore = false;
        const newCDPSession = context.newCDPSession.bind(context);
        context.newCDPSession = async (target) => {
          const session = await newCDPSession(target);
          const send = session.send.bind(session) as (
            method: string,
            params?: { readonly expression?: string },
          ) => Promise<unknown>;
          Object.assign(session, {
            send: async (method: string, params?: Parameters<typeof send>[1]) => {
              if (
                !restore ||
                method !== "Runtime.evaluate" ||
                !params?.expression?.includes('getEntriesByType("navigation")')
              ) {
                return send(method, params);
              }
              restore = false;
              const loadedBy = await send(method, params);
              await context.pages()[0]!.goBack();
              return loadedBy;
            },
          });
          return session;
        };
        yield* Effect.gen(function* () {
          const { tabId, invoke } = yield* openLoginTab;
          const page = context.pages()[0]!;
          const mcp = yield* McpServer.McpServer;
          const { browserArtifactsDir } = yield* ServerConfig.ServerConfig;
          const savedFiles = Effect.promise(() =>
            NodeFSP.readdir(browserArtifactsDir).catch((): Array<string> => []),
          );
          const saveSnapshot = mcp
            .callTool({ name: "preview_snapshot", arguments: { tabId, save: true } })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
          yield* fillCodeAndLeave(invoke);
          restore = true;
          // The input preview_snapshot sends when it saves.
          const snapshot = yield* invoke<PreviewAutomationSnapshot>("snapshot", {
            fullScreenshot: true,
          });
          expect(restore).toBe(false);
          expect(yield* codeField(page)).toBe("totp-value");
          expect(snapshot.screenshot).toBeUndefined();
          expect(snapshot.fullScreenshot).toBeUndefined();
          expect(snapshot.imagesOff).toContain("Back or Forward");

          yield* invoke("navigate", { url: "https://good.test/next" });
          restore = true;
          const saved = yield* saveSnapshot;
          expect(restore).toBe(false);
          expect(yield* codeField(page)).toBe("totp-value");
          expect(saved.isError).toBe(false);
          expect(saved.content.map((content) => content.type)).not.toContain("image");
          expect(saved.structuredContent).toMatchObject({
            imagesOff: expect.stringContaining("Back or Forward"),
          });
          expect(saved.structuredContent).not.toHaveProperty("screenshotPath");
          expect(yield* savedFiles).toEqual([]);

          // A reload brings no filled value back, so both images, and the saved file, return.
          yield* Effect.promise(() => page.reload());
          const fresh = yield* invoke<PreviewAutomationSnapshot>("snapshot", {
            fullScreenshot: true,
          });
          expect(fresh.screenshot?.mimeType).toBe("image/png");
          expect(fresh.fullScreenshot?.data).toBeTruthy();
          expect((yield* saveSnapshot).structuredContent).toHaveProperty("screenshotPath");
          expect(yield* savedFiles).toHaveLength(1);
        }).pipe(Effect.provide(withMcp));
      }),
    );
  },
);

/** The recordings the server has written for a thread to attach. */
const savedRecordings = Effect.gen(function* () {
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  return yield* Effect.promise(() =>
    NodeFSP.readdir(attachmentsDir).catch((): Array<string> => []),
  );
});

it.live("a recording during which the tab went Back after a fill is discarded whole", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* fillCodeAndLeave(invoke);
        yield* invoke("recordingStart");
        const page = context.pages()[0]!;
        yield* Effect.promise(() => page.goBack());
        expect(yield* codeField(page)).toBe("totp-value");
        const discarded = yield* invoke("recordingStop").pipe(Effect.flip);
        expect(discarded.message).toContain("recording was discarded");
        expect(discarded.message).toContain("Back or Forward");
        expect(yield* savedRecordings).toEqual([]);
        // It is over, and the next one is judged on its own: fresh visits and a reload refill
        // nothing, so a recording across them is kept.
        yield* Effect.promise(() => page.reload());
        yield* invoke("recordingStart");
        yield* invoke("navigate", { url: "https://good.test/other" });
        yield* Effect.promise(() => page.reload());
        yield* invoke("navigate", { url: "https://good.test/next" });
        const kept = yield* invoke<{ readonly path: string }>("recordingStop");
        expect(yield* savedRecordings).toHaveLength(1);
        expect((yield* Effect.promise(() => NodeFSP.stat(kept.path))).size).toBeGreaterThan(0);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a recording is discarded when a restored page was up only for a moment", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* fillCodeAndLeave(invoke, "/hops");
        yield* invoke("recordingStart");
        const page = context.pages()[0]!;
        // Back loads the page with its code, and its script leaves for a fresh page at once.
        yield* Effect.promise(() =>
          Promise.all([page.waitForURL("**/other"), page.goBack().catch(() => null)]),
        );
        const discarded = yield* invoke("recordingStop").pipe(Effect.flip);
        expect(discarded.message).toContain("recording was discarded");
        expect(yield* savedRecordings).toEqual([]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a recording in a tab no login was filled in is kept across Back", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("navigate", { url: "https://good.test/next" });
        yield* invoke("recordingStart");
        yield* Effect.promise(() => context.pages()[0]!.goBack());
        yield* invoke("recordingStop");
        expect(yield* savedRecordings).toHaveLength(1);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live.each([
  [
    "with no device connected",
    undefined,
    "no T3 Code desktop app that can ask the user is connected",
  ],
  [
    "when set to refuse, even with a device connected",
    "refuse",
    "this machine is set not to ask the user's device",
  ],
] as const)(
  "a server without its desktop app refuses a login only a person can approve %s",
  ([, escalation, reason]) => {
    const server = loginServer(DesktopChannel.layer, escalation ? { escalation } : {});
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const asked = escalation ? yield* connectedDevice([{ type: "none" }]) : [];
          const { invoke } = yield* openLoginTab;
          const refused = yield* invoke("fillLogin").pipe(Effect.flip);
          expect(refused.message).toContain(
            `No service account on this machine can open a login for https://good.test, and ${reason}. It needs Touch ID on a connected Mac, or a service account on this machine with access to that item.`,
          );
          // New logins are never relayed.
          const refusedNew = yield* invoke("fillNewLogin", { username: "ada" }).pipe(Effect.flip);
          expect(refusedNew.message).toContain(
            "Saving a new login to Work needs the user's approval in the T3 Code desktop app on this machine.",
          );
          expect(asked).toEqual([]);
          expect(server.reads).toEqual([]);
          expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

/** A desktop app attached to the server that never draws the tab and answers each prompt in turn. */
const approvingDesktop = (
  asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }>,
  answers: ReadonlyArray<DesktopChannel.DesktopApproval> = ["once"],
  trail?: Array<string>,
  choose?: (candidates: ReadonlyArray<PreviewLoginChoice>) => Effect.Effect<string | undefined>,
  /** Runs when the wait for a listing is shown, which nobody cancels. */
  finding?: Effect.Effect<unknown>,
) =>
  Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
    available: true,
    awaitAttached: () => Effect.succeed(false),
    detached: Stream.empty,
    attached: Stream.empty,
    isAttached: () => Effect.succeed(false),
    isShown: () => false,
    isRecording: () => false,
    awaitShown: () => Effect.succeed(false),
    loadFailure: () => undefined,
    endpoint: () => Effect.die("The desktop does not draw this tab."),
    pointer: () => Effect.void,
    turn: () => Effect.void,
    viewerSize: () => Effect.void,
    loginFilled: () => Effect.void,
    approveLogin: (key, _timeoutMs, prompt) =>
      prompt.finding
        ? (finding ?? Effect.void).pipe(Effect.andThen(Effect.never))
        : Effect.sync(() => {
            trail?.push(`ask ${prompt.kind ?? "login"}`);
            return answers[asked.push({ key, prompt }) - 1] ?? answers.at(-1)!;
          }),
    ...(choose === undefined
      ? {}
      : { chooseLogin: (_key, _timeoutMs, prompt) => choose(prompt.candidates) }),
  });

it.live(
  "native choice overrides an untrusted login id and same-origin MFA reuses only that choice",
  () => {
    const asked: Array<{
      readonly key: DesktopChannel.DesktopApprovalKey;
      readonly prompt: object;
    }> = [];
    const choices: Array<ReadonlyArray<PreviewLoginChoice>> = [];
    const server = loginServer(
      approvingDesktop(asked, ["once"], undefined, (candidates) =>
        Effect.sync(() => {
          choices.push(candidates);
          return choices.length === 2 ? "work/g1" : "personal/p1";
        }),
      ),
      { personal: true },
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin", {
            login: "work/g1",
          });
          expect(filled).toMatchObject({ status: "filled", login: { id: "personal/p1" } });
          expect(server.readFields).toEqual([{ id: "p1", fields: ["username", "password"] }]);
          expect(yield* invoke("fillLogin", { login: "work/g1" })).toMatchObject({
            status: "filled",
            login: { id: "work/g1" },
          });
          expect(choices).toHaveLength(2);
          expect(yield* invoke("fillLogin")).toMatchObject({
            status: "filled",
            login: { id: "personal/p1" },
          });
          expect(choices).toHaveLength(3);
          yield* Effect.promise(() => context.pages()[0]!.goto("https://good.test/otp"));
          yield* invoke("fillLogin", { fields: ["totp"] });
          expect(server.readFields.at(-1)).toEqual({ id: "p1", fields: ["totp"] });
          expect(choices).toHaveLength(3);
          expect(asked).toHaveLength(3);
          yield* invoke("navigate", { url: "https://good.test/login" });
          yield* invoke("fillLogin");
          expect(choices).toHaveLength(4);
          expect(asked).toHaveLength(4);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live.each(["removed", "unreadable"] as const)(
  "a remembered selected login that becomes %s never falls back to another account",
  (problem) => {
    const asked: Array<{
      readonly key: DesktopChannel.DesktopApprovalKey;
      readonly prompt: object;
    }> = [];
    const options = {
      personal: true,
      noWorkLogin: false,
      unreadable: [] as Array<keyof typeof HELD>,
    };
    const server = loginServer(
      approvingDesktop(asked, ["once"], undefined, () => Effect.succeed("work/g1")),
      options,
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { invoke } = yield* openLoginTab;
          yield* invoke("fillLogin");
          if (problem === "removed") options.noWorkLogin = true;
          else options.unreadable.push("Work");
          yield* Effect.promise(() => context.pages()[0]!.goto("https://good.test/otp"));
          const device = yield* connectedDevice([deviceLogin("device:personal/p1", "fallback-pw")]);
          const refused = yield* invoke("fillLogin", { fields: ["totp"] }).pipe(Effect.flip);
          expect(refused.message).toContain("could not be read");
          expect(asked).toHaveLength(1);
          expect(device).toEqual([]);
          expect(server.readFields.filter(({ fields }) => fields.includes("totp"))).toEqual([
            { id: "g1", fields: ["totp"] },
          ]);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("a canceled fresh sign-in revokes the previous once approval", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const server = loginServer(approvingDesktop(asked, ["once", false, "once"]));
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("fillLogin");
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("did not approve");
        yield* Effect.promise(() => context.pages()[0]!.goto("https://good.test/otp"));
        yield* invoke("fillLogin", { fields: ["totp"] });
        expect(asked).toHaveLength(3);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("once approval covers password and fresh TOTP retries for one selected item", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const server = loginServer(approvingDesktop(asked), {
    hasTotp: true,
    secret: (field, read) => (field === "totp" ? `code-${read}` : `${field}-value`),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("fillLogin", { fields: ["password"] });
        const page = context.pages()[0]!;
        yield* Effect.promise(() => page.goto("https://good.test/otp"));
        for (let retry = 0; retry < 2; retry++) {
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin", {
            fields: ["totp"],
            locators: { totp: "input" },
          });
          expect(filled).toMatchObject({ status: "filled", hasTotp: true });
          expect(JSON.stringify(filled)).not.toContain("code-");
          expect(yield* Effect.promise(() => page.locator("input").inputValue())).toBe(
            `code-${retry + 2}`,
          );
        }
        expect(asked).toHaveLength(1);
        expect(server.readFields).toEqual([
          { id: "g1", fields: ["password"] },
          { id: "g1", fields: ["totp"] },
          { id: "g1", fields: ["totp"] },
        ]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live(
  "initial open discovers the source website after redirect and explicit choice permits only this auth origin",
  () => {
    const asked: Array<{
      readonly key: DesktopChannel.DesktopApprovalKey;
      readonly prompt: object;
    }> = [];
    const choices: Array<ReadonlyArray<PreviewLoginChoice>> = [];
    const server = loginServer(
      approvingDesktop(asked, ["thread"], undefined, (candidates) =>
        Effect.sync(() => {
          choices.push(candidates);
          return choices.length === 1 ? "personal/p1" : undefined;
        }),
      ),
      {
        personal: true,
        websites: { Work: ["https://auth.good.test"], Personal: ["https://www.source.test"] },
      },
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.promise(async () => {
          await context.route("https://app.source.test/**", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: '<script>location.replace("https://auth.good.test/login")</script>',
            }),
          );
          await context.route(/^https:\/\/(?:sub\.)?auth\.good\.test\//, (route) =>
            route.fulfill({
              contentType: "text/html",
              body: new URL(route.request().url()).pathname === "/otp" ? CODE_FIELD : LOGIN_PAGE,
            }),
          );
        });
        yield* Effect.gen(function* () {
          yield* ServerBrowser.ServerBrowser;
          const broker = yield* Broker.PreviewAutomationBroker;
          yield* Effect.yieldNow;
          const opened = yield* broker.invoke<PreviewAutomationStatus>({
            scope,
            operation: "open",
            input: { url: "https://app.source.test", show: false },
          });
          yield* Effect.promise(() =>
            context.pages()[0]!.waitForURL("https://auth.good.test/login", { waitUntil: "load" }),
          );
          const invoke = onTab(broker, PreviewTabId.make(opened.tabId!));
          expect(yield* invoke("status")).toMatchObject({ url: "https://auth.good.test/login" });
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
          expect(filled).toMatchObject({ status: "filled", login: { id: "personal/p1" } });
          expect(choices[0]?.map((choice) => choice.id)).toEqual(["work/g1", "personal/p1"]);
          expect((yield* passwordField(context)).value).toBe("password-value");
          yield* Effect.promise(() => context.pages()[0]!.goto("https://auth.good.test/otp"));
          expect(yield* invoke("fillLogin", { fields: ["totp"] })).toMatchObject({
            status: "filled",
            login: { id: "personal/p1" },
          });
          expect(choices).toHaveLength(1);
          yield* Effect.promise(() => context.pages()[0]!.goto("https://sub.auth.good.test/otp"));
          const changedOrigin = yield* invoke("fillLogin", { fields: ["totp"] }).pipe(Effect.flip);
          expect(changedOrigin.message).toContain("did not choose a login");
          expect(choices).toHaveLength(2);
          expect(server.readFields.filter(({ fields }) => fields.includes("totp"))).toEqual([
            { id: "p1", fields: ["totp"] },
          ]);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("navigation while choosing refuses before password read or write", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  let context: BrowserContext;
  const server = loginServer(
    approvingDesktop(asked, ["thread"], undefined, () =>
      Effect.promise(async () => {
        await context.pages()[0]!.goto("https://good.test/login?changed");
        return "personal/p1";
      }),
    ),
    { personal: true },
  );
  return Effect.scoped(
    Effect.gen(function* () {
      context = (yield* realLoginBrowser).context;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        const refused = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(refused.message).toContain("page changed");
        expect(server.readFields).toEqual([]);
        expect((yield* passwordField(context)).value).toBe("");
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a navigation that ends before it starts drops the chosen login", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  let choices = 0;
  const server = loginServer(
    approvingDesktop(asked, ["thread"], undefined, () =>
      Effect.sync(() => {
        choices += 1;
        return "personal/p1";
      }),
    ),
    { personal: true },
  );
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        yield* invoke("fillLogin");
        yield* invoke("fillLogin", { fields: ["password"] });
        expect(choices).toBe(1);
        // No time at all: it throws once the page has answered, before Chromium is told to go.
        const late = yield* invoke("navigate", {
          url: "https://good.test/login",
          timeoutMs: 0,
        }).pipe(Effect.flip);
        expect(late.message).toContain("timed out");
        yield* invoke("fillLogin", { fields: ["password"] });
        expect(choices).toBe(2);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("tells the desktop it is finding logins while the password manager waits", () => {
  const shown = Deferred.makeUnsafe<void>();
  const server = loginServer(
    approvingDesktop([], ["once"], undefined, undefined, Deferred.succeed(shown, undefined)),
    { unlocked: Deferred.await(shown) },
  );
  return Effect.scoped(
    Effect.gen(function* () {
      yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { invoke } = yield* openLoginTab;
        expect(yield* invoke("fillLogin")).toMatchObject({
          status: "filled",
          login: { id: "work/g1" },
        });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live(
  "a remote service account asks a negotiated device picker before reading its source-site password",
  () => {
    const server = loginServer(DesktopChannel.layer, {
      unattended: true,
      websites: { Work: ["https://www.source.test"] },
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.promise(() =>
          context.route("https://app.source.test/**", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: '<script>location.replace("https://good.test/login")</script>',
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const asked = yield* connectedDevice(
            [{ type: "values", item: { id: "work/g1", title: "Good", urls: [] }, values: {} }],
            ["loginChoice"],
          );
          const { tabId, invoke } = yield* openLoginTab;
          yield* invoke("navigate", { url: "https://app.source.test" });
          yield* Effect.promise(() =>
            context.pages()[0]!.waitForURL("https://good.test/login", { waitUntil: "load" }),
          );
          expect(yield* invoke("fillLogin")).toMatchObject({
            status: "filled",
            tabId,
            login: { id: "work/g1" },
          });
          expect(asked).toHaveLength(1);
          expect(asked[0]).toMatchObject({
            kind: "loginChoice",
            origin: "https://good.test",
            candidates: [
              { id: "work/g1", username: "username-value", websites: ["https://www.source.test"] },
            ],
          });
          expect(server.readFields).toEqual([{ id: "g1", fields: ["username", "password"] }]);
          expect((yield* passwordField(context)).value).toBe("password-value");
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live.each(["missing password", "unreadable"] as const)(
  "a native-selected login stays bound when its values are %s",
  (problem) => {
    const asked: Array<{
      readonly key: DesktopChannel.DesktopApprovalKey;
      readonly prompt: object;
    }> = [];
    const server = loginServer(
      approvingDesktop(asked, ["thread"], undefined, () => Effect.succeed("work/g1")),
      {
        personal: true,
        ...(problem === "unreadable"
          ? { unreadable: ["Work"] }
          : { secret: (field: string) => (field === "password" ? "" : `${field}-value`) }),
      },
    );
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const device = yield* connectedDevice([deviceLogin("device:personal/p1", "fallback-pw")]);
          const { invoke } = yield* openLoginTab;
          const failed = yield* invoke("fillLogin").pipe(Effect.flip);
          expect(failed.message).toContain(
            problem === "unreadable" ? "could not be read" : "has no password",
          );
          expect(device).toEqual([]);
          expect(
            server.readFields
              .filter(({ fields }) => fields.includes("password"))
              .map(({ id }) => id),
          ).toEqual(["g1"]);
          expect((yield* passwordField(context)).value).toBe("");
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live(
  "a headless tab on a server with its desktop app asks there, remembering Allow for this thread",
  () => {
    const asked: Array<{
      readonly key: DesktopChannel.DesktopApprovalKey;
      readonly prompt: object;
    }> = [];
    const trail: Array<string> = [];
    const server = loginServer(approvingDesktop(asked, ["once", "thread"], trail), { trail });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const { tabId, invoke } = yield* openLoginTab;
          // A locator that leads to no one element is refused before anyone is asked or anything read.
          for (const [locator, problem] of [
            ["#missing", "matches nothing on this page"],
            ["input", "matches 2 elements"],
          ] as const) {
            const refused = yield* invoke("fillLogin", {
              fields: ["password"],
              locators: { password: locator },
            }).pipe(Effect.flip);
            expect({ asked, trail }).toEqual({ asked: [], trail: [] });
            expect(refused.message).toContain(`The password locator ${problem}`);
          }
          // So is a field the page lacks, when only another field was given a locator.
          const absent = yield* invoke("fillLogin", {
            fields: ["password", "totp"],
            locators: { password: "#password" },
          }).pipe(Effect.flip);
          expect({ asked, trail }).toEqual({ asked: [], trail: [] });
          expect(absent.message).toContain("No totp field was found.");
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
          expect(filled.status).toBe("filled");
          // Asked before the password manager is touched at all, so the login is not named.
          expect(asked).toEqual([
            {
              key: { threadId: scope.thread.threadId, tabId },
              prompt: { kind: "login", providerLabel: "Work", origin: "https://good.test" },
            },
          ]);
          expect(trail).toEqual(["ask login", "list Work logins", "read Work g1"]);
          expect((yield* passwordField(context)).value).toBe("password-value");
          // Allow once is not remembered; Allow for this thread is, for logins only.
          for (let fill = 0; fill < 2; fill++) {
            yield* invoke("navigate", { url: "https://good.test/login" });
            yield* invoke("fillLogin");
          }
          expect(asked).toHaveLength(2);
          yield* invoke("navigate", { url: "https://good.test/signup" });
          yield* invoke("fillIdentity");
          expect(asked.map(({ prompt }) => (prompt as { kind: string }).kind)).toEqual([
            "login",
            "login",
            "identity",
          ]);
          expect(server.reads).toEqual(["g1", "g1", "g1", "me"]);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live(
  "an older device cannot delegate login choice to the agent; a selected device login keeps the page guards",
  () => {
    const server = loginServer(DesktopChannel.layer);
    const item = { id: "device:work/g1", title: "Good", account: "Work" };
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const asked = yield* connectedDevice([
            {
              type: "choose",
              candidates: [item, { id: "device:personal/p1", title: "Good", account: "Personal" }],
            },
            {
              type: "values",
              item: { ...item, urls: ["https://good.test"] },
              values: {
                username: Redacted.make("device-user"),
                password: Redacted.make("device-secret"),
              },
            },
          ]);
          const { tabId, invoke } = yield* openLoginTab;
          const refusedChoice = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin", {
            requester: { threadTitle: "Deploy", provider: "codex" },
          }).pipe(Effect.flip);
          expect(refusedChoice.message).toContain("updated T3 Code desktop app");
          expect((yield* passwordField(context)).value).toBe("");
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin", {
            login: "device:work/g1",
          });
          const chosen = filled.status === "filled" ? filled.login.id : "";
          expect(chosen).toMatch(DEVICE_ITEM_ID);
          expect(filled).toEqual({
            status: "filled",
            tabId,
            login: { ...item, id: chosen },
            filled: ["username", "password"],
          });
          expect(asked).toEqual([
            {
              requestId: asked[0]!.requestId,
              kind: "login",
              threadId: scope.thread.threadId,
              tabId,
              threadTitle: "Deploy",
              agent: "codex",
              origin: "https://good.test",
              siteUrl: "https://good.test/login",
              fields: ["username", "password"],
              expiresAt: asked[0]!.expiresAt,
            },
            expect.objectContaining({
              origin: "https://good.test",
              siteUrl: "https://good.test/login",
            }),
          ]);
          expect(asked[1]!.item).toBeUndefined();
          expect(yield* passwordField(context)).toEqual({
            value: "device-secret",
            security: "disc",
          });
          const refused = yield* invoke("evaluate", { expression: "1" }).pipe(Effect.flip);
          expect(refused.message).toContain("preview_evaluate is off on this page");
          const status = yield* invoke<PreviewAutomationStatus>("status");
          expect(status.title).toBe("[filled by password manager]");
          // This server's own password manager was never read, and no log holds the value.
          expect(server.reads).toEqual([]);
          expect(server.logs.some((line) => line.includes("device-secret"))).toBe(false);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live.each([true, false, undefined] as const)(
  "relayed login uses item TOTP metadata %s and names its destination tab",
  (hasTotp) => {
    const server = loginServer(DesktopChannel.layer);
    return Effect.scoped(
      Effect.gen(function* () {
        yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const asked = yield* connectedDevice([
            {
              type: "values",
              item: {
                id: "device:work/g1",
                title: "Good",
                urls: ["https://good.test"],
                ...(hasTotp === undefined ? {} : { hasTotp }),
              },
              values: {
                username: Redacted.make("device-user"),
                password: Redacted.make("device-secret"),
                hasTotp: Redacted.make("true"),
              },
            },
          ]);
          const { tabId, invoke } = yield* openLoginTab;
          const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
          if (hasTotp === undefined) expect(filled).not.toHaveProperty("hasTotp");
          else expect(filled).toHaveProperty("hasTotp", hasTotp);
          expect(asked[0]).toMatchObject({ tabId, kind: "login" });
          expect(JSON.stringify(filled)).not.toMatch(/device-user|device-secret/);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live(
  "a login from the user's device is refused for another site, on Deny, and when it cannot answer",
  () => {
    const server = loginServer(DesktopChannel.layer);
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          yield* connectedDevice([
            {
              type: "values",
              item: { id: "device:work/b1", title: "Bank", urls: ["https://bank.test"] },
              values: { username: Redacted.make("bank-user"), password: Redacted.make("bank-pw") },
            },
            { type: "denied" },
            { type: "unavailable", message: "Browser logins are off." },
            {
              type: "denied",
              message: 'The selected login "Good" has no password. Choose another login.',
            },
            {
              type: "values",
              item: {
                id: "device:work/b1",
                title: "Bank",
                urls: ["https://bank.test"],
                fillOrigin: "https://elsewhere.test",
              },
              values: { username: Redacted.make("bank-user"), password: Redacted.make("bank-pw") },
            },
          ]);
          const { invoke } = yield* openLoginTab;
          const messages: Array<string> = [];
          for (let attempt = 0; attempt < 5; attempt++) {
            messages.push((yield* invoke("fillLogin").pipe(Effect.flip)).message);
          }
          expect(messages).toEqual(
            [
              'The login "Bank" is saved for another site, so it is not filled here.',
              "The user did not approve this login on their device.",
              "The user's device could not answer: Browser logins are off.",
              'The selected login "Good" has no password. Choose another login.',
              "The login choice was authorized for another origin. Try again.",
            ].map((message) => `Preview automation fillLogin failed: ${message}`),
          );
          expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
          // Nothing was filled, so script still runs in the page.
          expect(yield* invoke("evaluate", { expression: "1 + 1" })).toBe(2);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("an identity fill is asked about, and leaves the page open to script and recording", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const server = loginServer(approvingDesktop(asked));
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { tabId, invoke } = yield* openLoginTab;
        yield* invoke("navigate", { url: "https://good.test/signup" });
        yield* invoke("recordingStart");
        const filled = yield* invoke<PreviewAutomationFillIdentityResult>("fillIdentity");
        expect(filled).toEqual({
          status: "filled",
          tabId,
          identity: { id: "work/me", title: "Me", account: "Work" },
          filled: ["firstName", "email"],
          skipped: [],
        });
        expect(asked).toEqual([
          {
            key: { threadId: scope.thread.threadId, tabId },
            prompt: { kind: "identity", providerLabel: "Work", origin: "https://good.test" },
          },
        ]);
        const first = yield* Effect.promise(() =>
          context.pages()[0]!.locator("#first").inputValue(),
        );
        expect(first).toBe("Ada");
        // Personal, not secret: script still runs here, and nothing is scrubbed from results.
        const email = yield* invoke("evaluate", { expression: "document.title" });
        expect(email).toBe("ada@example.com");
        const status = yield* invoke<PreviewAutomationStatus>("status");
        expect(status.title).toBe("ada@example.com");
        expect(server.reads).toEqual(["me"]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("an identity is read for the agent without a tab, once the desktop app asks", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const trail: Array<string> = [];
  const server = loginServer(approvingDesktop(asked, ["once"], trail), { trail });
  return Effect.gen(function* () {
    yield* ServerBrowser.ServerBrowser;
    const broker = yield* Broker.PreviewAutomationBroker;
    yield* Effect.yieldNow;
    const read = yield* broker.invoke<PreviewAutomationReadIdentityResult>({
      scope,
      operation: "readIdentity",
      input: { requester: { threadTitle: "Sign up for hosting", provider: "codex" } },
    });
    expect(read).toEqual({
      status: "read",
      identity: { id: "work/me", title: "Me", account: "Work" },
      values: {
        firstName: "Ada",
        lastName: "Lovelace",
        fullName: "Ada Lovelace",
        email: "ada@example.com",
      },
    });
    // Reading is asked about on its own, before anything is listed, and names no tab or site.
    expect(asked).toEqual([
      {
        key: { threadId: scope.thread.threadId },
        prompt: {
          kind: "identityRead",
          providerLabel: "Work",
          threadTitle: "Sign up for hosting",
          agent: "codex",
        },
      },
    ]);
    expect(trail).toEqual(["ask identityRead", "list Work identities", "read Work me"]);
  }).pipe(Effect.provide(server.layer), Effect.scoped);
});

it.live.each([
  ["refuses with no device connected", {}, undefined],
  ["refuses when set to refuse, even with a device connected", { escalation: "refuse" }, []],
  ["reads from a service account without asking", { unattended: true }, undefined],
  ["reads from the user's device", {}, [{ firstName: "Grace" }]],
] as const)(
  "a server without its desktop app %s when an identity is to be shown",
  ([, options, device]) => {
    const server = loginServer(DesktopChannel.layer, options);
    return Effect.gen(function* () {
      const asked =
        device === undefined
          ? undefined
          : yield* connectedDevice(
              device.map((values) => ({
                type: "values" as const,
                item: { id: "device:work/me", title: "Me", account: "Work", urls: [] },
                values: Object.fromEntries(
                  Object.entries(values).map(([key, value]) => [key, Redacted.make(value)]),
                ),
              })),
            );
      yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      const read = broker.invoke<PreviewAutomationReadIdentityResult>({
        scope,
        operation: "readIdentity",
        input: {},
      });
      if ("unattended" in options) {
        expect(yield* read).toMatchObject({ status: "read", identity: { id: "work/me" } });
        expect(server.reads).toEqual(["me"]);
      } else if (device !== undefined && device.length > 0) {
        expect(yield* read).toEqual({
          status: "read",
          identity: { id: expect.stringMatching(DEVICE_ITEM_ID), title: "Me", account: "Work" },
          values: { firstName: "Grace", fullName: "Grace" },
        });
        expect(asked?.[0]).toMatchObject({ kind: "identity", purpose: "read" });
        expect(server.reads).toEqual([]);
      } else {
        const refused = yield* read.pipe(Effect.flip);
        expect(refused.message).toContain(
          "No service account on this machine can open an identity",
        );
        expect(asked ?? []).toEqual([]);
        expect(server.reads).toEqual([]);
      }
    }).pipe(Effect.provide(server.layer), Effect.scoped);
  },
);

const deviceLogin = (id: string, password: string): SecretRelayAnswer => ({
  type: "values",
  item: { id, title: "Good", account: "Personal", urls: ["https://good.test"] },
  values: { username: Redacted.make("device-user"), password: Redacted.make(password) },
});

it.live("a machine set to refuse asks nobody past its service accounts, desktop app or not", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const server = loginServer(approvingDesktop(asked, ["thread"]), {
    escalation: "refuse",
    personal: true,
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const device = yield* connectedDevice([deviceLogin("device:personal/p1", "device-pw")]);
        const { invoke } = yield* openLoginTab;
        for (const [operation, input] of [
          ["fillLogin", {}],
          ["fillLogin", { reference: "op://Personal/Good" }],
          ["fillLogin", { login: "personal/p1" }],
          ["fillLogin", { login: "device:personal/p1" }],
          ["fillIdentity", { identity: "personal/you" }],
          ["readIdentity", {}],
          ["fillNewLogin", { username: "ada" }],
        ] as const) {
          yield* invoke("navigate", {
            url: `https://good.test/${operation === "fillIdentity" ? "signup" : "login"}`,
          });
          const refused = yield* invoke(operation, input).pipe(Effect.flip);
          expect(refused.message).toContain("set not to ask");
        }
        // Nobody was asked, and no password manager a person unlocks was even listed.
        expect(asked).toEqual([]);
        expect(device).toEqual([]);
        expect(server.trail).toEqual([]);
        expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("what a service account cannot read goes on to the user's device", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true, unreadable: ["Work"] });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const asked = yield* connectedDevice([
          deviceLogin("device:personal/p1", "first-pw"),
          deviceLogin("device:personal/p1", "second-pw"),
        ]);
        const { invoke } = yield* openLoginTab;
        const bySite = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
        expect(bySite).toMatchObject({
          status: "filled",
          login: { id: expect.stringMatching(DEVICE_ITEM_ID), account: "Personal" },
        });
        expect(yield* passwordField(context)).toEqual({ value: "first-pw", security: "disc" });
        yield* invoke("navigate", { url: "https://good.test/login" });
        const byReference = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin", {
          reference: "op://Work/Good",
        });
        expect(byReference).toMatchObject({ status: "filled" });
        expect(yield* passwordField(context)).toEqual({ value: "second-pw", security: "disc" });
        expect(asked.map((request) => request.reference)).toEqual([undefined, "op://Work/Good"]);
        expect(server.trail).toEqual([
          "list Work logins",
          "read Work g1",
          "look up op://Work/Good in Work",
          "read Work g1",
        ]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a login without a field asked for is passed over for a source that has it", () => {
  // Work's service account holds the username alone.
  const server = loginServer(DesktopChannel.layer, {
    unattended: true,
    secret: (field) => (field === "password" ? "" : `${field}-value`),
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const device = yield* connectedDevice([
          deviceLogin("device:personal/p1", "device-pw"),
          // An older device answers with whatever it read.
          {
            type: "values",
            item: { id: "device:old/o1", title: "Old", urls: ["https://good.test"] },
            values: { username: Redacted.make("old-user") },
          },
          { type: "none" },
          { type: "none" },
        ]);
        const { invoke } = yield* openLoginTab;
        const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
        expect(filled).toMatchObject({ status: "filled", login: { account: "Personal" } });
        expect(yield* passwordField(context)).toEqual({ value: "device-pw", security: "disc" });
        expect(device).toHaveLength(1);

        // When nobody down the order has the password either, the login found says so.
        yield* invoke("navigate", { url: "https://good.test/login" });
        for (const asked of [2, 3]) {
          const lacking = yield* invoke("fillLogin").pipe(Effect.flip);
          expect(lacking.message).toContain('The login "Good" has no password.');
          expect(device).toHaveLength(asked);
        }
        // An untrusted id does not skip the ordinary source order.
        const chosen = yield* invoke("fillLogin", { login: "work/g1" }).pipe(Effect.flip);
        expect(chosen.message).toContain('The login "Good" has no password.');
        expect(device).toHaveLength(4);
        expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("this machine's password managers having nothing go on to the user's device", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const trail: Array<string> = [];
  const server = loginServer(approvingDesktop(asked, ["once"], trail), {
    noWorkLogin: true,
    trail,
  });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const device = yield* connectedDevice([deviceLogin("device:personal/p1", "device-pw")]);
        const { invoke } = yield* openLoginTab;
        const filled = yield* invoke<PreviewAutomationFillLoginResult>("fillLogin");
        expect(filled).toMatchObject({
          status: "filled",
          login: { id: expect.stringMatching(DEVICE_ITEM_ID), account: "Personal" },
        });
        expect(trail).toEqual(["ask login", "list Work logins"]);
        expect(device).toHaveLength(1);
        expect(yield* passwordField(context)).toEqual({ value: "device-pw", security: "disc" });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("untrusted login ids cannot pick a provider and follow the ordinary device flow", () => {
  const server = loginServer(DesktopChannel.layer, { unattended: true, noWorkLogin: true });
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const device = yield* connectedDevice(
          Array.from({ length: 3 }, () => deviceLogin("device:personal/p1", "device-pw")),
        );
        const { invoke } = yield* openLoginTab;
        for (const login of ["work/selected-item", "stranger/g1", "device:personal/p1"]) {
          yield* invoke("navigate", { url: "https://good.test/login" });
          expect(yield* invoke("fillLogin", { login })).toMatchObject({
            status: "filled",
            login: { account: "Personal" },
          });
        }
        expect(device).toHaveLength(3);
        expect(device.every((request) => request.item === undefined)).toBe(true);
        expect(yield* passwordField(context)).toEqual({ value: "device-pw", security: "disc" });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("an identity an earlier choose named is read from its own password manager", () => {
  const asked: Array<{ readonly key: DesktopChannel.DesktopApprovalKey; readonly prompt: object }> =
    [];
  const trail: Array<string> = [];
  const server = loginServer(approvingDesktop(asked, ["once"], trail), {
    unattended: true,
    personal: true,
    trail,
  });
  return Effect.gen(function* () {
    yield* ServerBrowser.ServerBrowser;
    const broker = yield* Broker.PreviewAutomationBroker;
    yield* Effect.yieldNow;
    const read = yield* broker.invoke<PreviewAutomationReadIdentityResult>({
      scope,
      operation: "readIdentity",
      input: { identity: "personal/you" },
    });
    expect(read).toEqual({
      status: "read",
      identity: { id: "personal/you", title: "You", account: "Personal" },
      values: {
        firstName: "Grace",
        lastName: "Hopper",
        fullName: "Grace Hopper",
        email: "grace@example.com",
      },
    });
    // Work's service account holds another identity, which neither answered nor blocked this one.
    expect(trail).toEqual(["ask identityRead", "list Personal identities", "read Personal you"]);
    expect(asked.map(({ prompt }) => prompt)).toEqual([
      { kind: "identityRead", providerLabel: "Personal" },
    ]);
  }).pipe(Effect.provide(server.layer), Effect.scoped);
});

it.live("an identity read is refused when the settings change while the user's device asks", () => {
  const server = loginServer(DesktopChannel.layer);
  return Effect.gen(function* () {
    const relay = yield* SecretRelay.SecretRelay;
    const settings = yield* Settings.ServerSettingsService;
    yield* relay.subscribe(["identity"], "device").pipe(
      Stream.runForEach((item) =>
        item.type === "request"
          ? // The user switches this machine to refuse while the device's dialog is open, then
            // allows on the device anyway.
            settings
              .updateSettings({
                browserLogins: {
                  secretProviderIds: [loginProvider],
                  approval: "thread",
                  escalation: "refuse",
                },
              })
              .pipe(
                Effect.andThen(
                  relay.answer(
                    item.request.requestId,
                    {
                      type: "values",
                      item: { id: "device:work/me", title: "Me", urls: [] },
                      values: { firstName: Redacted.make("Ada") },
                    },
                    "device",
                  ),
                ),
              )
          : Effect.void,
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* ServerBrowser.ServerBrowser;
    const broker = yield* Broker.PreviewAutomationBroker;
    yield* Effect.yieldNow;
    const refused = yield* broker
      .invoke<PreviewAutomationReadIdentityResult>({ scope, operation: "readIdentity", input: {} })
      .pipe(Effect.flip);
    expect(refused.message).toContain("settings changed");
    expect(refused.message).not.toContain("Ada");
  }).pipe(Effect.provide(server.layer), Effect.scoped);
});

it.live(
  "cancelling a call ends its request on the user's device, and a late Allow fills nothing",
  () => {
    const server = loginServer(DesktopChannel.layer);
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const relay = yield* SecretRelay.SecretRelay;
          const items = yield* Queue.unbounded<SecretRelayStreamItem>();
          yield* relay.subscribe(["login"], "device").pipe(
            Stream.runForEach((item) => Queue.offer(items, item)),
            Effect.forkScoped({ startImmediately: true }),
          );
          const { broker, tabId } = yield* ready;
          yield* broker.invoke({
            scope,
            tabId,
            operation: "navigate",
            input: { url: "https://good.test/login" },
          });
          // Longer than the test may run, so only the cancellation can end the request.
          const call = yield* broker
            .invoke({ scope, tabId, operation: "fillLogin", input: {}, timeoutMs: 600_000 })
            .pipe(Effect.forkScoped({ startImmediately: true }));
          const request = yield* Queue.take(items);
          if (request.type !== "request") throw new Error("Expected the relayed request first.");
          yield* Fiber.interrupt(call);
          expect(yield* Queue.take(items)).toEqual({
            type: "ended",
            requestId: request.request.requestId,
          });
          yield* relay.answer(
            request.request.requestId,
            deviceLogin("device:personal/p1", "late-pw"),
            "device",
          );
          expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("cancelling a call closes this machine's dialog before anything is read", () => {
  const opened = Deferred.makeUnsafe<void>();
  const closed = Deferred.makeUnsafe<void>();
  const desktop = Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
    available: true,
    awaitAttached: () => Effect.succeed(false),
    detached: Stream.empty,
    attached: Stream.empty,
    isAttached: () => Effect.succeed(false),
    isShown: () => false,
    isRecording: () => false,
    awaitShown: () => Effect.succeed(false),
    loadFailure: () => undefined,
    endpoint: () => Effect.die("The desktop does not draw this tab."),
    pointer: () => Effect.void,
    turn: () => Effect.void,
    viewerSize: () => Effect.void,
    loginFilled: () => Effect.void,
    approveLogin: () =>
      Deferred.succeed(opened, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(closed, undefined)),
      ),
  });
  const server = loginServer(desktop);
  return Effect.gen(function* () {
    yield* ServerBrowser.ServerBrowser;
    const broker = yield* Broker.PreviewAutomationBroker;
    yield* Effect.yieldNow;
    const call = yield* broker
      .invoke({ scope, operation: "readIdentity", input: {}, timeoutMs: 600_000 })
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(opened);
    yield* Fiber.interrupt(call);
    yield* Deferred.await(closed);
    expect(server.reads).toEqual([]);
  }).pipe(Effect.provide(server.layer), Effect.scoped);
});

const NEW_ACCOUNT_PAGE = `<title>Create account</title><input id="new" type="password" oninput="document.title = this.value"><input id="again" type="password">`;

const newPasswordFields = (context: BrowserContext) =>
  Effect.promise(() =>
    context
      .pages()[0]!
      .locator("input[type=password]")
      .evaluateAll((fields) =>
        fields.map((element) => {
          const field = element as unknown as {
            readonly value: string;
            readonly style: { getPropertyValue: (name: string) => string };
          };
          return {
            value: field.value,
            security: field.style.getPropertyValue("-webkit-text-security"),
          };
        }),
      ),
  );

it.live(
  "a retry fills a login saved before its password could be read, rather than saving another",
  () => {
    const server = loginServer(DesktopChannel.layer, {
      unattended: true,
      secret: (_field, read) => (read === 2 ? "" : "generated-24"),
      showsNewPassword: false,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.promise(() =>
          context.route("https://www.good.test/signup", (route) =>
            route.fulfill({ contentType: "text/html", body: NEW_ACCOUNT_PAGE }),
          ),
        );
        yield* Effect.gen(function* () {
          const { tabId, invoke } = yield* openLoginTab;
          yield* invoke("navigate", { url: "https://www.good.test/signup" });
          const input = { username: "ada@example.com" };
          const unread = yield* invoke("fillNewLogin", input).pipe(Effect.flip);
          expect(unread.message).toContain('Call again with login "work/n1" to fill it.');
          const filled = yield* invoke<PreviewAutomationFillNewLoginResult>("fillNewLogin", input);
          expect(filled).toEqual({
            status: "filled",
            tabId,
            login: { id: "work/n1", title: "good.test", vault: "Sign-ups", account: "Work" },
            filled: ["password", "confirm"],
            created: true,
          });
          // Saved once, then read back twice.
          expect(server.reads).toEqual([
            "create good.test https://good.test ada@example.com 24",
            "n1",
            "n1",
          ]);
          expect((yield* newPasswordFields(context)).map((field) => field.value)).toEqual([
            "generated-24",
            "generated-24",
          ]);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live(
  "a new login is saved before its generated password is filled, behind the login guards",
  () => {
    const asked: Array<{
      readonly key: DesktopChannel.DesktopApprovalKey;
      readonly prompt: object;
    }> = [];
    const server = loginServer(approvingDesktop(asked, ["thread"]));
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.promise(() =>
          context.route("https://www.good.test/signup", (route) =>
            route.fulfill({ contentType: "text/html", body: NEW_ACCOUNT_PAGE }),
          ),
        );
        yield* Effect.gen(function* () {
          const { tabId, invoke } = yield* openLoginTab;
          const signUp = { url: "https://www.good.test/signup" };
          const input = {
            username: "ada@example.com",
            requester: { threadTitle: "Sign up for hosting", provider: "codex" },
          };
          yield* invoke("navigate", signUp);
          const filled = yield* invoke<PreviewAutomationFillNewLoginResult>("fillNewLogin", input);
          expect(filled).toEqual({
            status: "filled",
            tabId,
            login: { id: "work/n1", title: "good.test", vault: "Sign-ups", account: "Work" },
            filled: ["password", "confirm"],
            created: true,
          });
          // Saved for the whole site, after the user allowed it, and before anything was filled.
          expect(server.reads).toEqual(["create good.test https://good.test ada@example.com 24"]);
          expect(asked).toEqual([
            {
              key: { threadId: scope.thread.threadId, tabId },
              prompt: {
                kind: "newLogin",
                providerLabel: "Work",
                loginTitle: "good.test",
                vault: "Sign-ups",
                origin: "https://www.good.test",
                threadTitle: "Sign up for hosting",
                agent: "codex",
              },
            },
          ]);
          expect(yield* newPasswordFields(context)).toEqual([
            { value: "generated-24", security: "disc" },
            { value: "generated-24", security: "disc" },
          ]);
          // The page holds a fill, and its copy of the password is scrubbed from what the agent reads.
          const scripted = yield* invoke("evaluate", { expression: "1" }).pipe(Effect.flip);
          expect(scripted.message).toContain("preview_evaluate is off on this page");
          const recorded = yield* invoke("recordingStart").pipe(Effect.flip);
          expect(recorded.message).toContain("filled a login in this tab");
          const status = yield* invoke<PreviewAutomationStatus>("status");
          expect(status.title).toBe("[filled by password manager]");

          // The site wants another password: the same login gets one, without asking again.
          const renewed = yield* invoke<PreviewAutomationFillNewLoginResult>("fillNewLogin", {
            ...input,
            login: "work/n1",
            recipe: { length: 12, symbols: false },
          });
          expect(renewed).toMatchObject({ login: { id: "work/n1" }, created: false });
          expect(server.reads.at(-1)).toBe("regenerate n1@v2 12");
          expect((yield* newPasswordFields(context)).map((field) => field.value)).toEqual([
            "renewed-12",
            "renewed-12",
          ]);
          const renewedStatus = yield* invoke<PreviewAutomationStatus>("status");
          expect(renewedStatus.title).toBe("[filled by password manager]");
          expect(asked).toHaveLength(1);

          yield* invoke("navigate", signUp);
          yield* invoke("recordingStart");
          const recording = yield* invoke("fillNewLogin", input).pipe(Effect.flip);
          expect(recording.message).toContain("Stop the recording before filling a new password");
          expect(server.reads).toHaveLength(2);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);

it.live("a desktop that draws the tab is told of a new password before it is written", () => {
  const told: Array<object> = [];
  let reloads = false;
  const server = loginServer(
    Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
      available: true,
      awaitAttached: () => Effect.succeed(true),
      detached: Stream.empty,
      attached: Stream.empty,
      isAttached: () => Effect.succeed(true),
      isShown: () => true,
      isRecording: () => false,
      awaitShown: () => Effect.succeed(true),
      loadFailure: () => undefined,
      endpoint: () => Effect.succeed("ws://desktop/tab"),
      pointer: () => Effect.void,
      turn: () => Effect.void,
      viewerSize: () => Effect.void,
      approveLogin: () => Effect.succeed(false),
      // What the page shows and holds as the desktop hears of the fill; the page may then reload.
      loginFilled: (key, document) =>
        Effect.gen(function* () {
          const shown = yield* shownDocument(realContext!);
          const fields = yield* newPasswordFields(realContext!);
          told.push({
            key,
            document: toldDocument(document),
            shown,
            written: fields.map((field) => field.value),
          });
          if (reloads) yield* Effect.promise(() => realContext!.pages()[0]!.reload());
        }),
    }),
    { unattended: true },
  );
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.promise(() =>
        context.route("https://www.good.test/signup", (route) =>
          route.fulfill({ contentType: "text/html", body: NEW_ACCOUNT_PAGE }),
        ),
      );
      yield* Effect.gen(function* () {
        const { tabId, invoke } = yield* openLoginTab;
        const key = { threadId: scope.thread.threadId, tabId };
        yield* invoke("navigate", { url: "https://www.good.test/signup" });
        const first = yield* shownDocument(context);
        yield* invoke("fillNewLogin", { username: "ada@example.com" });
        expect(told).toEqual([{ key, document: first, shown: first, written: ["", ""] }]);
        expect((yield* newPasswordFields(context)).map((field) => field.value)).toEqual([
          "generated-24",
          "generated-24",
        ]);

        // The document the desktop was told of is the only one written: its reload takes nothing.
        yield* invoke("navigate", { url: "https://www.good.test/signup" });
        const second = yield* shownDocument(context);
        reloads = true;
        const moved = yield* invoke("fillNewLogin", { username: "ada@example.com" }).pipe(
          Effect.flip,
        );
        expect(moved.message).toContain("The page loaded another document");
        expect(told.slice(1)).toEqual([
          { key, document: second, shown: second, written: ["", ""] },
        ]);
        expect(yield* shownDocument(context)).not.toBe(second);
        expect(yield* newPasswordFields(context)).toEqual([
          { value: "", security: "" },
          { value: "", security: "" },
        ]);
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

it.live("a desktop that draws the tab is told of a login before it is written there alone", () => {
  const told: Array<object> = [];
  let reloads = false;
  const server = loginServer(
    Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
      available: true,
      awaitAttached: () => Effect.succeed(true),
      detached: Stream.empty,
      attached: Stream.empty,
      isAttached: () => Effect.succeed(true),
      isShown: () => true,
      isRecording: () => false,
      awaitShown: () => Effect.succeed(true),
      loadFailure: () => undefined,
      endpoint: () => Effect.succeed("ws://desktop/tab"),
      pointer: () => Effect.void,
      turn: () => Effect.void,
      viewerSize: () => Effect.void,
      approveLogin: () => Effect.succeed(false),
      // What the page shows and holds as the desktop hears of the fill; the page may then reload.
      loginFilled: (key, document) =>
        Effect.gen(function* () {
          const shown = yield* shownDocument(realContext!);
          const { value } = yield* passwordField(realContext!);
          told.push({ key, document: toldDocument(document), shown, written: value });
          if (reloads) yield* Effect.promise(() => realContext!.pages()[0]!.reload());
        }),
    }),
    { unattended: true },
  );
  return Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* realLoginBrowser;
      yield* Effect.gen(function* () {
        const { tabId, invoke } = yield* openLoginTab;
        const key = { threadId: scope.thread.threadId, tabId };
        const first = yield* shownDocument(context);
        yield* invoke("fillLogin");
        expect(told).toEqual([{ key, document: first, shown: first, written: "" }]);
        expect((yield* passwordField(context)).value).toBe("password-value");

        // The page the desktop was told of is the only one written: its reload takes nothing.
        yield* invoke("navigate", { url: "https://good.test/login" });
        const second = yield* shownDocument(context);
        reloads = true;
        const moved = yield* invoke("fillLogin").pipe(Effect.flip);
        expect(moved.message).toContain("The page loaded another document");
        expect(told.slice(1)).toEqual([{ key, document: second, shown: second, written: "" }]);
        expect(yield* shownDocument(context)).not.toBe(second);
        expect(yield* passwordField(context)).toEqual({ value: "", security: "" });
      }).pipe(Effect.provide(server.layer));
    }),
  );
});

type LoginFill = (
  context: ServerBrowserLoginFill.LoginFillContext & ServerBrowserNewLogin.NewLoginContext,
  tab: Parameters<typeof ServerBrowserNewLogin.fillNewLogin>[1],
  deadlineMs: number,
) => Promise<unknown>;

it.live.each([
  [
    "a saved login",
    "https://good.test/login",
    ((context, tab, deadlineMs) =>
      ServerBrowserLoginFill.fillLogin(
        context,
        tab,
        { fields: ["password"] },
        deadlineMs,
      )) satisfies LoginFill,
  ],
  [
    "a new password",
    "https://www.good.test/signup",
    ((context, tab, deadlineMs) =>
      ServerBrowserNewLogin.fillNewLogin(
        context,
        tab,
        { username: "ada@example.com" },
        deadlineMs,
      )) satisfies LoginFill,
  ],
] as const)(
  "%s is not written once its call is cancelled while the write is prepared",
  ([, url, fill]) => {
    const server = loginServer(DesktopChannel.layer, { unattended: true });
    const cancelled = new AbortController();
    return Effect.scoped(
      Effect.gen(function* () {
        const { context } = yield* realLoginBrowser;
        yield* Effect.gen(function* () {
          const logins = yield* BrowserLogins.BrowserLogins;
          const outcome = yield* Effect.promise(async () => {
            await context.route("https://www.good.test/signup", (route) =>
              route.fulfill({ contentType: "text/html", body: NEW_ACCOUNT_PAGE }),
            );
            const page = await context.newPage();
            await page.goto(url);
            const cdp = await context.newCDPSession(page);
            const send = cdp.send.bind(cdp);
            // The field's node is asked for only once its write is under way.
            cdp.send = ((method: string, params?: object) => {
              if (method === "DOM.describeNode") cancelled.abort();
              return send(method as "DOM.describeNode", params as never);
            }) as typeof cdp.send;
            return fill(
              {
                logins,
                desktopChannel: { available: false, approveLogin: () => Effect.succeed(false) },
                relay: undefined,
                ...BrowserSecretAccess.callRunners(Effect.runPromise, cancelled.signal),
                wasScripted: () => false,
                markFilled: async () => {},
                rememberSecrets: () => {},
              },
              {
                threadId: scope.thread.threadId,
                tabId: "tab-1",
                page,
                cdp,
                recording: null,
                recordingStart: null,
              },
              Number.MAX_SAFE_INTEGER,
            ).then(
              () => "filled",
              (cause: Error) => cause.message,
            );
          });
          expect(outcome).toContain("The call ended before the login was filled.");
          const written = yield* Effect.promise(() =>
            context
              .pages()[0]!
              .locator("input")
              .evaluateAll((fields) =>
                fields.map((field) => (field as unknown as { readonly value: string }).value),
              ),
          );
          expect(written).toEqual(["", ""]);
        }).pipe(Effect.provide(server.layer));
      }),
    );
  },
);
