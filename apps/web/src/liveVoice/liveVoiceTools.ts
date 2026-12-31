import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { LiveVoiceTool } from "@t3tools/contracts/liveVoice";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { useComposerDraftStore } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { readT3ProjectFile } from "../lib/t3ProjectFileDefaults";
import { newMessageId, newThreadId } from "../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readProject,
  readProjects,
  readThreadShell,
  readThreadShells,
  readVisibleThreadShells,
  waitForThreadShell,
} from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { startComposerTurn, threadEnvironment } from "../state/threads";
import { DEFAULT_INTERACTION_MODE } from "../types";

const LISTED_THREADS = 30;
const DEFAULT_READ_MESSAGES = 6;
const MAX_READ_MESSAGES = 30;
const READ_BUDGET_CHARS = 16_000;

const text = (description: string) => ({ type: "string", description });
const integer = (description: string) => ({ type: "integer", description });
const THREAD = text("A thread id from list_threads. Leave out for the thread the user has open.");
const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: ReadonlyArray<string> = [],
): LiveVoiceTool => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

export const LIVE_VOICE_TOOLS: ReadonlyArray<LiveVoiceTool> = [
  tool(
    "list_threads",
    "List the user's coding threads, newest first, with their project and status. `open` marks the thread the user is looking at.",
    { query: text("Only threads whose title or project contains this text.") },
  ),
  tool("read_thread", "Read the latest messages of a thread.", {
    thread: THREAD,
    messages: integer(`How many messages, ${DEFAULT_READ_MESSAGES} by default.`),
  }),
  tool(
    "send_message",
    "Send a message to a thread's coding agent, which starts or continues work there. The user is told when that work finishes.",
    { thread: THREAD, message: { type: "string" } },
    ["message"],
  ),
  tool(
    "draft_message",
    "Put text in a thread's message box without sending it, for when the user wants to check it first. Opens the thread.",
    { thread: THREAD, message: { type: "string" } },
    ["message"],
  ),
  tool(
    "start_thread",
    "Start a new coding agent in the background on a new thread. The user is told when it finishes.",
    {
      project: text(
        "A project id from list_projects. Leave out for the project of the thread the user has open.",
      ),
      message: text("The whole task. The agent sees nothing else."),
    },
    ["message"],
  ),
  tool("list_projects", "List the projects a thread can be started in."),
  tool("open_thread", "Show a thread to the user in the app.", { thread: THREAD }, ["thread"]),
  tool("stop_thread", "Stop the agent working in a thread.", { thread: THREAD }),
  tool("watch_thread", "Tell the user when a working thread finishes or needs them.", {
    thread: THREAD,
  }),
];

interface LiveVoiceToolHost {
  /** The thread open in the main view, if one is. */
  readonly readOpenThread: () => ScopedThreadRef | null;
  readonly showThread: (ref: ScopedThreadRef) => void;
  readonly watchThread: (ref: ScopedThreadRef) => void;
}

const readProjection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "live-voice:read-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
});

