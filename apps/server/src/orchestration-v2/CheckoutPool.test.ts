import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const alpha = ProjectId.make("project:pool:alpha");
const bravo = ProjectId.make("project:pool:bravo");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const codexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};

const launchInput = (name: string, checkoutPoolRoot: string) => ({
  commandId: CommandId.make(`command:pool:${name}`),
  threadId: ThreadId.make(`thread:pool:${name}`),
  projectId: alpha,
  title: "New thread",
  modelSelection,
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  workspaceStrategy: { type: "root" as const },
  createdBy: "user" as const,
  creationSource: "web" as const,
  checkoutPoolRoot,
});

it.effect("reserves distinct checkouts, rechecks at launch and rotates after settlement", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "checkout-pool-" }),
    );
    const alphaRoot = path.join(root, "alpha");
    const bravoRoot = path.join(root, "bravo");
    yield* fs.makeDirectory(alphaRoot);
    yield* fs.makeDirectory(bravoRoot);
    yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const service = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      for (const [projectId, workspaceRoot] of [
        [alpha, alphaRoot],
        [bravo, bravoRoot],
      ] as const) {
        yield* projects.create({
          commandId: CommandId.make(`command:create:${projectId}`),
          projectId,
          title: projectId,
          workspaceRoot,
        });
      }
      const projectIds = [bravo, alpha];
      const first = ThreadId.make("thread:pool:first");
      const second = ThreadId.make("thread:pool:second");
      const reserve = (reserveFor: ThreadId) => service.reserveCheckout({ projectIds, reserveFor });
      const [a, b] = yield* Effect.all([reserve(first), reserve(second)], {
        concurrency: "unbounded",
      });
      assert.deepEqual(new Set([a.selected, b.selected]), new Set(projectIds));
      assert.equal((yield* reserve(first)).selected, a.selected);
      assert.equal((yield* reserve(ThreadId.make("thread:pool:third"))).selected, null);
      yield* TestClock.adjust("6 minutes");
      const current = yield* reserve(ThreadId.make("thread:pool:new"));
      assert.equal(current.selected, alpha);
      const stale = launchInput("first", alphaRoot);
      const refused = yield* service.launch(stale).pipe(Effect.flip);
      assert.equal(refused._tag, "ThreadLaunchError");
      yield* TestClock.adjust("6 minutes");
      const launched = yield* service.launch(stale);
      assert.equal(launched.projection.thread.worktreePath, null);
      assert.equal((yield* service.launch(stale)).resumed, true);
      const occupied = yield* service.reserveCheckout({ projectIds });
      assert.equal(occupied.checkouts.find((row) => row.projectId === alpha)?.state, "busy");
      yield* threads.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("command:pool:settle"),
        threadId: launched.threadId,
      });
      assert.equal((yield* reserve(second)).selected, bravo);
      assert.equal((yield* reserve(ThreadId.make("thread:pool:another"))).selected, alpha);
      yield* fs.remove(bravoRoot);
      assert.equal(
        (yield* service.reserveCheckout({ projectIds })).checkouts[0]?.state,
        "unavailable",
      );
    }).pipe(
      Effect.provide(
        McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-checkout-pool-",
          name: "checkout-pool",
          baseDir: root,
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([codexAdapter]),
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
