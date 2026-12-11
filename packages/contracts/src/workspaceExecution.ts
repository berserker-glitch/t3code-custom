import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";

const WorkspaceExecutionTargetFields = {
  environmentId: OrchestratorMcpEnvironmentTarget,
  /** Duplicate target binding checked against the authenticated environment and thread record. */
  executionEnvironmentId: EnvironmentId,
  projectId: ProjectId,
};

export const WorkspaceExecutionPathInput = Schema.Struct({
  ...WorkspaceExecutionTargetFields,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type WorkspaceExecutionPathInput = typeof WorkspaceExecutionPathInput.Type;

export const WorkspaceExecutionReadResult = Schema.Struct({
  path: TrimmedNonEmptyString,
  content: Schema.String,
});
export type WorkspaceExecutionReadResult = typeof WorkspaceExecutionReadResult.Type;

export const WorkspaceExecutionWriteInput = Schema.Struct({
  ...WorkspaceExecutionTargetFields,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  content: Schema.String.check(Schema.isMaxLength(1_000_000)),
});
export type WorkspaceExecutionWriteInput = typeof WorkspaceExecutionWriteInput.Type;

export const WorkspaceExecutionWriteResult = Schema.Struct({
  path: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
});
export type WorkspaceExecutionWriteResult = typeof WorkspaceExecutionWriteResult.Type;

export const WorkspaceExecutionCommandInput = Schema.Struct({
  ...WorkspaceExecutionTargetFields,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  args: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(128)),
  ),
  cwd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  timeoutMs: Schema.optional(PositiveInt),
});
export type WorkspaceExecutionCommandInput = typeof WorkspaceExecutionCommandInput.Type;

export const WorkspaceExecutionCommandResult = Schema.Struct({
  command: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.Boolean,
});
export type WorkspaceExecutionCommandResult = typeof WorkspaceExecutionCommandResult.Type;

export const WorkspaceExecutionStatusInput = Schema.Struct(WorkspaceExecutionTargetFields);
export type WorkspaceExecutionStatusInput = typeof WorkspaceExecutionStatusInput.Type;

export const WorkspaceExecutionStatusResult = Schema.Struct({
  branch: TrimmedNonEmptyString,
  worktreePath: TrimmedNonEmptyString,
  changedFiles: Schema.Array(Schema.String.check(Schema.isMinLength(1))),
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
  mergeState: Schema.Literals(["ready", "conflict", "clean", "unknown"]),
  conflictPaths: Schema.Array(Schema.String.check(Schema.isMinLength(1))),
});
export type WorkspaceExecutionStatusResult = typeof WorkspaceExecutionStatusResult.Type;

export const WorkspaceExecutionMergeInput = Schema.Struct(WorkspaceExecutionTargetFields);
export type WorkspaceExecutionMergeInput = typeof WorkspaceExecutionMergeInput.Type;

export const WorkspaceExecutionMergeResult = Schema.Struct({
  status: Schema.Literals(["merged", "already_merged", "conflict"]),
  branch: TrimmedNonEmptyString,
  conflictPaths: Schema.Array(TrimmedNonEmptyString),
});
export type WorkspaceExecutionMergeResult = typeof WorkspaceExecutionMergeResult.Type;

export const WorkspaceExecutionResolveInput = Schema.Struct({
  ...WorkspaceExecutionTargetFields,
  paths: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
  ),
});
export type WorkspaceExecutionResolveInput = typeof WorkspaceExecutionResolveInput.Type;

export const WorkspaceExecutionResolveResult = Schema.Struct({
  resolvedPaths: Schema.Array(Schema.String.check(Schema.isMinLength(1))),
  remainingConflictPaths: Schema.Array(Schema.String.check(Schema.isMinLength(1))),
});
export type WorkspaceExecutionResolveResult = typeof WorkspaceExecutionResolveResult.Type;
