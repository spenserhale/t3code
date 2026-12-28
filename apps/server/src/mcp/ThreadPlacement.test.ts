// `t3_thread_move` through its real access declaration, over real thread management,
// project, workspace and worktree services and real Git.
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";
import * as ThreadPlacement from "./ThreadPlacement.ts";
import * as ThreadMoveHandlers from "./toolkits/threadMove/handlers.ts";
import { type ThreadMoveResult, ThreadMoveToolkit } from "./toolkits/threadMove/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";

const environmentId = EnvironmentId.make("environment:placement");
const codex = ProviderInstanceId.make("codex");

const model = (name: string): ModelSelection => ({ instanceId: codex, model: name });
const noProjectModel = model("gpt-quick");
const appModel = model("gpt-strong");

const scopeOf = (id: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider-session:${id}`,
  thread: {
    threadId: id,
    providerSessionId: `provider-session:${id}`,
    providerInstanceId: codex,
  },
  client: undefined,
  capabilities: new Set(["orchestration", "worktree"]),
  issuedAt: 0,
});

const runOf = (shell: OrchestrationV2ThreadShell): OrchestrationV2Run => ({
  id: shell.activeRunId!,
  threadId: shell.id,
  ordinal: 1,
  providerInstanceId: codex,
  modelSelection: shell.modelSelection,
  providerThreadId: null,
  userMessageId: MessageId.make(`message:${shell.id}`),
  rootNodeId: null,
  activeAttemptId: null,
  status: "running",
  requestedAt: shell.createdAt,
  startedAt: shell.createdAt,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

const setupScriptRuns: Array<string> = [];

const layerSupport = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-placement-",
  name: "thread-placement",
  environmentDescriptor: {
    environmentId,
    label: "Test",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "0.0.0",
    capabilities: { repositoryIdentity: false },
  },
  adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
    McpToolkitSupport.makeScriptedProviderAdapter({
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      model: appModel.model,
      cwd: process.cwd(),
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ]),
});
const layerWithSetupRecorder = Layer.mergeAll(
  layerSupport,
  Layer.effect(
    GitWorkflowService.GitWorkflowService,
    Effect.map(GitWorkflowService.GitWorkflowService, (real) =>
      GitWorkflowService.GitWorkflowService.of({
        ...real,
        localStatus: () =>
          Effect.succeed({
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: true,
            refName: "main",
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          }),
      }),
    ),
  ).pipe(Layer.provide(layerSupport)),
  Layer.effect(
    ProjectSetupScriptRunner.ProjectSetupScriptRunner,
    Effect.map(ProjectSetupScriptRunner.ProjectSetupScriptRunner, (real) =>
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        ...real,
        runForThread: (input) =>
          Effect.sync(() => {
            setupScriptRuns.push(input.worktreePath);
            return { status: "no-script" } as const;
          }),
      }),
    ),
  ).pipe(Layer.provide(layerSupport)),
);
// A turn's checkpoint is still being saved when its run completes, and blocks a move until then.
// Here it is saved once something waits for it.
const layerCheckpoints = Layer.effect(
  EffectOutbox.EffectOutboxV2,
  Effect.map(EffectOutbox.EffectOutboxV2, (real) =>
    EffectOutbox.EffectOutboxV2.of({
      ...real,
      awaitSettled: (effectId) =>
        real.get(effectId).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: ({ threadId }) =>
                real.cancelUnsettled({
                  threadId,
                  effectTypes: ["checkpoint.capture"],
                  reason: "saved by the fixture",
                }),
            }),
          ),
          Effect.andThen(real.awaitSettled(effectId)),
        ),
    }),
  ),
).pipe(Layer.provide(layerSupport));
const layerPlacement = ThreadPlacement.layer.pipe(
  Layer.provide(layerCheckpoints),
  Layer.provideMerge(Layer.mergeAll(WorktreeMcpService.layer, ThreadWorkspaceService.layer)),
  Layer.provide(
    Layer.effect(
      VcsStatusBroadcaster.VcsStatusBroadcaster,
      Effect.map(VcsStatusBroadcaster.VcsStatusBroadcaster, (real) =>
        VcsStatusBroadcaster.VcsStatusBroadcaster.of({
          ...real,
          // A new worktree's status is read in the background, which would outlive the test's folder.
          refreshStatus: () => Effect.interrupt,
        }),
      ),
    ).pipe(
      Layer.provide(
        VcsStatusBroadcaster.layer.pipe(
          Layer.provide(
            BackgroundPolicy.layer.pipe(
              Layer.provide(HostPowerMonitor.layer),
              Layer.provide(DesktopTelemetryReceiver.layer),
            ),
          ),
        ),
      ),
    ),
  ),
  Layer.provideMerge(layerWithSetupRecorder),
);

/** A thread in one project, mid-turn, and a Git project it can move to. `key` keeps the tests apart. */
const setup = Effect.fn(function* (key: string, modelSelection = noProjectModel) {
  const threadId = ThreadId.make(`thread:${key}`);
  const runId = RunId.make(`run:${key}`);
  const [noProject, app, archived, removed] = (["none", "app", "archived", "removed"] as const).map(
    (name) => ProjectId.make(`project:${key}:${name}`),
  ) as [ProjectId, ProjectId, ProjectId, ProjectId];
  const thread: OrchestrationV2ThreadShell = {
    ...McpToolAccessTestkit.liveThreadShell(threadId, { activeRunId: runId }),
    projectId: noProject,
    title: "Where does this go",
    modelSelection,
  };
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const placement = yield* ThreadPlacement.ThreadPlacement;
  setupScriptRuns.length = 0;
  yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
    projectSettingsOverrides: {
      [noProject]: { defaultModelSelection: noProjectModel },
      [app]: { defaultModelSelection: appModel },
    },
  });

  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-placement-" }),
  );
  const folder = (name: string) => path.join(root, name);
  for (const [projectId, name] of [
    [noProject, "none"],
    [app, "app"],
    [archived, "archived"],
    [removed, "removed"],
  ] as const) {
    yield* projects.create({
      commandId: CommandId.make(`create:${projectId}`),
      projectId,
      title: name,
      workspaceRoot: folder(name),
      createWorkspaceRootIfMissing: true,
    });
  }
  yield* projects.update({
    commandId: CommandId.make(`archive:${key}`),
    projectId: archived,
    archived: true,
  });
  yield* fileSystem.remove(folder("removed"), { recursive: true });
  const git = (...args: ReadonlyArray<string>) =>
    driver.execute({ operation: "placement-test", cwd: folder("app"), args });
  yield* git("init", "-b", "main");
  yield* git("config", "user.email", "placement@example.test");
  yield* git("config", "user.name", "Placement");
  yield* git("commit", "--allow-empty", "-m", "initial");

  let events = 0;
  const nextEventId = () => EventId.make(`seed:${key}:${(events += 1)}`);
  const seedThread = (shell: OrchestrationV2ThreadShell) =>
    eventSink.write({
      events: [
        {
          id: nextEventId(),
          type: "thread.created",
          threadId: shell.id,
          occurredAt: shell.createdAt,
          payload: McpToolAccessTestkit.idleThreadProjection(shell).thread,
        },
        ...(shell.activeRunId === null
          ? []
          : [
              {
                id: nextEventId(),
                type: "run.created" as const,
                threadId: shell.id,
                runId: shell.activeRunId,
                occurredAt: shell.createdAt,
                payload: runOf(shell),
              },
            ]),
      ],
    });
  yield* seedThread(thread);

  const toolkit = yield* ThreadMoveToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(ThreadMoveHandlers.layer)),
  );
  const move = (input: Readonly<Record<string, string>>, caller = threadId) =>
    toolkit.handle("t3_thread_move", input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)?.result as ThreadMoveResult & { message?: string }),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
    );
  /** Ends the calling turn, then waits for the move to finish or give up. */
  const endTurn = Effect.fn(function* (status: "completed" | "interrupted" | "failed") {
    const now = yield* DateTime.now;
    yield* eventSink.writeWithEffects({
      commandId: CommandId.make(`end-turn:${key}`),
      events: [
        {
          id: nextEventId(),
          type: "run.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...runOf(thread), status, completedAt: now },
        },
      ],
      effects: [
        {
          id: `effect:checkpoint.capture:${runId}`,
          commandId: CommandId.make(`capture:${key}`),
          threadId,
          request: {
            type: "checkpoint.capture",
            runId,
            scopeId: CheckpointScopeId.make(`scope:${key}`),
          },
        },
      ],
    });
    yield* placement.drain;
  });
  const placed = threads.getThreadProjection(threadId).pipe(
    Effect.map(({ thread, runs, messages }) => ({
      thread,
      later: runs.filter(({ id }) => id !== runId),
      messages: messages.map(({ text }) => text),
    })),
  );
  return {
    thread,
    noProject,
    app,
    archived,
    removed,
    folder,
    fileSystem,
    git,
    seedThread,
    move,
    endTurn,
    placed,
  };
});

it.layer(layerPlacement, { excludeTestServices: true })("t3_thread_move", (it) => {
  it.effect("moves the thread when its turn completes, and starts one run there", () =>
    Effect.gen(function* () {
      const { app, noProject, thread, folder, move, endTurn, placed } = yield* setup("move");
      const result = yield* move({ projectId: app, continuationPrompt: "Fix the labels here." });
      assert.equal(result.folder, folder("app"), result.message);
      assert.equal((yield* placed).thread.projectId, noProject);

      yield* endTurn("completed");

      const after = yield* placed;
      assert.equal(after.thread.projectId, app);
      assert.isNull(after.thread.worktreePath);
      assert.equal(after.thread.title, thread.title);
      // It was on its old project's default model, so it takes the new project's.
      assert.deepEqual(
        after.later.map(({ modelSelection }) => modelSelection),
        [appModel],
      );
      assert.deepEqual(after.messages, ["Fix the labels here."]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a model picked by hand, and waits for the user without a continuation", () =>
    Effect.gen(function* () {
      const picked = model("gpt-picked");
      const { app, move, endTurn, placed } = yield* setup("wait", picked);
      yield* move({ projectId: app });
      yield* endTurn("completed");

      const { thread, later } = yield* placed;
      assert.equal(thread.projectId, app);
      assert.deepEqual(thread.modelSelection, picked);
      assert.lengthOf(later, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("joins another thread in the worktree it used, unless that worktree is gone", () =>
    Effect.gen(function* () {
      const { app, folder, fileSystem, seedThread, move, endTurn, placed } = yield* setup("join");
      const earlier = ThreadId.make("thread:earlier");
      const worktreePath = folder("app-worktree");
      yield* seedThread({
        ...McpToolAccessTestkit.liveThreadShell(earlier, { activeRunId: null }),
        projectId: app,
        worktreePath,
        branch: "fix/coupons",
      });
      const refused = yield* move({ joinThreadId: earlier });
      assert.include(refused.message, `no longer exists: ${worktreePath}`);

      yield* fileSystem.makeDirectory(worktreePath);
      // Models often name the thread's project as well.
      yield* move({ projectId: app, joinThreadId: earlier });
      yield* endTurn("completed");

      const { thread } = yield* placed;
      assert.equal(thread.projectId, app);
      assert.equal(thread.worktreePath, worktreePath);
      assert.equal(thread.branch, "fix/coupons");
    }).pipe(Effect.scoped),
  );

  it.effect("makes a new worktree of the project and runs its setup script once", () =>
    Effect.gen(function* () {
      const { app, fileSystem, move, endTurn, placed } = yield* setup("worktree");
      yield* move({ projectId: app, newBranch: "limits-labels", continuationPrompt: "Go." });
      yield* endTurn("completed");

      const { thread, messages } = yield* placed;
      assert.equal(thread.projectId, app);
      assert.equal(thread.branch, "limits-labels");
      assert.isTrue(yield* fileSystem.exists(thread.worktreePath ?? ""));
      assert.deepEqual(setupScriptRuns, [thread.worktreePath]);
      assert.deepEqual(messages, ["Go."]);
    }).pipe(Effect.scoped),
  );

  it.effect.each(["interrupted", "failed"] as const)("a turn that ends %s cancels it", (status) =>
    Effect.gen(function* () {
      const { app, noProject, move, endTurn, placed } = yield* setup(status);
      yield* move({ projectId: app, continuationPrompt: "Go." });
      yield* endTurn(status);

      const { thread, messages } = yield* placed;
      assert.equal(thread.projectId, noProject);
      assert.deepEqual(messages, []);
    }).pipe(Effect.scoped),
  );

  it.effect("tells the agent once when the move fails after the turn, and starts no work", () =>
    Effect.gen(function* () {
      const { app, noProject, folder, fileSystem, move, endTurn, placed } = yield* setup("late");
      yield* move({ projectId: app, continuationPrompt: "Go." });
      yield* fileSystem.remove(folder("app"), { recursive: true });
      yield* endTurn("completed");

      const { thread, messages } = yield* placed;
      assert.equal(thread.projectId, noProject);
      assert.lengthOf(messages, 1);
      assert.include(messages[0], `destination directory is unavailable: ${folder("app")}`);
      assert.include(messages[0], `now works in "none", ${folder("none")}`);
    }).pipe(Effect.scoped),
  );

  it.effect("starts no work in the project's own folder when only the worktree fails", () =>
    Effect.gen(function* () {
      const { app, folder, git, move, endTurn, placed } = yield* setup("half");
      yield* move({ projectId: app, newBranch: "taken", continuationPrompt: "Go." });
      yield* git("branch", "taken");
      yield* endTurn("completed");

      const { thread, messages } = yield* placed;
      assert.equal(thread.projectId, app);
      assert.isNull(thread.worktreePath);
      assert.lengthOf(messages, 1);
      assert.include(messages[0], "Branch 'taken' already exists");
      assert.include(messages[0], `now works in "app", ${folder("app")}`);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses at once what cannot work", () =>
    Effect.gen(function* () {
      const context = yield* setup("refuse");
      const { app, noProject, archived, removed, thread, folder, move, endTurn } = context;
      const callers = {
        subagent: {
          lineage: {
            rootThreadId: thread.id,
            parentThreadId: thread.id,
            relationshipToParent: "subagent",
          },
        },
        leaving: {
          handoff: { state: "pending", handoffId: "handoff", environmentId, label: "the VPS" },
        },
        linked: { linkOrigin: { sessionId: "link", label: "The laptop", access: "full-access" } },
      } as const satisfies Record<string, Partial<OrchestrationV2ThreadShell>>;
      for (const [name, fields] of Object.entries(callers)) {
        yield* context.seedThread({
          ...thread,
          ...fields,
          id: ThreadId.make(name),
          activeRunId: RunId.make(`run:${name}`),
        });
      }
      const refusals: ReadonlyArray<
        readonly [input: Readonly<Record<string, string>>, message: string, caller?: string]
      > = [
        [{}, "Pass projectId or joinThreadId"],
        [{ projectId: app, joinThreadId: thread.id }, "is in another project"],
        [{ projectId: "project:unknown" }, "project was not found"],
        [{ projectId: archived }, "is archived"],
        [{ projectId: removed }, `does not exist: ${folder("removed")}`],
        [{ projectId: noProject }, `already works in ${folder("none")}`],
        [{ projectId: app, newBranch: "main" }, "main"],
        [{ projectId: noProject, newBranch: "topic" }, "repository"],
        [{ projectId: app }, "stays with its parent", "subagent"],
        [{ projectId: app }, "moving to the VPS", "leaving"],
        [{ projectId: app }, "The laptop started this thread", "linked"],
      ];
      for (const [input, message, caller] of refusals) {
        const result = yield* move(input, ThreadId.make(caller ?? thread.id));
        assert.include(result.message, message);
      }
      yield* endTurn("completed");
      assert.equal((yield* context.placed).thread.projectId, noProject);
    }).pipe(Effect.scoped),
  );
});
