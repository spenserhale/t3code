/**
 * Runs an agent's command with secrets on its stdin or in its environment, so the agent never sees
 * them. Each secret takes the order of `BrowserSecretAccess.ts`: a service account here, then this
 * machine's desktop app or the user's device, else a refusal. Its output comes back masked.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  SECRET_COMMAND_DEFAULT_TIMEOUT_MS,
  type SecretCommandInput,
  type SecretCommandResult,
  type SecretCommandSource,
} from "@t3tools/contracts/secretCommand";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as CommandLine from "effect/process/CommandLine";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BrowserLogins from "../preview/BrowserLogins.ts";
import * as BrowserSecretAccess from "../preview/BrowserSecretAccess.ts";
import * as DesktopBrowserChannel from "../preview/DesktopBrowserChannel.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { threadWorkspaceRoot } from "../project/threadWorkspaceRoot.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import * as SecretRelay from "./SecretRelay.ts";

export class SecretCommandError extends Schema.TaggedError<SecretCommandError>()(
  "SecretCommandError",
  {
    reason: Schema.Literals(["invalid", "refused", "timeout", "failed"]),
    message: Schema.String,
  },
) {}

/** The calling thread, named in what the user is asked. */
export interface SecretCommandCaller {
  readonly threadId: ThreadId;
  readonly threadTitle?: string | undefined;
  /** The provider instance the agent runs on. */
  readonly agent?: string | undefined;
}

export class SecretCommands extends Context.Service<
  SecretCommands,
  {
    /**
     * Gets every secret the input names, then runs the command in the thread's workspace with
     * the server's environment and the secrets. Nothing the agent gets back holds a secret.
     */
    readonly run: (
      caller: SecretCommandCaller,
      input: SecretCommandInput,
    ) => Effect.Effect<SecretCommandResult, SecretCommandError>;
  }
>()("t3/secrets/SecretCommands") {}

/** Each of stdout and stderr. */
const OUTPUT_LIMIT = 64 * 1024;
/** How long the user has to allow every secret a command uses. */
const APPROVAL_TIMEOUT_MS = 120_000;
const COMMAND_DISPLAY_LIMIT = 200;
const FORCE_KILL_AFTER = Duration.seconds(1);
export const SECRET_MASK = "[secret]";

const utf8 = new TextEncoder();

/** Shorter, a mask would hide ordinary words and numbers too, so such a secret is refused. */
const MIN_SECRET_LENGTH = 4;

/** Each secret whole and trimmed, and each of its lines long enough to mask on its own. */
const maskForms = (secrets: ReadonlyArray<string>) =>
  [
    ...new Set(
      secrets.flatMap((secret) => [
        secret,
        secret.trim(),
        ...secret
          .split(/\r\n|\r|\n/)
          .map((line) => line.trim())
          .filter((line) => line.length >= MIN_SECRET_LENGTH),
      ]),
    ),
  ].filter((form) => form.length > 0);

/**
 * Where `text` holds any form of any secret, as `[start, end)` runs in order. Every match counts,
 * overlapping ones included, and matches that overlap or touch make one run.
 */
const secretRuns = (text: string, secrets: ReadonlyArray<string>) => {
  // +1 where a match starts and -1 where it ends: a run is where the sum stays above zero.
  const edges = new Int32Array(text.length + 1);
  for (const form of maskForms(secrets)) {
    for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
      edges[at]! += 1;
      edges[at + form.length]! -= 1;
    }
  }
  const runs: Array<readonly [start: number, end: number]> = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    const before = depth;
    depth += edges[index]!;
    if (before === 0 && depth > 0) start = index;
    if (before > 0 && depth === 0) runs.push([start, index]);
  }
  return runs;
};

/** As much of `text` as fits in `room` bytes of UTF-8, never part of a character. */
const fitting = (text: string, room: number) =>
  room <= 0 ? "" : text.slice(0, utf8.encodeInto(text, new Uint8Array(room)).read);

