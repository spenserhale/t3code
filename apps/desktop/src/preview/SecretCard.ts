import type { DesktopSecretApproval } from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { MessageChannelMain, type BrowserWindow } from "electron";

import { SECRET_APPROVAL_CHANNEL } from "../ipc/channels.ts";

export interface SecretCardOptions<A> {
  readonly timeoutMs: number;
  readonly cancelled?: AbortSignal | undefined;
  /** The answer when the card was cancelled, timed out or went away with its window. */
  readonly none: A;
  /** Reads what the renderer sent, which is not to be trusted to be one of the choices shown. */
  readonly accept: (data: unknown) => A;
}

/**
 * Shows a card above the app's composer and waits for its one answer. The caller never asks while
 * a custom frontend is loaded: that is code the app did not ship, possibly code an agent is
 * editing, so it is never handed a reply port.
 */
export class SecretCard extends Context.Service<
  SecretCard,
  {
    readonly ask: <A>(
      owner: BrowserWindow,
      card: DesktopSecretApproval,
      options: SecretCardOptions<A>,
    ) => Effect.Effect<A>;
  }
>()("@t3tools/desktop/preview/SecretCard") {}

const ask: SecretCard["Service"]["ask"] = <A>(
  owner: BrowserWindow,
  card: DesktopSecretApproval,
  { timeoutMs, cancelled, none, accept }: SecretCardOptions<A>,
) =>
  // The reply port goes only to the app's main frame. Each port answers exactly one request.
  Effect.acquireUseRelease(
    Effect.sync(() => new MessageChannelMain()),
    ({ port1, port2 }) =>
      Effect.callback<A>((resume) => {
        const finish = (answer: A) => {
          cancelled?.removeEventListener("abort", dismiss);
          resume(Effect.succeed(answer));
        };
        const dismiss = () => finish(none);
        port1.once("message", ({ data }) => finish(accept(data)));
        port1.once("close", dismiss);
        port1.start();
        if (cancelled?.aborted) {
          dismiss();
          return;
        }
        cancelled?.addEventListener("abort", dismiss, { once: true });
        try {
          owner.webContents.mainFrame.postMessage(SECRET_APPROVAL_CHANNEL, card, [port2]);
        } catch {
          dismiss();
        }
        return Effect.sync(() => cancelled?.removeEventListener("abort", dismiss));
      }),
    ({ port1 }) =>
      Effect.sync(() => {
        port1.postMessage("closed");
        port1.close();
      }),
  ).pipe(Effect.timeoutOption(timeoutMs), Effect.map(Option.getOrElse(() => none)));

export const layer = Layer.succeed(SecretCard, SecretCard.of({ ask }));