/** Runs a command, or throws its failure for the tool result to report. */
async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<A> {
  const result = await runAtomCommand(appAtomRegistry, command, input);
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

export const clipText = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}… (cut short)` : text;

export async function readThreadMessages(ref: ScopedThreadRef, count: number) {
  const { messages } = await run(readProjection, {
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, fields: ["messages"], acceptPrunedOffWindowMessages: true },
  });
  return messages
    .filter(
      ({ role, text, notification }) =>
        role !== "system" && notification === undefined && text.trim() !== "",
    )
    .slice(-count);
}

function requireConnected(environmentId: EnvironmentId) {
  const environment = readEnvironment(environmentId);
  if (environment?.connection.phase !== "connected") {
    throw new Error(`${environment?.label ?? "That machine"} is not connected.`);
  }
}

async function startThread(project: EnvironmentProject, message: string): Promise<ScopedThreadRef> {
  const { environmentId } = project;
  const serverConfig = readEnvironment(environmentId)?.serverConfig;
  if (!serverConfig) throw new Error("That machine's settings have not loaded yet.");
  const { settings } = serverConfig;
  const providers = readEnvironmentProviders(environmentId) ?? [];
  const projectSettings = resolveProjectSettings(
    settings,
    project.id,
    project,
    await readT3ProjectFile(environmentId, project.workspaceRoot),
  );
  const {
    defaultModelSelection,
    defaultRuntimeMode: runtimeMode,
    newWorktreesStartFromOrigin,
  } = projectSettings.settings;
  const modelSelection = resolveNewThreadModelSelection({
    defaultSelection:
      defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: Date.now(),
  }).selection;
  if (modelSelection === null) throw new Error("No coding agent is set up on that machine.");
  const envMode = resolveNewThreadEnvMode({
    projectSettings,
    workspaceRoot: project.workspaceRoot,
    newProjectsRoot: serverConfig.newProjectsRoot,
    projectHasThreads: readThreadShells().some(
      (thread) => thread.environmentId === environmentId && thread.projectId === project.id,
    ),
  });
  const threadId = newThreadId();
  const title = clipText(message.split("\n", 1)[0]!, 60);
  const createdAt = new Date().toISOString();
  await run(threadEnvironment.startTurn, {
    environmentId,
    input: {
      threadId,
      message: { messageId: newMessageId(), role: "user", text: message, attachments: [] },
      modelSelection,
      titleSeed: title,
      runtimeMode,
      interactionMode: DEFAULT_INTERACTION_MODE,
      bootstrap: {
        createThread: {
          projectId: project.id,
          title,
          modelSelection,
          runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          branch: null,
          worktreePath: null,
          createdAt,
        },
        ...(envMode === "worktree"
          ? {
              prepareWorktree: {
                projectCwd: project.workspaceRoot,
                ...(newWorktreesStartFromOrigin ? { startFromOrigin: true } : {}),
              },
            }
          : {}),
        runSetupScript: true,
      },
      createdAt,
    },
  });
  return scopeThreadRef(environmentId, threadId);
}

/** Short ids for one call: the model repeats them more reliably than two UUIDs. */
function createHandles<Ref>(prefix: string, keyOf: (ref: Ref) => string) {
  const refs = new Map<string, Ref>();
  const handles = new Map<string, string>();
  return {
    of: (ref: Ref) => {
      const key = keyOf(ref);
      const known = handles.get(key);
      if (known !== undefined) return known;
      const handle = `${prefix}${handles.size + 1}`;
      handles.set(key, handle);
      refs.set(handle, ref);
      return handle;
    },
    get: (handle: string) => refs.get(handle),
  };
}

export function createLiveVoiceTools(host: LiveVoiceToolHost) {
  const threads = createHandles<ScopedThreadRef>(
    "t",
    (ref) => `${ref.environmentId}/${ref.threadId}`,
  );
  const projects = createHandles<ScopedProjectRef>(
    "p",
    (ref) => `${ref.environmentId}/${ref.projectId}`,
  );

  const describeThread = (shell: EnvironmentThreadShell) => {
    const open = host.readOpenThread();
    return {
      thread: threads.of(scopeThreadRef(shell.environmentId, shell.id)),
      title: shell.title,
      project: readProject(scopeProjectRef(shell.environmentId, shell.projectId))?.title,
      machine: readEnvironment(shell.environmentId)?.label,
      status: resolveThreadListStatus(shell),
      ...(open?.environmentId === shell.environmentId && open.threadId === shell.id
        ? { open: true }
        : {}),
      minutesSinceActivity: Math.round((Date.now() - Date.parse(shell.updatedAt)) / 60_000),
    };
  };

  return async (name: string, input: unknown): Promise<unknown> => {
    const args = (input ?? {}) as Record<string, unknown>;
    const text = (key: string) => {
      const value = args[key];
      return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
    };
    const requireText = (key: string) => {
      const value = text(key);
      if (value === undefined) throw new Error(`\`${key}\` is missing.`);
      return value;
    };
    const targetThread = () => {
      const handle = text("thread");
      const ref = handle === undefined ? host.readOpenThread() : threads.get(handle);
      if (!ref) {
        throw new Error(
          handle === undefined
            ? "The user has no thread open. Ask which one they mean."
            : "Unknown thread id. Call list_threads.",
        );
      }
      const shell = readThreadShell(ref);
      if (shell === null) throw new Error("That thread no longer exists.");
      return { ref, shell };
    };

    switch (name) {
      case "list_threads": {
        const query = text("query")?.toLowerCase();
        const listed = readVisibleThreadShells()
          .filter((shell) => shell.archivedAt === null)
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((shell) => ({
            shell,
            project:
              readProject(scopeProjectRef(shell.environmentId, shell.projectId))?.title ?? "",
          }))
          .filter(
            ({ shell, project }) =>
              query === undefined || `${shell.title}\n${project}`.toLowerCase().includes(query),
          );
        return {
          threads: listed.slice(0, LISTED_THREADS).map(({ shell }) => describeThread(shell)),
          notShown: Math.max(0, listed.length - LISTED_THREADS),
        };
      }
      case "read_thread": {
        const { ref, shell } = targetThread();
        requireConnected(ref.environmentId);
        const count = Math.min(
          Math.max(1, Math.trunc(Number(args["messages"]) || DEFAULT_READ_MESSAGES)),
          MAX_READ_MESSAGES,
        );
        const messages = await readThreadMessages(ref, count);
        return {
          ...describeThread(shell),
          messages: messages.map(({ role, text }) => ({
            from: role === "user" ? "user" : "agent",
            text: clipText(text, Math.floor(READ_BUDGET_CHARS / count)),
          })),
        };
      }
      case "send_message": {
        const message = requireText("message");
        const { ref, shell } = targetThread();
        requireConnected(ref.environmentId);
        host.watchThread(ref);
        await run(startComposerTurn, {
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            message: { messageId: newMessageId(), role: "user", text: message, attachments: [] },
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
            dispatchMode: "auto",
          },
        });
        return { sent: true, title: shell.title, statusBefore: resolveThreadListStatus(shell) };
      }
      case "draft_message": {
        const message = requireText("message");
        const { ref, shell } = targetThread();
        const drafts = useComposerDraftStore.getState();
        const existing = drafts.getComposerDraft(ref)?.prompt.trimEnd() ?? "";
        drafts.setPrompt(ref, existing === "" ? message : `${existing}\n\n${message}`);
        host.showThread(ref);
        return { drafted: true, title: shell.title };
      }
      case "start_thread": {
        const message = requireText("message");
        const handle = text("project");
        const open = host.readOpenThread();
        const openShell = open && readThreadShell(open);
        const projectRef =
          handle !== undefined
            ? projects.get(handle)
            : openShell && scopeProjectRef(openShell.environmentId, openShell.projectId);
        const project = projectRef ? readProject(projectRef) : null;
        if (project === null) throw new Error("Unknown project. Call list_projects.");
        requireConnected(project.environmentId);
        const ref = await startThread(project, message);
        if (await waitForThreadShell(ref)) host.watchThread(ref);
        return { started: true, thread: threads.of(ref), project: project.title };
      }
      case "list_projects":
        return readProjects().map((project) => ({
          project: projects.of(scopeProjectRef(project.environmentId, project.id)),
          title: project.title,
          machine: readEnvironment(project.environmentId)?.label,
        }));
      case "open_thread": {
        const { ref, shell } = targetThread();
        host.showThread(ref);
        return { opened: true, title: shell.title };
      }
      case "stop_thread": {
        const { ref, shell } = targetThread();
        requireConnected(ref.environmentId);
        await run(threadEnvironment.interruptTurn, {
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        });
        return { stopped: true, title: shell.title };
      }
      case "watch_thread": {
        const { ref, shell } = targetThread();
        host.watchThread(ref);
        return { watching: true, title: shell.title, status: resolveThreadListStatus(shell) };
      }
      default:
        throw new Error(`Unknown tool ${name}.`);
    }
  };
}