/**
 * `text` with each run of secrets replaced by one mask, at most `maxBytes` of it in UTF-8, and
 * only what starts before `end`. Runs are found in all of `text` first, so one that starts before
 * `end` is masked whole. A mask that does not fit is left out whole.
 */
export const maskSecrets = (
  text: string,
  secrets: ReadonlyArray<string>,
  maxBytes: number,
  end = text.length,
) => {
  let shown = "";
  let room = maxBytes;
  const add = (piece: string, mask: boolean) => {
    const bytes = utf8.encode(piece).length;
    if (bytes <= room) {
      shown += piece;
      room -= bytes;
      return true;
    }
    if (!mask) shown += fitting(piece, room);
    return false;
  };
  let at = 0;
  for (const [start, stop] of secretRuns(text, secrets)) {
    if (start >= end) break;
    if (!add(text.slice(at, start), false) || !add(SECRET_MASK, true)) {
      return { text: shown, cut: true };
    }
    at = stop;
  }
  const rest = text.slice(at, Math.max(at, end));
  if (!add(rest, false)) return { text: shown, cut: true };
  return { text: shown, cut: at + rest.length < text.length };
};

const displayCommand = (argv: ReadonlyArray<string>) => {
  const shown = CommandLine.display(argv);
  return shown.length > COMMAND_DISPLAY_LIMIT
    ? `${shown.slice(0, COMMAND_DISPLAY_LIMIT - 1)}…`
    : shown;
};

const invalid = (message: string) => new SecretCommandError({ reason: "invalid", message });
const refused = (message: string) => new SecretCommandError({ reason: "refused", message });
const fromLogin = (error: BrowserLogins.BrowserLoginError) => refused(error.message);

// Fixed words only: a spawn failure can quote the command line, and Node's own errors can quote
// an environment value.
const notStarted = (executable: string, error: PlatformError.PlatformError) => {
  const reason = error.reason;
  const message =
    reason._tag !== "NotFound"
      ? reason._tag === "PermissionDenied"
        ? `\`${executable}\` could not be run: permission denied.`
        : `\`${executable}\` could not be started.`
      : reason.module === "FileSystem"
        ? "The working directory does not exist."
        : `\`${executable}\` was not found on this machine.`;
  return new SecretCommandError({ reason: "failed", message });
};

interface Resolved {
  readonly value: Redacted.Redacted<string>;
  readonly source: SecretCommandSource;
}

/** A reference, looked for in the providers of one reach. */
interface ReferenceItem extends BrowserSecretAccess.SecretItem {
  readonly reach: BrowserLogins.BrowserLoginReach;
}

