import type { DesktopBrowserCommand } from "@t3tools/contracts/desktopBrowser";
import type { DesktopSecretApprovalAnswer } from "@t3tools/contracts/ipc";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { WebContents } from "electron";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as SecretCard from "./SecretCard.ts";

export type LoginApprovalPrompt = Extract<
  DesktopBrowserCommand,
  { readonly type: "loginApproval" }
>;

/** Allow once, allow for this thread, or false for Deny. */
export type LoginApprovalAnswer = DesktopSecretApprovalAnswer;

export class LoginApprovalDialog extends Context.Service<
  LoginApprovalDialog,
  {
    /**
     * Asks before an agent's tab is filled with a saved login or identity, an identity is shown to
     * the agent, a secret goes to its command, or any of these goes to another machine. Closing the
     * dialog, or `cancelled` aborting, is a Deny. `guest` is absent for a tab the desktop does not
     * show, such as an agent's headless tab, and for a request with no tab.
     */
    readonly ask: (
      guest: WebContents | undefined,
      prompt: LoginApprovalPrompt,
      cancelled?: AbortSignal,
    ) => Effect.Effect<LoginApprovalAnswer>;
  }
>()("@t3tools/desktop/preview/LoginApprovalDialog") {}

type ApprovalKind = NonNullable<LoginApprovalPrompt["kind"]>;

const THREAD_NOTE: Record<ApprovalKind, string> = {
  login: "Allow for this thread lets it fill saved logins until the app restarts.",
  identity: "Allow for this thread lets it fill saved identities until the app restarts.",
  identityRead: "Allow for this thread lets it see saved identities until the app restarts.",
  newLogin:
    "Allow for this thread lets it create logins and fill their passwords until the app restarts.",
  secretReference:
    "Allow for this thread lets it use any saved secret in its commands until the app restarts.",
};

