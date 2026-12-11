import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as WorkspaceExecutionService from "../../../workspace/WorkspaceExecutionService.ts";
import { WorkspaceExecutionToolkit } from "./tools.ts";

const asMcpFailure = (error: WorkspaceExecutionService.WorkspaceExecutionError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "permission_denied"
        ? "capability_denied"
        : error.code === "workspace_not_found" || error.code === "not_a_git_repository"
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

const handlers = {
  t3_workspace_read: McpToolAccess.remoteWorkspace((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorkspaceExecutionService.WorkspaceExecutionService;
      return yield* service.readFile(scope, input).pipe(Effect.mapError(asMcpFailure));
    }),
  ),
  t3_workspace_write: McpToolAccess.remoteWorkspace((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorkspaceExecutionService.WorkspaceExecutionService;
      return yield* service.writeFile(scope, input).pipe(Effect.mapError(asMcpFailure));
    }),
  ),
  t3_workspace_run: McpToolAccess.remoteWorkspace((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorkspaceExecutionService.WorkspaceExecutionService;
      return yield* service.runCommand(scope, input).pipe(Effect.mapError(asMcpFailure));
    }),
  ),
  t3_workspace_status: McpToolAccess.remoteWorkspace((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorkspaceExecutionService.WorkspaceExecutionService;
      return yield* service.status(scope, input).pipe(Effect.mapError(asMcpFailure));
    }),
  ),
  t3_workspace_merge: McpToolAccess.remoteWorkspace((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorkspaceExecutionService.WorkspaceExecutionService;
      return yield* service.merge(scope, input).pipe(Effect.mapError(asMcpFailure));
    }),
  ),
  t3_workspace_resolve: McpToolAccess.remoteWorkspace((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* WorkspaceExecutionService.WorkspaceExecutionService;
      return yield* service.resolveConflicts(scope, input).pipe(Effect.mapError(asMcpFailure));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof WorkspaceExecutionToolkit.tools>;

export const layer = McpToolAccess.toLayer(WorkspaceExecutionToolkit, handlers);