const make = Effect.gen(function* () {
  const logins = yield* BrowserLogins.BrowserLogins;
  const desktopChannel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
  // Optional, as for the browser, so a server built without the relay refuses at once.
  const relay = Option.getOrUndefined(yield* Effect.serviceOption(SecretRelay.SecretRelay));
  const access = { logins, desktopChannel, relay };
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;

  const workspaceOf = (threadId: ThreadId) =>
    threadWorkspaceRoot(threadId).pipe(
      Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      Effect.provideService(ProjectService.ProjectService, projects),
    );

  /** One secret, in the order every secret request follows (see `BrowserSecretAccess`). */
  const resolveSecret = Effect.fn("SecretCommands.resolveSecret")(function* (
    caller: SecretCommandCaller,
    reference: string,
    command: string,
    deadline: number,
  ): Effect.fn.Return<Resolved, SecretCommandError> {
    const requester = {
      ...(caller.threadTitle ? { threadTitle: caller.threadTitle } : {}),
      ...(caller.agent ? { agent: caller.agent } : {}),
    };
    const found = yield* BrowserSecretAccess.resolve(
      access,
      { kind: "secretReference", threadId: caller.threadId, ...requester, reference, deadline },
      {
        what: reference,
        // Which providers take the reference is known without reading it.
        find: (reach) =>
          logins
            .secretSources(reference, reach)
            .pipe(
              Effect.map(({ accounts }): ReadonlyArray<ReferenceItem> =>
                accounts.length === 0 ? [] : [{ id: reference, title: reference, reach }],
              ),
            ),
        read: (revision, item) =>
          logins.readSecret(revision, reference, item.reach).pipe(
            Effect.map((secret): Resolved | undefined => ({
              value: secret.value,
              source:
                item.reach === "unattended"
                  ? { type: "serviceAccount", label: secret.account }
                  : { type: "device" },
            })),
          ),
        relay: {
          ask: { kind: "secretReference", threadId: caller.threadId, ...requester, command },
          values: ({ value }): Resolved | undefined =>
            value === undefined
              ? undefined
              : { value: Redacted.make(value), source: { type: "device" } },
        },
        prompt: { command },
      },
    ).pipe(Effect.mapError(fromLogin));
    if (found.status !== "found") {
      return yield* refused(`No password manager can open ${reference}.`);
    }
    if (found.values === undefined) {
      return yield* refused(`The user's device did not return ${reference}.`);
    }
    return found.values;
  });

  /** At most `OUTPUT_LIMIT` bytes of a stream, with every secret masked. */
  const collectMasked = (
    stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
    secrets: ReadonlyArray<string>,
  ) => {
    // Enough past the limit to hold a secret that starts before it, so it is masked whole.
    const margin = Math.max(0, ...maskForms(secrets).map((form) => utf8.encode(form).length));
    return collectUint8StreamText({ stream, maxBytes: OUTPUT_LIMIT + margin }).pipe(
      Effect.map((collected) => {
        // A capture cut short may end inside a secret, so its last `margin` is never shown.
        const end = collected.truncated
          ? Math.max(0, collected.text.length - margin)
          : collected.text.length;
        const { text, cut } = maskSecrets(collected.text, secrets, OUTPUT_LIMIT, end);
        return { text, truncated: collected.truncated || cut };
      }),
      Effect.mapError(
        () =>
          new SecretCommandError({ reason: "failed", message: "The output could not be read." }),
      ),
    );
  };

  const execute = Effect.fn("SecretCommands.execute")(function* (input: {
    readonly argv: ReadonlyArray<string>;
    readonly cwd: string;
    readonly env: Readonly<Record<string, Redacted.Redacted<string>>>;
    readonly stdin: Redacted.Redacted<string> | undefined;
    readonly secrets: ReadonlyArray<Redacted.Redacted<string>>;
    readonly timeoutMs: number;
  }) {
    const [executable = "", ...args] = input.argv;
    const resolved = yield* resolveSpawnCommand(executable, args);
    const secrets = input.secrets.map(Redacted.value);
    const spawned: { child?: ChildProcessSpawner.ChildProcessHandle } = {};
    // The timer starts before the spawn, so a spawn that hangs is stopped too.
    const finished = yield* Effect.gen(function* () {
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(resolved.command, resolved.args, {
            cwd: input.cwd,
            env: input.env,
            extendEnv: true,
            shell: resolved.shell,
            stdin: input.stdin === undefined ? "ignore" : "pipe",
            forceKillAfter: FORCE_KILL_AFTER,
          }),
        )
        .pipe(Effect.mapError((error) => notStarted(executable, error)));
      spawned.child = handle;
      const stdin = input.stdin;
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectMasked(handle.stdout, secrets),
          collectMasked(handle.stderr, secrets),
          handle.exitCode.pipe(
            Effect.map((code): number | null => code),
            // Ended by a signal.
            Effect.orElseSucceed(() => null),
          ),
          // A command may exit without reading its input; its exit code says how it went.
          stdin === undefined
            ? Effect.void
            : Stream.run(Stream.make(utf8.encode(`${Redacted.value(stdin)}\n`)), handle.stdin).pipe(
                Effect.ignore,
              ),
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode };
    }).pipe(Effect.timeoutOption(Duration.millis(input.timeoutMs)));
    if (Option.isNone(finished)) {
      if (spawned.child !== undefined) {
        yield* spawned.child.kill({ forceKillAfter: FORCE_KILL_AFTER }).pipe(Effect.ignore);
      }
      return yield* new SecretCommandError({
        reason: "timeout",
        message: `The command did not finish within ${input.timeoutMs} ms, so it was stopped.`,
      });
    }
    return finished.value;
  }, Effect.scoped);

  const run: SecretCommands["Service"]["run"] = Effect.fn("SecretCommands.run")(
    function* (caller, input) {
      const env = Object.entries(input.env ?? {});
      yield* Effect.annotateCurrentSpan({
        "secret_command.stdin": input.stdin !== undefined,
        "secret_command.env": env.length,
      });
      const root = yield* workspaceOf(caller.threadId);
      if (root === undefined)
        return yield* invalid("This thread has no workspace on this machine.");
      const outside = () => invalid("`cwd` must be a relative path inside the thread's workspace.");
      const workspaceRoot = path.resolve(root);
      const requested = path.resolve(workspaceRoot, input.cwd ?? ".");
      if (path.isAbsolute(input.cwd ?? "") || !isWithinRoot(path, requested, workspaceRoot)) {
        return yield* outside();
      }
      // A symlink inside may lead out, so containment holds for the real paths, and the command
      // starts at the real one.
      const realRoot = yield* fileSystem
        .realPath(workspaceRoot)
        .pipe(
          Effect.mapError(() => invalid("This thread's workspace does not exist on this machine.")),
        );
      const cwd = yield* fileSystem
        .realPath(requested)
        .pipe(Effect.mapError(() => invalid("`cwd` does not exist in the thread's workspace.")));
      if (!isWithinRoot(path, cwd, realRoot)) return yield* outside();

      const command = displayCommand(input.command);
      const deadline = (yield* Clock.currentTimeMillis) + APPROVAL_TIMEOUT_MS;
      const resolved = new Map<string, Resolved>();
      for (const reference of [input.stdin, ...env.map(([, reference]) => reference)]) {
        if (reference === undefined || resolved.has(reference)) continue;
        const secret = yield* resolveSecret(caller, reference, command, deadline);
        if (Redacted.value(secret.value).trim().length < MIN_SECRET_LENGTH) {
          return yield* refused(
            `The secret at ${reference} is shorter than ${MIN_SECRET_LENGTH} characters, so it could not be masked in the command's output, and the command was not run. Ask the user to run it themselves.`,
          );
        }
        resolved.set(reference, secret);
      }
      const secretFor = (reference: string) => resolved.get(reference)!;
      for (const [name, reference] of env) {
        if (Redacted.value(secretFor(reference).value).includes("\0")) {
          return yield* invalid(
            `The secret for ${name} cannot be passed in an environment variable.`,
          );
        }
      }

      const output = yield* execute({
        argv: input.command,
        cwd,
        env: Object.fromEntries(env.map(([name, reference]) => [name, secretFor(reference).value])),
        stdin: input.stdin === undefined ? undefined : secretFor(input.stdin).value,
        secrets: [...resolved.values()].map((secret) => secret.value),
        timeoutMs: input.timeoutMs ?? SECRET_COMMAND_DEFAULT_TIMEOUT_MS,
      });
      return {
        exitCode: output.exitCode,
        stdout: output.stdout.text,
        stderr: output.stderr.text,
        truncated: output.stdout.truncated || output.stderr.truncated,
        sources: {
          ...(input.stdin === undefined ? {} : { stdin: secretFor(input.stdin).source }),
          ...(env.length === 0
            ? {}
            : {
                env: Object.fromEntries(
                  env.map(([name, reference]) => [name, secretFor(reference).source]),
                ),
              }),
        },
      };
    },
  );

  return SecretCommands.of({ run });
});

export const layer = Layer.effect(SecretCommands, make);
