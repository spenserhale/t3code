import {
  GitRefName,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadPlacement from "../../ThreadPlacement.ts";

export const ThreadMoveInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  joinThreadId: Schema.optional(ThreadId),
  newBranch: Schema.optional(
    GitRefName.annotate({
      description: "With `projectId`: work in a new worktree on this branch.",
    }),
  ),
  baseRef: Schema.optional(
    GitRefName.annotate({
      description: "Where `newBranch` starts. Default: the checked-out branch.",
    }),
  ),
  continuationPrompt: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(120_000)).annotate({
      description: "Starts the next turn there. Omit to wait for the user.",
    }),
  ),
});
export type ThreadMoveInput = typeof ThreadMoveInput.Type;

export const ThreadMoveResult = Schema.Struct({
  projectId: ProjectId,
  projectTitle: Schema.String,
  folder: Schema.String,
  newBranch: Schema.optional(GitRefName),
  note: Schema.String,
});
export type ThreadMoveResult = typeof ThreadMoveResult.Type;

const ThreadMoveTool = Tool.make("t3_thread_move", {
  description:
    "Move THIS thread, with its conversation, to another project when your turn ends. `projectId`: that project's folder, or a new worktree with `newBranch`. `joinThreadId`: the folder that thread works in, its worktree included. Files stay in the old folder. Only to a place the user named or confirmed. Call last in your turn.",
  parameters: ThreadMoveInput,
  success: ThreadMoveResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadPlacement.ThreadPlacement,
  ],
})
  .annotate(Tool.Title, "Move this thread to a project")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ThreadMoveToolkit = Toolkit.make(ThreadMoveTool);
