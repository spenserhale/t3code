import { expect, it } from "@effect/vitest";
import type { DesktopSecretApproval } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as LoginChoiceDialog from "./LoginChoiceDialog.ts";
import * as SecretCard from "./SecretCard.ts";

const owner = { id: 1 } as Electron.BrowserWindow;
const prompt = {
  type: "loginApproval" as const,
  threadId: "thread-1",
  requestId: "request-1",
  providerLabel: "Personal",
  origin: "https://app.rocketmoney.com",
  timeoutMs: 60_000,
  candidates: [
    {
      id: "first",
      title: "Rocket Money",
      username: "first@example.com",
      account: "Personal",
      vault: "Private",
      websites: ["https://app.rocketmoney.com/sign-in?from=home", "rocketaccount.com"],
    },
    {
      id: "second",
      title: "Rocket Money",
      username: "second@example.com",
      account: "Family",
      vault: "Shared",
      websites: ["https://app.rocketmoney.com", "https://rocketmoney.com/login"],
    },
    { id: "missing", title: "No username", username: "", websites: [] },
    { id: "unavailable", title: "Unknown username", websites: [] },
  ],
};

const makeSetup = Effect.fnUntraced(function* (
  customFrontend: DesktopAppSettings.CustomFrontend | null,
) {
  const cards = yield* Queue.unbounded<{
    readonly owner: Electron.BrowserWindow;
    readonly card: DesktopSecretApproval;
    readonly cancelled: AbortSignal | undefined;
    readonly answer: (data: unknown) => void;
  }>();
  const shown = yield* Queue.unbounded<{
    readonly options: Electron.MessageBoxOptions;
    readonly owner: Electron.BrowserWindow | undefined;
    readonly answer: (response: number) => void;
  }>();
  let closed = 0;
  let revealed = 0;
  let failed = false;
  const dialogLayer = Layer.succeed(ElectronDialog.ElectronDialog, {
    pickFolder: () => Effect.succeedNone,
    pickFiles: () => Effect.succeed([]),
    showErrorBox: () => Effect.void,
    showMessageBoxSync: () => Effect.die("unused"),
    // Like Electron's, an aborted signal closes an open box as if Cancel were pressed.
    showMessageBox: (options, window) =>
      failed
        ? Effect.die(new Error("Native dialog unavailable"))
        : Effect.callback((resume) => {
            let open = true;
            const answer = (response: number) => {
              if (!open) return;
              open = false;
              resume(Effect.succeed({ response, checkboxChecked: false }));
            };
            options.signal?.addEventListener(
              "abort",
              () => {
                if (!open) return;
                closed += 1;
                answer(options.cancelId ?? 0);
              },
              { once: true },
            );
            Queue.offerUnsafe(shown, { options, owner: window, answer });
          }),
  } satisfies ElectronDialog.ElectronDialog["Service"]);
  const windowLayer = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected window creation"),
    main: Effect.succeedSome(owner),
    currentMainOrFirst: Effect.succeedSome(owner),
    focusedMainOrFirst: Effect.succeedSome(owner),
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () =>
      Effect.sync(() => {
        revealed += 1;
      }),
    sendAll: () => Effect.void,
    destroyAll: Effect.void,
    syncAllAppearance: () => Effect.void,
  });
  const choices = yield* LoginChoiceDialog.LoginChoiceDialog.pipe(
    Effect.provide(
      LoginChoiceDialog.layer.pipe(
        Layer.provide([
          dialogLayer,
          windowLayer,
          Layer.succeed(SecretCard.SecretCard, {
            ask: <A>(
              window: Electron.BrowserWindow,
              card: DesktopSecretApproval,
              { accept, cancelled }: SecretCard.SecretCardOptions<A>,
            ) =>
              Effect.callback<A>((resume) => {
                Queue.offerUnsafe(cards, {
                  owner: window,
                  card,
                  cancelled,
                  answer: (data) => resume(Effect.succeed(accept(data))),
                });
              }),
          }),
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            customFrontend,
          }),
        ]),
      ),
    ),
  );
  return {
    choices,
    cards,
    shown,
    closed: () => closed,
    revealed: () => revealed,
    fail: () => {
      failed = true;
    },
  };
});
/** A custom frontend is loaded, so the system asks. */
const setup = makeSetup({ directory: "/tmp/frontend" });