/** A site as people name it; anything but https keeps its scheme, which is worth noticing. */
export const siteName = (origin: string) => origin.replace(/^https:\/\//, "");

const aborted = (signal: AbortSignal | undefined) =>
  signal === undefined
    ? Effect.never
    : Effect.callback<void>((resume) => {
        const stop = () => resume(Effect.void);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        return Effect.sync(() => signal.removeEventListener("abort", stop));
      });

const NATIVE_ANSWERS: ReadonlyArray<LoginApprovalAnswer> = [false, "once", "thread"];

const wording = (prompt: LoginApprovalPrompt, who: string) => {
  const site = prompt.origin ?? "a website";
  const vault = prompt.vault ? ` (${prompt.vault})` : "";
  const from = prompt.providerLabel;
  // A relayed request sends the item to another machine, which fills it or shows it there.
  const to = prompt.machine;
  // Asked before anything is read, the item is named by title only when that was known already.
  const item =
    prompt.loginTitle !== undefined
      ? `"${prompt.loginTitle}"${vault}`
      : prompt.reference !== undefined
        ? prompt.reference
        : undefined;
  switch (prompt.kind ?? "login") {
    case "login":
      return {
        message:
          to === undefined ? `Fill a login from ${from}?` : `Send a login from ${from} to ${to}?`,
        detail: [
          `${who} wants to sign in to ${site}${item === undefined ? "" : ` with ${item}`}.`,
          "The agent will not see the password or code.",
          "Allow once includes the password and saved one-time code for this sign-in in the same tab and site for five minutes.",
        ],
      };
    case "identity":
      return {
        message:
          to === undefined
            ? `Fill an identity from ${from}?`
            : `Send an identity from ${from} to ${to}?`,
        detail: [
          `${who} wants to fill ${item === undefined ? "an identity" : `identity ${item}`} from ${from} into ${site}.`,
          "The agent can read the filled fields.",
        ],
      };
    case "identityRead":
      return {
        message: `Show an identity from ${from} to the agent${to === undefined ? "" : ` on ${to}`}?`,
        detail: [
          `${who} wants to see ${item === undefined ? "an identity" : `identity ${item}`} from ${from}.`,
          "The agent will see your name, birth date, email, phone and address, and so will its model provider.",
        ],
      };
    case "newLogin":
      return {
        message: `Create a new login for ${site} in ${from}${
          prompt.vault ? ` / ${prompt.vault}` : ""
        } and fill its generated password?`,
        detail: [
          `${who} is signing up and wants ${prompt.loginTitle === undefined ? "a login" : `"${prompt.loginTitle}"`} saved with a generated password before the form is sent.`,
          "The agent will not see the password.",
        ],
      };
    case "secretReference":
      return {
        message:
          to === undefined
            ? `Use a secret from ${from} in a command?`
            : `Send a secret from ${from} to ${to}?`,
        detail: [
          `${who} wants to use ${item ?? "a secret"} in a command.`,
          "The agent will not see it. The command gets it as input or in its environment, and its output comes back with it masked.",
        ],
      };
  }
};

const make = Effect.gen(function* () {
  const windows = yield* ElectronWindow.ElectronWindow;
  const cards = yield* SecretCard.SecretCard;
  const settings = yield* DesktopAppSettings.DesktopAppSettings;
  const dialog = yield* ElectronDialog.ElectronDialog;
  return LoginApprovalDialog.of({
    ask: Effect.fn("LoginApprovalDialog.ask")(function* (_guest, prompt, cancelled) {
      const expiresAt = (yield* Clock.currentTimeMillis) + prompt.timeoutMs;
      const owner = Option.getOrUndefined(yield* windows.main);
      if (!owner || cancelled?.aborted || prompt.timeoutMs <= 0) return false;
      const threadLabel = prompt.threadTitle || prompt.threadId;
      const who = `${prompt.agent || "An agent"} in "${threadLabel}"${prompt.machine ? ` on ${prompt.machine}` : ""}`;
      const thread = {
        threadId: prompt.threadId,
        threadLabel: prompt.machine ? `${threadLabel} on ${prompt.machine}` : threadLabel,
      };
      const customFrontend = (yield* settings.get).customFrontend !== null;
      if (prompt.finding) {
        const canceled =
          !customFrontend &&
          (yield* cards.ask(
            owner,
            {
              ...thread,
              kind: "finding",
              message: `Finding logins for ${siteName(prompt.origin ?? "a website")}`,
              detail: [`Your password manager may ask you to approve ${prompt.providerLabel}.`],
            },
            {
              timeoutMs: prompt.timeoutMs,
              cancelled,
              none: false,
              accept: (data) => data === false,
            },
          ));
        // Only Cancel stops the listing. A card that could not show, or went away, is no answer.
        if (!canceled) yield* aborted(cancelled).pipe(Effect.timeoutOption(prompt.timeoutMs));
        return false;
      }
      const card = {
        ...wording(prompt, who),
        ...thread,
        kind: "allow" as const,
        ...(prompt.kind === "secretReference" && prompt.command ? { command: prompt.command } : {}),
        threadNote: THREAD_NOTE[prompt.kind ?? "login"],
      };
      // A custom frontend is code the app did not ship, possibly code an agent is editing, so it is
      // never handed the reply port. The saved choice is set before one loads and cleared after.
      if (customFrontend) {
        const { response } = yield* dialog
          .showMessageBox(
            {
              signal: AbortSignal.any([
                AbortSignal.timeout(Math.floor(prompt.timeoutMs)),
                ...(cancelled === undefined ? [] : [cancelled]),
              ]),
              type: "question",
              buttons: ["Deny", "Allow once", "Allow for this thread"],
              // Deny by default, so an Enter typed into the page cannot approve.
              defaultId: 0,
              cancelId: 0,
              noLink: true,
              message: card.message,
              detail: [
                ...card.detail,
                ...(card.command ? [`Command: ${card.command}`] : []),
                card.threadNote,
              ].join("\n\n"),
            },
            owner,
          )
          .pipe(Effect.orElseSucceed(() => ({ response: 0 })));
        return cancelled?.aborted || (yield* Clock.currentTimeMillis) >= expiresAt
          ? false
          : (NATIVE_ANSWERS[response] ?? false);
      }
      const answer = yield* cards.ask<LoginApprovalAnswer>(owner, card, {
        timeoutMs: prompt.timeoutMs,
        cancelled,
        none: false,
        accept: (data) => (data === "once" || data === "thread" ? data : false),
      });
      return cancelled?.aborted || (yield* Clock.currentTimeMillis) >= expiresAt ? false : answer;
    }),
  });
});

export const layer = Layer.effect(LoginApprovalDialog, make);
