import * as NodeEvents from "node:events";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type { DesktopSecretApproval } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as LoginApprovalDialog from "./LoginApprovalDialog.ts";
import * as SecretCard from "./SecretCard.ts";

class TestPort extends NodeEvents.EventEmitter {
  start = vi.fn();
  close = vi.fn();
  postMessage = vi.fn();
}

vi.mock("electron", () => ({
  MessageChannelMain: class {
    port1 = new TestPort();
    port2 = { peer: this.port1 };
  },
}));

const makeSetup = Effect.fnUntraced(function* (
  customFrontend: DesktopAppSettings.CustomFrontend | null = null,
  response = 0,
) {
  const boxes: Electron.MessageBoxOptions[] = [];
  const shown = yield* Queue.unbounded<{ card: DesktopSecretApproval; port: TestPort }>();
  const mainFrame = {
    postMessage: (_channel: string, card: DesktopSecretApproval, ports: [{ peer: TestPort }]) =>
      Queue.offerUnsafe(shown, { card, port: ports[0].peer }),
  };
  const owner = { webContents: { mainFrame } } as unknown as Electron.BrowserWindow;
  const approvals = yield* LoginApprovalDialog.LoginApprovalDialog.pipe(
    Effect.provide(
      LoginApprovalDialog.layer.pipe(
        Layer.provide(SecretCard.layer),
        Layer.provide(
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            customFrontend,
          }),
        ),
      ),
    ),
    Effect.provideService(ElectronDialog.ElectronDialog, {
      ...ElectronDialog.make,
      showMessageBox: (options) =>
        Effect.sync(() => {
          boxes.push(options);
          return { response, checkboxChecked: false };
        }),
    }),
    Effect.provideService(ElectronWindow.ElectronWindow, {
      create: () => Effect.die("unexpected window creation"),
      main: Effect.succeedSome(owner),
      currentMainOrFirst: Effect.succeedNone,
      focusedMainOrFirst: Effect.succeedNone,
      setMain: () => Effect.void,
      clearMain: () => Effect.void,
      prepareReveal: () => Effect.succeed(false),
      reveal: () => Effect.void,
      sendAll: () => Effect.void,
      destroyAll: Effect.void,
      syncAllAppearance: () => Effect.void,
    }),
  );
  const ask = (cancelled?: AbortSignal, finding = false) =>
    approvals.ask(
      undefined,
      {
        type: "loginApproval",
        threadId: "thread-1",
        requestId: "request-1",
        providerLabel: "Personal",
        origin: "https://example.com",
        timeoutMs: 119_992.40869140625,
        ...(finding ? { finding } : {}),
      },
      cancelled,
    );
  return { ask, shown, boxes };
});
const setup = makeSetup();

it.effect.each(["once", "thread", false, "invalid"] as const)(
  "handles %s on its request port",
  (answer) =>
    Effect.gen(function* () {
      const { ask, shown } = yield* setup;
      const waiting = yield* ask().pipe(Effect.forkChild);
      const { card, port } = yield* Queue.take(shown);
      assert.include(card.detail.join(" "), "same tab and site for five minutes");
      port.emit("message", { data: answer });
      assert.equal(yield* Fiber.join(waiting), answer === "invalid" ? false : answer);
      assert.equal(port.close.mock.calls.length, 1);
    }),
);

it.effect.each(["cancel", "timeout", "disconnect"])(
  "withdraws on %s and ignores late approval",
  (reason) =>
    Effect.gen(function* () {
      const { ask, shown } = yield* setup;
      // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- The server cancels this request independently of its desktop fiber.
      const controller = new AbortController();
      const waiting = yield* ask(controller.signal).pipe(Effect.forkChild);
      const { port } = yield* Queue.take(shown);
      if (reason === "cancel") controller.abort();
      if (reason === "timeout") yield* TestClock.adjust(120_000);
      if (reason === "disconnect") port.emit("close");
      port.emit("message", { data: "thread" });
      assert.equal(yield* Fiber.join(waiting), false);
      assert.deepEqual(port.postMessage.mock.calls, [["closed"]]);
      assert.equal(port.close.mock.calls.length, 1);
    }),
);

it.effect.each([
  [0, false],
  [1, "once"],
  [2, "thread"],
] as const)(
  "asks in a system dialog, never in the window, while a custom frontend is chosen (button %s)",
  ([response, answer]) =>
    Effect.gen(function* () {
      const { ask, shown, boxes } = yield* makeSetup({ directory: "/tmp/frontend" }, response);
      assert.equal(yield* ask(), answer);
      assert.equal(yield* Queue.size(shown), 0);
      assert.equal(boxes.length, 1);
      assert.equal(boxes[0]?.defaultId, 0);
      assert.include(boxes[0]?.detail ?? "", "until the app restarts");
    }),
);

it.effect("tells what a listing waits for, and only Cancel answers it", () =>
  Effect.gen(function* () {
    const { ask, shown } = yield* setup;
    const waiting = yield* ask(undefined, true).pipe(Effect.forkChild);
    const { card, port } = yield* Queue.take(shown);
    assert.strictEqual(card.kind, "finding");
    assert.strictEqual(card.message, "Finding logins for example.com");
    assert.include(card.detail.join(" "), "Personal");
    port.emit("message", { data: false });
    assert.strictEqual(yield* Fiber.join(waiting), false);
  }),
);

it.effect.each([
  ["the card went away", null],
  ["a custom frontend is chosen", { directory: "/tmp/frontend" }],
] as const)("keeps waiting until told to stop when %s", ([, customFrontend]) =>
  Effect.gen(function* () {
    const { ask, shown, boxes } = yield* makeSetup(customFrontend);
    // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- The server cancels this request independently of its desktop fiber.
    const controller = new AbortController();
    const waiting = yield* ask(controller.signal, true).pipe(Effect.forkChild);
    if (customFrontend === null) (yield* Queue.take(shown)).port.emit("close");
    yield* TestClock.adjust(1000);
    assert.isUndefined(waiting.pollUnsafe());
    assert.lengthOf(boxes, 0);
    controller.abort();
    assert.strictEqual(yield* Fiber.join(waiting), false);
  }),
);
