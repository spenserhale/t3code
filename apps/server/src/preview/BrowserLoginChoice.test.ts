import { assert, describe, it } from "@effect/vitest";
import type { PreviewLoginChoice } from "@t3tools/contracts/previewLogin";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as BrowserLoginChoice from "./BrowserLoginChoice.ts";
import * as BrowserLogins from "./BrowserLogins.ts";
import type { DesktopLoginPrompt } from "./DesktopBrowserChannel.ts";

const first = { id: "work/first", title: "First", account: "Work", urls: ["https://good.test"] };
const second = {
  ...first,
  id: "work/second",
  title: "Second",
  username: "second@example.com",
};
const source = { ...second, urls: ["https://www.rocketmoney.com"] };
const request = (
  candidates: ReadonlyArray<BrowserLogins.BrowserLoginCandidate> = [first, second],
) => ({
  revision: "revision-1",
  candidates,
  threadId: "thread-1",
  tabId: "tab-1",
  origin: "https://good.test",
  deadline: 60_000,
});

const setup = (
  options: {
    readonly selected?: string | undefined;
    readonly available?: boolean;
    readonly canceledAfter?: Duration.Input;
    readonly afterChoice?: Effect.Effect<void>;
    readonly settingsChanged?: () => boolean;
  } = {},
) => {
  const waits: Array<{ readonly prompt: DesktopLoginPrompt; readonly timeoutMs: number }> = [];
  let open = 0;
  const prompts: Array<ReadonlyArray<PreviewLoginChoice>> = [];
  const services = {
    logins: {
      check: () =>
        Effect.suspend(() =>
          options.settingsChanged?.() === true
            ? Effect.fail(
                new BrowserLogins.BrowserLoginError({
                  reason: "changed",
                  message: "Settings changed",
                }),
              )
            : Effect.void,
        ),
    },
    desktopChannel: {
      available: options.available ?? true,
      approveLogin: (_key: unknown, timeoutMs: number, prompt: DesktopLoginPrompt) =>
        Effect.sync(() => {
          waits.push({ prompt, timeoutMs });
          open += 1;
        }).pipe(
          Effect.andThen(Effect.sleep(options.canceledAfter ?? timeoutMs)),
          Effect.as(false as const),
          Effect.ensuring(
            Effect.sync(() => {
              open -= 1;
            }),
          ),
        ),
      chooseLogin: (
        _key: unknown,
        _timeoutMs: number,
        prompt: { readonly candidates: ReadonlyArray<PreviewLoginChoice> },
      ) =>
        Effect.gen(function* () {
          prompts.push(prompt.candidates);
          if (options.afterChoice) yield* options.afterChoice;
          return options.selected;
        }),
    },
    relay: undefined,
  };
  return { waits, open: () => open, prompts, services };
};

