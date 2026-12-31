import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { Project } from "@t3tools/contracts/project";
import { WorktreeMcpFailure } from "@t3tools/contracts/worktreeMcp";
import { modelSelectionCommandType, modelSelectionsEqual } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { dispatchFailure, threadNotFound, unavailable } from "./threadAccess.ts";
import type { ThreadMoveInput, ThreadMoveResult } from "./toolkits/threadMove/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";

interface MoveRequest {
  readonly scope: McpInvocationContext.McpInvocationScope;
  /** The calling thread, as it is during the call. */
  readonly thread: OrchestrationV2ThreadShell;
  readonly runId: RunId;
  readonly input: ThreadMoveInput;
}

interface Destination {
  readonly project: Project;
  /** Another thread's worktree, or null for the project's own folder. */
  readonly worktreePath: string | null;
  /** The branch that thread shows for the worktree. */
  readonly branch: string | null;
}

/** Moves the calling thread to another project once its turn ends, since only an idle thread can move. */
export class ThreadPlacement extends Context.Service<
  ThreadPlacement,
  {
    /**
     * Refuses a destination that cannot work, then moves the thread there after `runId`
     * completes. Stop or a failed turn cancels the move, and so does a server restart.
     */
    readonly moveAfterTurn: (
      request: MoveRequest,
    ) => Effect.Effect<ThreadMoveResult, OrchestratorMcpFailure>;
    /** Waits until every move asked for has finished, failed or been cancelled. */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/mcp/ThreadPlacement") {}

const TURN_WAIT_MS = 24 * 60 * 60 * 1_000;

const isWorktreeFailure = Schema.is(WorktreeMcpFailure);
const isWorkspaceError = Schema.is(ThreadWorkspaceService.ThreadWorkspaceError);

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const workspaces = yield* ThreadWorkspaceService.ThreadWorkspaceService;
  const worktrees = yield* WorktreeMcpService.WorktreeMcpService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;

  // One move a thread: asking again before the turn ends replaces the destination.
  const pendingMoves = yield* FiberMap.make<ThreadId, void, never>();

  const newCommandId = random.uuidV4().pipe(
    Effect.map((uuid) => CommandId.make(`server:thread-move:${uuid}`)),
    Effect.orDie,
  );

  const readProject = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(Effect.map(Option.getOrUndefined));

  const resolveDestination = Effect.fn("ThreadPlacement.resolveDestination")(function* ({
    scope,
    thread,
    input,
  }: MoveRequest) {
    if (input.projectId === undefined && input.joinThreadId === undefined) {
      return yield* invalid("Pass projectId or joinThreadId.");
    }
    if (input.joinThreadId !== undefined && input.newBranch !== undefined) {
      return yield* invalid(
        "newBranch makes a new worktree, so it goes with projectId. Omit joinThreadId.",
      );
    }
    if (input.baseRef !== undefined && input.newBranch === undefined) {
      return yield* invalid("baseRef is where newBranch starts. Pass newBranch too.");
    }
    let joined: OrchestrationV2ThreadShell | null = null;
    if (input.joinThreadId !== undefined) {
      joined = yield* threads.getThreadShell(input.joinThreadId).pipe(Effect.mapError(unavailable));
      if (joined === null || joined.deletedAt !== null) {
        return yield* threadNotFound(
          threads,
          scope,
          input.joinThreadId,
          `Thread '${input.joinThreadId}' was not found.`,
        );
      }
      if (input.projectId !== undefined && input.projectId !== joined.projectId) {
        return yield* invalid(
          `"${joined.title}" is in another project than projectId. Pass only the one you mean.`,
        );
      }
    }
    const projectId = joined?.projectId ?? input.projectId!;
    const project = yield* readProject(projectId).pipe(Effect.mapError(unavailable));
    if (project === undefined) return yield* invalid("The project was not found.");
    if (project.archivedAt != null) {
      return yield* invalid(
        `"${project.title}" is archived. Unarchive it or pick another project.`,
      );
    }
    const worktreePath = joined?.worktreePath ?? null;
    const folder = worktreePath ?? project.workspaceRoot;
    const isFolder = yield* fileSystem.stat(folder).pipe(
      Effect.map((stat) => stat.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (!isFolder) {
      return yield* invalid(
        joined?.worktreePath == null
          ? `The folder of "${project.title}" does not exist: ${folder}`
          : `The worktree of "${joined.title}" no longer exists: ${folder}. Pass projectId "${project.id}" to use the project's folder, with newBranch for a new worktree.`,
      );
    }
    if (
      input.newBranch === undefined &&
      projectId === thread.projectId &&
      worktreePath === thread.worktreePath
    ) {
      return yield* invalid(`This thread already works in ${folder}.`);
    }
    if (input.newBranch !== undefined) {
      yield* launches
        .checkWorktreeBase({
          projectId,
          workspaceStrategy: {
            type: "worktree",
            baseRef: input.baseRef ?? "HEAD",
            branch: input.newBranch,
          },
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }
    return {
      project,
      worktreePath,
      branch: worktreePath === null ? null : (joined?.branch ?? null),
    } satisfies Destination;
  });

  /** A thread on its old project's default model takes the new one's; a model picked by hand stays. */
  const takeProjectModel = Effect.fn("ThreadPlacement.takeProjectModel")(function* (
    thread: OrchestrationV2ThreadShell,
    destination: Project,
  ) {
    if (thread.projectId === destination.id) return;
    const settings = yield* serverSettings.getSettings;
    const source = yield* readProject(thread.projectId);
    const before = resolveProjectSettings(settings, thread.projectId, source).settings
      .defaultModelSelection;
    if (before === null || !modelSelectionsEqual(before, thread.modelSelection)) return;
    const after = resolveProjectSettings(settings, destination.id, destination).settings;
    const modelSelection: ModelSelection | null = resolveNewThreadModelSelection({
      defaultSelection: after.defaultModelSelection,
      fallbackSelection: after.fallbackModelSelection,
      providers: yield* providers.getProviders,
      settings: after,
      projectId: destination.id,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    }).selection;
    if (modelSelection === null || modelSelectionsEqual(modelSelection, thread.modelSelection)) {
      return;
    }
    yield* threads.dispatch({
      type: modelSelectionCommandType(thread.providerInstanceId, modelSelection),
      commandId: yield* newCommandId,
      threadId: thread.id,
      modelSelection,
    });
  });

  const move = Effect.fn("ThreadPlacement.move")(function* (
    { scope, thread, runId, input }: MoveRequest,
    destination: Destination,
  ) {
    const { run } = yield* threads.waitForThread({
      projectId: thread.projectId,
      threadId: thread.id,
      runId,
      timeoutMs: TURN_WAIT_MS,
    });
    // The user stopped it, or needs to look at what failed first.
    if (run?.status !== "completed") return;
    // The turn's checkpoint reads the old folder, and blocks a move until it is saved.
    yield* effectOutbox.awaitSettled(`effect:checkpoint.capture:${run.id}`);
    // Read again: the user may have picked another model during the turn.
    const current = (yield* threads.getThreadShell(thread.id)) ?? thread;
    yield* workspaces.moveWorkspace({
      threadId: thread.id,
      target: { type: "project", projectId: destination.project.id },
      ...(destination.worktreePath === null ? {} : { worktreePath: destination.worktreePath }),
    });
    if (destination.branch !== null) {
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: yield* newCommandId,
        threadId: thread.id,
        branch: destination.branch,
      });
    }
    yield* takeProjectModel(current, destination.project);
    const { newBranch, baseRef, continuationPrompt } = input;
    if (newBranch !== undefined) {
      yield* worktrees.handoff(
        scope,
        { branch: newBranch, ...(baseRef === undefined ? {} : { baseRef }) },
        null,
      );
    }
    if (continuationPrompt !== undefined) {
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: yield* newCommandId,
        threadId: thread.id,
        messageId: MessageId.make(`message:thread-move:${run.id}`),
        text: continuationPrompt,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      });
    }
  });

  /** One message for the agent, since its tool call was answered before the move began. */
  const reportFailure = Effect.fn("ThreadPlacement.reportFailure")(function* (
    { thread, runId }: MoveRequest,
    cause: Cause.Cause<Effect.Error<ReturnType<typeof move>>>,
  ) {
    yield* Effect.logWarning("Could not finish moving a thread to a project", {
      threadId: thread.id,
      cause,
    });
    const current = yield* threads.getThreadShell(thread.id);
    if (current === null || current.deletedAt !== null || current.archivedAt !== null) return;
    const project = yield* readProject(current.projectId);
    const reason = Option.match(Cause.findErrorOption(cause), {
      onNone: () => unavailable().message,
      onSome: (error) =>
        isWorktreeFailure(error) || isWorkspaceError(error)
          ? error.message
          : error._tag === "OrchestratorDispatchError" ||
              error._tag === "ThreadManagementProviderInstanceDisabledError"
            ? dispatchFailure(error).message
            : unavailable().message,
    });
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: yield* newCommandId,
      threadId: thread.id,
      messageId: MessageId.make(`message:thread-move-failed:${runId}`),
      text: `The thread move you asked for did not finish: ${reason} This thread now works in ${
        project === undefined ? "" : `"${project.title}", `
      }${current.worktreePath ?? project?.workspaceRoot ?? "an unknown folder"}. Do not start the work there. Tell the user what happened and ask how to go on.`,
      notification: {
        source: { kind: "system" },
        outcome: "failed",
        summary: "Thread move failed",
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const moveAfterTurn: ThreadPlacement["Service"]["moveAfterTurn"] = Effect.fn(
    "ThreadPlacement.moveAfterTurn",
  )(function* (request) {
    const { scope, thread, input } = request;
    if (thread.lineage.relationshipToParent === "subagent") {
      return yield* invalid("A subagent's thread stays with its parent and cannot move.");
    }
    if (thread.linkOrigin !== undefined && thread.linkOrigin.adopted !== true) {
      return yield* invalid(
        `${thread.linkOrigin.label} started this thread through a linked environment, so it cannot move to another project here.`,
      );
    }
    if (thread.handoff !== undefined && thread.handoff.state !== "failed") {
      return yield* invalid(
        `This thread is moving to ${thread.handoff.label}, so it cannot move to another project here.`,
      );
    }
    if (input.newBranch !== undefined && !scope.capabilities.has("worktree")) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This credential cannot create worktrees. Omit newBranch.",
      });
    }
    const destination = yield* resolveDestination(request);
    yield* move(request, destination).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : reportFailure(request, cause),
      ),
      Effect.ignoreCause({ log: true }),
      FiberMap.run(pendingMoves, thread.id),
    );
    return {
      projectId: destination.project.id,
      projectTitle: destination.project.title,
      folder: destination.worktreePath ?? destination.project.workspaceRoot,
      ...(input.newBranch === undefined ? {} : { newBranch: input.newBranch }),
      note: "Not moved yet: the thread moves when this turn completes, so end it now. It stays here if the user stops the turn.",
    };
  });

  return ThreadPlacement.of({ moveAfterTurn, drain: FiberMap.awaitEmpty(pendingMoves) });
});

export const layer = Layer.effect(ThreadPlacement, make);
