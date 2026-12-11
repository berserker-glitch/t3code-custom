import {
  OrchestratorMcpFailure,
  WorkspaceExecutionCommandInput,
  WorkspaceExecutionCommandResult,
  WorkspaceExecutionMergeInput,
  WorkspaceExecutionMergeResult,
  WorkspaceExecutionPathInput,
  WorkspaceExecutionReadResult,
  WorkspaceExecutionResolveInput,
  WorkspaceExecutionResolveResult,
  WorkspaceExecutionStatusInput,
  WorkspaceExecutionStatusResult,
  WorkspaceExecutionWriteInput,
  WorkspaceExecutionWriteResult,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorkspaceExecutionService from "../../../workspace/WorkspaceExecutionService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  WorkspaceExecutionService.WorkspaceExecutionService,
];

const RemoteWorkspaceReadTool = Tool.make("t3_workspace_read", {
  description:
    "Read a project file from this thread's isolated execution workspace. Use the executionEnvironmentId and projectId recorded in this thread's execution target; environmentId routes the call there. Paths are relative to the project root.",
  parameters: WorkspaceExecutionPathInput,
  success: WorkspaceExecutionReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read isolated workspace file")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const RemoteWorkspaceWriteTool = Tool.make("t3_workspace_write", {
  description:
    "Write a project file into this thread's isolated execution workspace. Use the executionEnvironmentId and projectId recorded in this thread's execution target; environmentId routes the call there. Changes stay on this thread's Git branch until t3_workspace_merge succeeds. Paths must be relative to the project root.",
  parameters: WorkspaceExecutionWriteInput,
  success: WorkspaceExecutionWriteResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Write isolated workspace file")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const RemoteWorkspaceCommandTool = Tool.make("t3_workspace_run", {
  description:
    "Run a command in this thread's isolated execution workspace on the selected execution machine. Requires full-access mode. Pass command and arguments separately; cwd must be a relative path inside the project.",
  parameters: WorkspaceExecutionCommandInput,
  success: WorkspaceExecutionCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Run command in isolated workspace")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

const RemoteWorkspaceStatusTool = Tool.make("t3_workspace_status", {
  description:
    "Report this thread's isolated execution workspace: branch, checkout path, changed files, and whether it is ready, already merged, or has unresolved merge conflicts. Use the executionEnvironmentId and projectId recorded in this thread's execution target.",
  parameters: WorkspaceExecutionStatusInput,
  success: WorkspaceExecutionStatusResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Get isolated workspace status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const RemoteWorkspaceMergeTool = Tool.make("t3_workspace_merge", {
  description:
    "Integrate this thread's isolated Git workspace into the selected project's shared checkout. If files conflict with newer shared changes, the tool leaves conflict markers in this thread's isolated checkout and returns conflictPaths; resolve those files with t3_workspace_read/t3_workspace_write, then retry. A successful merge updates the shared checkout so configured workspace sync can publish it.",
  parameters: WorkspaceExecutionMergeInput,
  success: WorkspaceExecutionMergeResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Merge isolated workspace")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

const RemoteWorkspaceResolveTool = Tool.make("t3_workspace_resolve", {
  description:
    "Mark conflict files that you have deliberately resolved in this thread's isolated checkout. Pass only paths listed by t3_workspace_status or t3_workspace_merge, then call t3_workspace_merge again after remainingConflictPaths is empty.",
  parameters: WorkspaceExecutionResolveInput,
  success: WorkspaceExecutionResolveResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Mark workspace conflicts resolved")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const WorkspaceExecutionToolkit = Toolkit.make(
  RemoteWorkspaceReadTool,
  RemoteWorkspaceWriteTool,
  RemoteWorkspaceCommandTool,
  RemoteWorkspaceStatusTool,
  RemoteWorkspaceMergeTool,
  RemoteWorkspaceResolveTool,
);