it.effect("lists the logins on a card and answers with the clicked one", () =>
  Effect.gen(function* () {
    const { choices, cards, shown, revealed } = yield* makeSetup(null);
    const answer = yield* choices
      .choose(undefined, { ...prompt, agent: "Codex", threadTitle: "Budget", machine: "LinkMini" })
      .pipe(Effect.forkScoped);
    const { card, answer: click, ...shownIn } = yield* Queue.take(cards);
    expect(shownIn.owner).toBe(owner);
    expect(revealed()).toBe(1);
    expect(card).toMatchObject({
      kind: "choose",
      threadId: "thread-1",
      threadLabel: "Budget on LinkMini",
      message: "Choose a login for app.rocketmoney.com",
      origin: prompt.origin,
      logins: prompt.candidates,
    });
    expect(card.detail.join(" ")).toContain('Codex in "Budget" on LinkMini');
    click({ login: "second" });
    expect(yield* Fiber.join(answer)).toBe("second");
    expect(yield* Queue.size(shown)).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect.each([false, "once", "second", { login: "elsewhere" }, null])(
  "chooses nothing on a card answered with %j",
  (data) =>
    Effect.gen(function* () {
      const { choices, cards } = yield* makeSetup(null);
      const answer = yield* choices.choose(undefined, prompt).pipe(Effect.forkScoped);
      (yield* Queue.take(cards)).answer(data);
      expect(yield* Fiber.join(answer)).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect("refuses a choice on a card that comes after the call ended", () =>
  Effect.gen(function* () {
    const { choices, cards } = yield* makeSetup(null);
    const answer = yield* choices.choose(undefined, prompt).pipe(Effect.forkScoped);
    const card = yield* Queue.take(cards);
    yield* TestClock.adjust(60_000);
    card.answer({ login: "second" });
    expect(yield* Fiber.join(answer)).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect(
  "asks in a sheet, never on a card, while a custom frontend is chosen, with the destination and distinct rows, then returns the second explicit choice",
  () =>
    Effect.gen(function* () {
      const { choices, cards, shown, revealed } = yield* setup;
      const answer = yield* choices
        .choose(undefined, {
          ...prompt,
          agent: "Codex",
          threadTitle: "Monthly Budget",
          machine: "LinkMini",
        })
        .pipe(Effect.forkScoped);
      const box = yield* Queue.take(shown);
      expect(box.owner).toBe(owner);
      expect(revealed()).toBe(1);
      expect(box.options).toMatchObject({
        message: "Choose a login for https://app.rocketmoney.com",
        buttons: [
          "Cancel",
          "1. Rocket Money: first@example.com",
          "2. Rocket Money: second@example.com",
          "3. No username: No username saved",
          "4. Unknown username: Username unavailable",
        ],
        defaultId: 0,
        cancelId: 0,
      });
      const [requester, first, second] = box.options.detail?.split("\n\n") ?? [];
      expect(requester).toContain("Codex");
      expect(requester).toContain("Monthly Budget");
      expect(requester).toContain("LinkMini");
      expect(first).toContain("https://rocketaccount.com");
      expect(first).not.toContain("from=home");
      expect(second).toContain("Account: Family");
      expect(second).toContain("Vault: Shared");
      expect(second).toContain("https://rocketmoney.com");
      box.answer(2);
      expect(yield* Fiber.join(answer)).toBe("second");
      expect(yield* Queue.size(cards)).toBe(0);
    }).pipe(Effect.scoped),
);

it.effect(
  "returns no selection on Cancel, unknown buttons, cancellation, deadline expiry, and failure",
  () => {
    const cancelled = new AbortController();
    return Effect.gen(function* () {
      const { choices, shown, closed, fail } = yield* setup;
      for (const response of [0, 9]) {
        const answer = yield* choices.choose(undefined, prompt).pipe(Effect.forkScoped);
        const box = yield* Queue.take(shown);
        box.answer(response);
        expect(yield* Fiber.join(answer)).toBeUndefined();
      }
      expect(closed()).toBe(0);
      const aborted = yield* choices
        .choose(undefined, prompt, cancelled.signal)
        .pipe(Effect.forkScoped);
      const box = yield* Queue.take(shown);
      cancelled.abort();
      expect(yield* Fiber.join(aborted)).toBeUndefined();
      expect(closed()).toBe(1);
      box.answer(2);

      const expired = yield* choices
        .choose(undefined, { ...prompt, timeoutMs: 10.75 })
        .pipe(Effect.forkScoped);
      const late = yield* Queue.take(shown);
      yield* TestClock.adjust(11);
      expect(yield* Fiber.join(expired)).toBeUndefined();
      expect(closed()).toBe(2);
      late.answer(2);
      fail();
      expect(yield* Effect.exit(choices.choose(undefined, prompt))).toEqual(
        Exit.succeed(undefined),
      );
    }).pipe(Effect.scoped);
  },
);

it.effect("serializes requests and removes an aborted queued choice without opening it", () => {
  const cancelled = new AbortController();
  return Effect.gen(function* () {
    const { choices, shown } = yield* setup;
    const first = yield* choices.choose(undefined, prompt).pipe(Effect.forkScoped);
    const firstBox = yield* Queue.take(shown);
    const second = yield* choices
      .choose(undefined, prompt, cancelled.signal)
      .pipe(Effect.forkScoped);
    cancelled.abort();
    expect(yield* Fiber.join(second)).toBeUndefined();
    expect(yield* Queue.size(shown)).toBe(0);
    firstBox.answer(1);
    expect(yield* Fiber.join(first)).toBe("first");
  }).pipe(Effect.scoped);
});