describe("BrowserLoginChoice", () => {
  it.effect("keeps one current-site login automatic without asking", () => {
    const test = setup();
    return Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* BrowserLoginChoice.select(test.services, request([first])),
        first,
      );
      assert.deepStrictEqual(test.prompts, []);
    });
  });

  it.effect("names the listed usernames and returns exactly the user's second login", () => {
    const test = setup({ selected: second.id });
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* BrowserLoginChoice.select(test.services, request()), {
        ...second,
        userChosen: true,
      });
      assert.deepStrictEqual(test.prompts, [
        [
          {
            id: first.id,
            title: first.title,
            account: "Work",
            username: "",
            websites: first.urls,
          },
          {
            id: second.id,
            title: second.title,
            account: "Work",
            username: "second@example.com",
            websites: second.urls,
          },
        ],
      ]);
    });
  });

  it.effect(
    "requires explicit choice for a sole source-site login and binds permission to this origin",
    () => {
      const test = setup({ selected: source.id });
      return Effect.gen(function* () {
        assert.deepStrictEqual(yield* BrowserLoginChoice.select(test.services, request([source])), {
          ...source,
          userChosen: true,
          fillOrigin: "https://good.test",
        });
        assert.lengthOf(test.prompts, 1);
      });
    },
  );

  it.effect.each([undefined, "work/unknown"])(
    "refuses cancelled or unknown choice %s",
    (selected) => {
      const test = setup({ selected });
      return Effect.gen(function* () {
        const error = yield* BrowserLoginChoice.select(test.services, request()).pipe(Effect.flip);
        assert.strictEqual(error.reason, "refused");
      });
    },
  );

  it.effect("refuses expired choice", () => {
    const test = setup({ selected: second.id, afterChoice: TestClock.adjust(60_000) });
    return Effect.gen(function* () {
      const error = yield* BrowserLoginChoice.select(test.services, request()).pipe(Effect.flip);
      assert.strictEqual(error.reason, "refused");
    });
  });

  it.effect("refuses page or settings changes after choice before returning authorization", () => {
    let changed = false;
    const test = setup({
      selected: second.id,
      afterChoice: Effect.sync(() => {
        changed = true;
      }),
    });
    return Effect.gen(function* () {
      const error = yield* BrowserLoginChoice.select(test.services, {
        ...request(),
        checkPage: Effect.suspend(() =>
          changed
            ? Effect.fail(
                new BrowserLogins.BrowserLoginError({ reason: "refused", message: "Page changed" }),
              )
            : Effect.void,
        ),
      }).pipe(Effect.flip);
      assert.strictEqual(error.message, "Page changed");
    });
  });

  it.effect("requires a connected chooser instead of choosing a service-account login", () => {
    const test = setup({ available: false });
    return Effect.gen(function* () {
      const error = yield* BrowserLoginChoice.select(test.services, request()).pipe(Effect.flip);
      assert.include(error.message, "desktop");
      assert.deepStrictEqual(test.prompts, []);
    });
  });

  it.effect("invalidates choice when settings change while the picker is open", () => {
    let changed = false;
    const test = setup({
      selected: second.id,
      settingsChanged: () => changed,
      afterChoice: Effect.sync(() => {
        changed = true;
      }),
    });
    return Effect.gen(function* () {
      const error = yield* BrowserLoginChoice.select(test.services, request()).pipe(Effect.flip);
      assert.strictEqual(error.reason, "changed");
    });
  });

  const finding = {
    threadId: "thread-1",
    origin: "https://good.test",
    deadline: 60_000,
    providerLabel: "Personal, Work",
  };

  it.effect("shows the wait for a slow listing and closes it when the logins arrive", () => {
    const test = setup();
    return Effect.gen(function* () {
      const listing = yield* BrowserLoginChoice.whileFinding(
        test.services,
        finding,
        Effect.sleep("5 seconds").pipe(Effect.as("listed")),
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      assert.lengthOf(test.waits, 1);
      assert.isTrue(test.waits[0]?.prompt.finding);
      assert.strictEqual(test.waits[0]?.prompt.providerLabel, "Personal, Work");
      assert.strictEqual(test.open(), 1);
      yield* TestClock.adjust("4 seconds");
      assert.strictEqual(yield* Fiber.join(listing), "listed");
      assert.strictEqual(test.open(), 0);
    });
  });

  it.effect("shows no wait when the logins are already known", () => {
    const test = setup();
    return Effect.gen(function* () {
      const listed = yield* BrowserLoginChoice.whileFinding(
        test.services,
        finding,
        Effect.succeed("listed"),
      );
      assert.strictEqual(listed, "listed");
      assert.deepStrictEqual(test.waits, []);
    });
  });

  it.effect("stops the listing when the user cancels the wait", () => {
    const test = setup({ canceledAfter: "2 seconds" });
    let stopped = false;
    return Effect.gen(function* () {
      const listing = yield* BrowserLoginChoice.whileFinding(
        test.services,
        finding,
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              stopped = true;
            }),
          ),
        ),
      ).pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("3 seconds");
      const error = yield* Fiber.join(listing);
      assert.strictEqual(error.reason, "refused");
      assert.include(error.message, "canceled");
      assert.isTrue(stopped);
    });
  });
});
