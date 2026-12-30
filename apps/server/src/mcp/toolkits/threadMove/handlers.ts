import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import * as ThreadPlacement from "../../ThreadPlacement.ts";
import { ThreadMoveToolkit } from "./tools.ts";

const handlers = {
  t3_thread_move: McpToolAccess.actsAsCaller((input, runId) =>
    Effect.gen(function* () {
      const { scope, caller } = yield* readCaller();
      // A background subagent can still call tools after the turn that would have to end.
      if (caller === undefined || runId === null) {
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "Only a running turn can move its thread.",
        });
      }
      const placement = yield* ThreadPlacement.ThreadPlacement;
      return yield* placement.moveAfterTurn({ scope, thread: caller, runId, input });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ThreadMoveToolkit.tools>;

export const layer = McpToolAccess.toLayer(ThreadMoveToolkit, handlers);
