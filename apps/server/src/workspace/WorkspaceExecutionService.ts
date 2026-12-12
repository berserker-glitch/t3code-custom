import {
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  WorkspaceExecutionCommandInput,
  type WorkspaceExecutionCommandResult,
  type WorkspaceExecutionMergeInput,
  type WorkspaceExecutionMergeResult,
  type WorkspaceExecutionPathInput,
  type WorkspaceExecutionReadResult,
  type WorkspaceExecutionResolveInput,
  type WorkspaceExecutionResolveResult,
  type WorkspaceExecutionStatusInput,
  type WorkspaceExecutionStatusResult,
  type WorkspaceExecutionWriteInput,
  type WorkspaceExecutionWriteResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import { workspaceGitExcludedPathspecs } from "./workspaceGitExclusions.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";

export class WorkspaceExecutionError extends Schema.TaggedError<WorkspaceExecutionError>()(
  "WorkspaceExecutionError",
  {
    code: Schema.Literals([
      "workspace_not_found",
      "not_a_git_repository",
      "workspace_not_ready",
      "permission_denied",
      "operation_failed",
    ]),
    message: Schema.String,
  },
) {}

type ExecutionScope = McpInvocationContext.McpInvocationScope;
type WorkspaceInput = {
  readonly executionEnvironmentId: EnvironmentId;
  readonly projectId: ProjectId;
};
type WorkspaceResult<A> = Effect.Effect<A, WorkspaceExecutionError>;

const runtimeModeRank = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
} as const;

const asFailure = (code: WorkspaceExecutionError["code"], message: string) =>
  new WorkspaceExecutionError({ code, message });

const commandFailed = (operation: string) =>
  asFailure("operation_failed", `The isolated workspace could not ${operation}.`);

export class WorkspaceExecutionService extends Context.Service<
  WorkspaceExecutionService,
  {
    readonly readFile: (
      scope: ExecutionScope,
      input: Omit<WorkspaceExecutionPathInput, "environmentId">,
    ) => WorkspaceResult<WorkspaceExecutionReadResult>;
    readonly writeFile: (
      scope: ExecutionScope,
      input: Omit<WorkspaceExecutionWriteInput, "environmentId">,
    ) => WorkspaceResult<WorkspaceExecutionWriteResult>;
    readonly runCommand: (
      scope: ExecutionScope,
      input: Omit<WorkspaceExecutionCommandInput, "environmentId">,
    ) => WorkspaceResult<WorkspaceExecutionCommandResult>;
    readonly status: (
      scope: ExecutionScope,
      input: Omit<WorkspaceExecutionStatusInput, "environmentId">,
    ) => WorkspaceResult<WorkspaceExecutionStatusResult>;
    readonly merge: (
      scope: ExecutionScope,
      input: Omit<WorkspaceExecutionMergeInput, "environmentId">,
    ) => WorkspaceResult<WorkspaceExecutionMergeResult>;
    readonly resolveConflicts: (
      scope: ExecutionScope,
      input: Omit<WorkspaceExecutionResolveInput, "environmentId">,
    ) => WorkspaceResult<WorkspaceExecutionResolveResult>;
  }
>()("t3/workspace/WorkspaceExecutionService") {}

const make = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const workspaceFiles = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const processRunner = yield* ProcessRunner.ProcessRunner;

  const readIdentity = Effect.fn("WorkspaceExecutionService.readIdentity")(function* (
    scope: ExecutionScope,
    input: WorkspaceInput,
  ) {
    if (scope.thread !== undefined) {
      const shell = yield* threads
        .getThreadShell(scope.thread.threadId)
        .pipe(Effect.mapError(() => commandFailed("read the calling thread")));
      const target = shell?.executionTarget;
      if (
        shell === null ||
        shell.deletedAt !== null ||
        target === undefined ||
        target.environmentId !== input.executionEnvironmentId ||
        target.projectId !== input.projectId
      ) {
        return yield* asFailure(
          "permission_denied",
          "This thread is not assigned to the requested execution workspace.",
        );
      }
      return {
        environmentId: target.workspaceEnvironmentId ?? scope.environmentId,
        threadId: target.workspaceThreadId ?? scope.thread.threadId,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
      };
    }

    const sender = scope.client?.senderThread;
    if (
      scope.environmentId !== input.executionEnvironmentId ||
      scope.client?.linked !== true ||
      scope.client.access !== "full-access" ||
      sender === undefined
    ) {
      return yield* asFailure(
        "permission_denied",
        "Execution workspaces can only be reached through a full-access environment link.",
      );
    }
    const target = sender.executionTarget;
    if (
      target === undefined ||
      target.environmentId !== input.executionEnvironmentId ||
      target.projectId !== input.projectId
    ) {
      return yield* asFailure(
        "permission_denied",
        "The calling thread is not assigned to the requested execution workspace.",
      );
    }
    const narrowedTo = scope.client.narrowedTo;
    return {
      environmentId: target.workspaceEnvironmentId ?? sender.environmentId,
      threadId: target.workspaceThreadId ?? sender.threadId,
      runtimeMode: narrowedTo?.runtimeMode ?? "full-access",
      interactionMode: narrowedTo?.interactionMode ?? "default",
    };
  });

  const requireMode = (
    scope: ExecutionScope,
    input: WorkspaceInput,
    required: keyof typeof runtimeModeRank,
  ) =>
    readIdentity(scope, input).pipe(
      Effect.filterOrFail(
        (identity) =>
          identity.interactionMode === "default" &&
          runtimeModeRank[identity.runtimeMode] >= runtimeModeRank[required],
        () =>
          asFailure(
            "permission_denied",
            `This workspace operation requires ${required} mode with default interaction mode.`,
          ),
      ),
    );

  const loadProject = (input: WorkspaceInput) =>
    projects.getById(input.projectId).pipe(
      Effect.mapError(() => commandFailed("load the execution project")),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              asFailure(
                "workspace_not_found",
                "The execution project is unavailable on its selected machine.",
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const branchFor = (environmentId: EnvironmentId, threadId: ThreadId, projectId: ProjectId) =>
    digest
      .digest(
        Digest.sha256,
        new TextEncoder().encode(`${environmentId}\n${threadId}\n${projectId}`),
      )
      .pipe(
        Effect.map((bytes) => `t30/workspace/${Hex.encode(bytes).slice(0, 32)}`),
        Effect.mapError(() => commandFailed("identify this thread's workspace")),
      );

  const ensureWorktree = Effect.fn("WorkspaceExecutionService.ensureWorktree")(function* (
    scope: ExecutionScope,
    input: WorkspaceInput,
  ) {
    const identity = yield* readIdentity(scope, input);
    const branch = yield* branchFor(identity.environmentId, identity.threadId, input.projectId);
    const project = yield* loadProject(input);
    const repositoryRoot = yield* gitWorkflow
      .repositoryRoot(project.workspaceRoot)
      .pipe(Effect.mapError(() => commandFailed("find the execution project's Git repository")));
    if (repositoryRoot === null) {
      return yield* asFailure(
        "not_a_git_repository",
        "Isolated remote execution requires the selected project to be inside a Git repository.",
      );
    }
    const projectRelativeRoot = path.relative(repositoryRoot, project.workspaceRoot);
    if (
      path.isAbsolute(projectRelativeRoot) ||
      projectRelativeRoot === ".." ||
      projectRelativeRoot.startsWith(`..${path.sep}`)
    ) {
      return yield* asFailure(
        "workspace_not_ready",
        "The execution project resolves outside its Git repository.",
      );
    }
    return yield* withWorkspaceLease(
      repositoryRoot,
      Effect.gen(function* () {
        const rootStatus = yield* gitWorkflow
          .localStatus({ cwd: repositoryRoot })
          .pipe(Effect.mapError(() => commandFailed("inspect the execution project")));
        if (!rootStatus.isRepo || rootStatus.refName === null) {
          return yield* asFailure(
            "not_a_git_repository",
            "Isolated remote execution requires the selected project to be a Git repository with a checked out branch.",
          );
        }
        const refs = yield* gitWorkflow
          .listRefs({ cwd: repositoryRoot, query: branch, refKind: "local" })
          .pipe(Effect.mapError(() => commandFailed("find this thread's workspace")));
        const matching = refs.refs.find((ref) => ref.name === branch && ref.isRemote !== true);
        let worktreePath: string;
        if (matching?.worktreePath !== null && matching?.worktreePath !== undefined) {
          worktreePath = path.resolve(matching.worktreePath, projectRelativeRoot);
        } else {
          const snapshot = yield* captureWorkingTree(
            repositoryRoot,
            matching === undefined ? [] : [matching.name],
          );
          if (snapshot.commit === null) {
            return yield* commandFailed("prepare this thread's isolated workspace");
          }
          const created = yield* gitWorkflow
            .createWorktree({
              cwd: repositoryRoot,
              refName: matching?.name ?? snapshot.commit,
              ...(matching === undefined ? { newRefName: branch } : {}),
              ...(matching === undefined ? { baseRefName: rootStatus.refName } : {}),
              path: null,
            })
            .pipe(Effect.mapError(() => commandFailed("create this thread's isolated workspace")));
          worktreePath = path.resolve(created.worktree.path, projectRelativeRoot);
        }

        if (!(yield* isMergeInProgress(worktreePath))) {
          const sharedSnapshot = yield* captureWorkingTree(repositoryRoot, [branch]);
          if (sharedSnapshot.commit === null) {
            return yield* commandFailed("prepare the latest shared workspace files");
          }
          const worktreeHead = yield* headCommit(worktreePath);
          const containsShared = yield* runGit(
            "workspaceExecution.containsSharedSnapshot",
            worktreePath,
            ["merge-base", "--is-ancestor", sharedSnapshot.commit, worktreeHead],
            { allowNonZeroExit: true },
          );
          if (containsShared.exitCode !== 0) {
            yield* commitWorkspaceChanges(worktreePath, "T30: save thread workspace changes");
            const mergedShared = yield* runGit(
              "workspaceExecution.refreshSharedWorkspace",
              worktreePath,
              ["merge", "--no-commit", "--no-ff", sharedSnapshot.commit],
              { allowNonZeroExit: true },
            );
            if (mergedShared.exitCode !== 0) {
              const conflicts = yield* readUnmergedPaths(worktreePath);
              if (conflicts.length === 0) {
                return yield* commandFailed("refresh this thread from the shared workspace");
              }
            } else if (yield* isMergeInProgress(worktreePath)) {
              yield* writeMergeCommit(worktreePath, "T30: merge shared workspace updates");
            }
          }
        }
        return {
          branch,
          worktreePath,
          repositoryRoot,
          project,
        };
      }),
    );
  });

  const runGit = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    options: {
      readonly allowNonZeroExit?: boolean;
      readonly env?: NodeJS.ProcessEnv;
      readonly stdin?: string | Uint8Array;
      readonly maxOutputBytes?: number;
    } = {},
  ) =>
    git
      .execute({
        operation,
        cwd,
        args,
        ...options,
        timeoutMs: 30_000,
        maxOutputBytes: options.maxOutputBytes ?? 256_000,
      })
      .pipe(
        Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "none" }),
        Effect.mapError(() => commandFailed(operation)),
      );

  const captureWorkingTree = Effect.fn("WorkspaceExecutionService.captureWorkingTree")(function* (
    cwd: string,
    candidateRefs: ReadonlyArray<string> = [],
    createCommit = true,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const temporaryDirectory = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t30-workspace-index-",
        });
        const env: NodeJS.ProcessEnv = {
          GIT_INDEX_FILE: path.join(temporaryDirectory, "index"),
          GIT_AUTHOR_NAME: "T30 workspace",
          GIT_AUTHOR_EMAIL: "workspace@localhost",
          GIT_COMMITTER_NAME: "T30 workspace",
          GIT_COMMITTER_EMAIL: "workspace@localhost",
        };
        const head = yield* headCommit(cwd);
        const read = yield* runGit("workspaceExecution.snapshotIndex", cwd, ["read-tree", head], {
          env,
        });
        if (read.exitCode !== 0) return yield* commandFailed("prepare a synced workspace snapshot");
        const add = yield* runGit(
          "workspaceExecution.snapshotFiles",
          cwd,
          ["add", "-A", "--", ".", ...workspaceGitExcludedPathspecs],
          { env },
        );
        if (add.exitCode !== 0) return yield* commandFailed("capture synced workspace files");
        const writtenTree = yield* runGit("workspaceExecution.snapshotTree", cwd, ["write-tree"], {
          env,
        });
        const tree = writtenTree.stdout.trim();
        if (writtenTree.exitCode !== 0 || tree.length === 0) {
          return yield* commandFailed("write a synced workspace snapshot");
        }
        const headTree = yield* runGit("workspaceExecution.headTree", cwd, [
          "rev-parse",
          `${head}^{tree}`,
        ]);
        if (headTree.stdout.trim() === tree) return { commit: head, tree };

        for (const ref of candidateRefs) {
          const history = yield* runGit("workspaceExecution.findSnapshot", cwd, [
            "log",
            "--format=%H%x09%T",
            ref,
          ]);
          const existing = history.stdout
            .split("\n")
            .map((line) => line.split("\t"))
            .find(([, candidateTree]) => candidateTree === tree);
          if (existing?.[0]) return { commit: existing[0], tree };
        }

        if (!createCommit) return { commit: null, tree };

        const created = yield* runGit(
          "workspaceExecution.snapshotCommit",
          cwd,
          [
            "-c",
            "commit.gpgsign=false",
            "commit-tree",
            tree,
            "-p",
            head,
            "-m",
            "T30: synced workspace snapshot",
          ],
          { env },
        );
        const commit = created.stdout.trim();
        if (created.exitCode !== 0 || commit.length === 0) {
          return yield* commandFailed("save a synced workspace snapshot");
        }
        return { commit, tree };
      }),
    ).pipe(Effect.mapError(() => commandFailed("capture a synced workspace snapshot")));
  });

  const readUnmergedPaths = (cwd: string) =>
    runGit("workspaceExecution.unmergedPaths", cwd, [
      "diff",
      "--name-only",
      "--diff-filter=U",
      "-z",
    ]).pipe(Effect.map((result) => parseNulPaths(result.stdout)));

  const isMergeInProgress = (cwd: string) =>
    runGit(
      "workspaceExecution.mergeHead",
      cwd,
      ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
      { allowNonZeroExit: true },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const headCommit = (cwd: string) =>
    runGit("workspaceExecution.head", cwd, ["rev-parse", "--verify", "HEAD"]).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0 && result.stdout.trim().length > 0
          ? Effect.succeed(result.stdout.trim())
          : Effect.fail(commandFailed("read the project branch")),
      ),
    );

  const commitWorkspaceChanges = Effect.fn("WorkspaceExecutionService.commitWorkspaceChanges")(
    function* (cwd: string, message: string) {
      const status = yield* gitWorkflow
        .localStatus({ cwd })
        .pipe(Effect.mapError(() => commandFailed("inspect the isolated workspace")));
      if (!status.hasWorkingTreeChanges) return false;
      const add = yield* runGit("workspaceExecution.stage", cwd, [
        "add",
        "--all",
        "--",
        ".",
        ...workspaceGitExcludedPathspecs,
      ]);
      if (add.exitCode !== 0) return yield* commandFailed("stage isolated workspace changes");
      const staged = yield* runGit(
        "workspaceExecution.hasStagedChanges",
        cwd,
        ["diff", "--cached", "--quiet", "HEAD"],
        { allowNonZeroExit: true },
      );
      if (staged.exitCode === 0) return false;
      const commit = yield* runGit("workspaceExecution.commit", cwd, ["commit", "-m", message], {
        allowNonZeroExit: true,
      });
      if (commit.exitCode !== 0) return yield* commandFailed("save isolated workspace changes");
      return true;
    },
  );

  const writeMergeCommit = (cwd: string, message: string) =>
    runGit("workspaceExecution.stageMergeResolution", cwd, [
      "add",
      "--all",
      "--",
      ".",
      ...workspaceGitExcludedPathspecs,
    ]).pipe(
      Effect.andThen(
        runGit("workspaceExecution.mergeCommit", cwd, ["commit", "-m", message], {
          allowNonZeroExit: true,
        }),
      ),
      Effect.flatMap((result) =>
        result.exitCode === 0
          ? Effect.void
          : Effect.fail(
              asFailure(
                "workspace_not_ready",
                "The merge resolution could not be saved. Configure Git author.name and author.email on the execution machine, then retry.",
              ),
            ),
      ),
    );

  const readFile: WorkspaceExecutionService["Service"]["readFile"] = Effect.fn(
    "WorkspaceExecutionService.readFile",
  )(function* (scope, input) {
    yield* readIdentity(scope, input);
    const { worktreePath } = yield* ensureWorktree(scope, input);
    const file = yield* workspaceFiles
      .readFile({ cwd: worktreePath, relativePath: input.path })
      .pipe(
        Effect.mapError(() =>
          asFailure(
            "operation_failed",
            "The requested file could not be read from the isolated workspace.",
          ),
        ),
      );
    if (file.readOnly === true) {
      return yield* asFailure(
        "permission_denied",
        "The requested file resolves outside this isolated workspace and cannot be read remotely.",
      );
    }
    return { path: file.relativePath, content: file.contents };
  });

  const writeFile: WorkspaceExecutionService["Service"]["writeFile"] = Effect.fn(
    "WorkspaceExecutionService.writeFile",
  )(function* (scope, input) {
    yield* requireMode(scope, input, "auto-accept-edits");
    const { branch, worktreePath } = yield* ensureWorktree(scope, input);
    const file = yield* workspaceFiles
      .writeFile({ cwd: worktreePath, relativePath: input.path, contents: input.content })
      .pipe(
        Effect.mapError(() =>
          asFailure(
            "operation_failed",
            "The requested file could not be written to the isolated workspace.",
          ),
        ),
      );
    return { path: file.relativePath, branch };
  });

  const runCommand: WorkspaceExecutionService["Service"]["runCommand"] = Effect.fn(
    "WorkspaceExecutionService.runCommand",
  )(function* (scope, input) {
    yield* requireMode(scope, input, "full-access");
    const { worktreePath } = yield* ensureWorktree(scope, input);
    const requestedCwd = input.cwd;
    const resolvedCwd =
      requestedCwd === undefined || requestedCwd === "."
        ? worktreePath
        : path.resolve(worktreePath, requestedCwd);
    const [realRoot, realCwd] = yield* Effect.all([
      fileSystem.realPath(worktreePath),
      fileSystem.realPath(resolvedCwd),
    ]).pipe(Effect.mapError(() => commandFailed("resolve the command directory")));
    if (!isWithin(path, realCwd, realRoot)) {
      return yield* asFailure(
        "permission_denied",
        "The command directory must stay inside this thread's isolated workspace.",
      );
    }
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 60_000, 1_000), 60_000);
    const result = yield* processRunner
      .run({
        command: input.command,
        args: input.args ?? [],
        cwd: resolvedCwd,
        timeout: Duration.millis(timeoutMs),
        maxOutputBytes: 64_000,
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.mapError(() => commandFailed("run the requested command")));
    return {
      command: input.command,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
    };
  });

  const status: WorkspaceExecutionService["Service"]["status"] = Effect.fn(
    "WorkspaceExecutionService.status",
  )(function* (scope, input) {
    const { branch, worktreePath, repositoryRoot } = yield* ensureWorktree(scope, input);
    const [local, unmerged, inMerge] = yield* Effect.all([
      gitWorkflow.localStatus({ cwd: worktreePath }),
      readUnmergedPaths(worktreePath),
      isMergeInProgress(worktreePath),
    ]).pipe(Effect.mapError(() => commandFailed("inspect the isolated workspace")));
    const branchHead = yield* headCommit(worktreePath);
    const sharedSnapshot = yield* captureWorkingTree(repositoryRoot, [branch], false);
    const [committedFiles, committedStats] = yield* Effect.all([
      runGit("workspaceExecution.changedFiles", repositoryRoot, [
        "diff",
        "--name-only",
        "-z",
        sharedSnapshot.tree,
        branchHead,
        "--",
        ".",
        ...workspaceGitExcludedPathspecs,
      ]),
      runGit("workspaceExecution.changedStats", repositoryRoot, [
        "diff",
        "--numstat",
        sharedSnapshot.tree,
        branchHead,
        "--",
        ".",
        ...workspaceGitExcludedPathspecs,
      ]),
    ]);
    const branchTree = yield* runGit("workspaceExecution.branchTree", worktreePath, [
      "rev-parse",
      `${branchHead}^{tree}`,
    ]);
    const mergeState =
      inMerge || unmerged.length > 0
        ? "conflict"
        : branchTree.stdout.trim() === sharedSnapshot.tree && !local.hasWorkingTreeChanges
          ? "clean"
          : "ready";
    const changedFiles = new Set([
      ...parseNulPaths(committedFiles.stdout),
      ...local.workingTree.files.map((file: (typeof local.workingTree.files)[number]) => file.path),
    ]);
    const committedCounts = committedStats.stdout.split("\n").reduce(
      (counts, line) => {
        const [insertions, deletions] = line.split("\t");
        if (insertions && /^\d+$/.test(insertions)) counts.insertions += Number(insertions);
        if (deletions && /^\d+$/.test(deletions)) counts.deletions += Number(deletions);
        return counts;
      },
      { insertions: 0, deletions: 0 },
    );
    return {
      branch,
      worktreePath,
      changedFiles: [...changedFiles],
      insertions: committedCounts.insertions + local.workingTree.insertions,
      deletions: committedCounts.deletions + local.workingTree.deletions,
      mergeState,
      conflictPaths: unmerged,
    };
  });

  const merge: WorkspaceExecutionService["Service"]["merge"] = Effect.fn(
    "WorkspaceExecutionService.merge",
  )(function* (scope, input) {
    yield* requireMode(scope, input, "auto-accept-edits");
    const { branch, worktreePath, repositoryRoot } = yield* ensureWorktree(scope, input);
    return yield* withWorkspaceLease(
      repositoryRoot,
      Effect.gen(function* () {
        const rootStatus = yield* gitWorkflow
          .localStatus({ cwd: repositoryRoot })
          .pipe(Effect.mapError(() => commandFailed("inspect the shared project")));
        if (!rootStatus.isRepo || rootStatus.refName === null) {
          return yield* asFailure(
            "not_a_git_repository",
            "The shared project has no active Git branch.",
          );
        }
        const unresolved = yield* readUnmergedPaths(worktreePath);
        const mergeInProgress = yield* isMergeInProgress(worktreePath);
        if (unresolved.length > 0) {
          return {
            status: "conflict" as const,
            branch,
            conflictPaths: unresolved,
          };
        }
        if (mergeInProgress) {
          yield* writeMergeCommit(worktreePath, "T30: merge shared workspace updates");
        } else {
          yield* commitWorkspaceChanges(worktreePath, "T30: save thread workspace changes");
        }

        const branchHeadBeforeSync = yield* headCommit(worktreePath);
        const sharedSnapshot = yield* captureWorkingTree(repositoryRoot, [branch]);
        if (sharedSnapshot.commit === null) {
          return yield* commandFailed("prepare the latest shared workspace files");
        }
        const includesSharedSnapshot = yield* runGit(
          "workspaceExecution.includesSharedSnapshot",
          worktreePath,
          ["merge-base", "--is-ancestor", sharedSnapshot.commit, branchHeadBeforeSync],
          { allowNonZeroExit: true },
        );
        if (includesSharedSnapshot.exitCode !== 0) {
          const mergedShared = yield* runGit(
            "workspaceExecution.mergeSharedSnapshot",
            worktreePath,
            ["merge", "--no-commit", "--no-ff", sharedSnapshot.commit],
            { allowNonZeroExit: true },
          );
          if (mergedShared.exitCode !== 0) {
            const conflicts = yield* readUnmergedPaths(worktreePath);
            if (conflicts.length === 0) {
              return yield* commandFailed("merge the latest shared workspace files");
            }
            return { status: "conflict" as const, branch, conflictPaths: conflicts };
          }
          if (yield* isMergeInProgress(worktreePath)) {
            yield* writeMergeCommit(worktreePath, "T30: merge shared workspace updates");
          }
        }

        const branchHead = yield* headCommit(worktreePath);
        const latestSharedSnapshot = yield* captureWorkingTree(repositoryRoot, [branch]);
        if (latestSharedSnapshot.tree !== sharedSnapshot.tree) {
          return yield* asFailure(
            "workspace_not_ready",
            "The shared workspace changed while this thread was merging. Retry after the sync settles.",
          );
        }
        const patch = yield* runGit(
          "workspaceExecution.sharedWorkspacePatch",
          repositoryRoot,
          [
            "diff",
            "--binary",
            "--no-ext-diff",
            "--no-renames",
            sharedSnapshot.commit,
            branchHead,
            "--",
            ".",
            ...workspaceGitExcludedPathspecs,
          ],
          { maxOutputBytes: 32_000_000 },
        );
        if (patch.stdoutTruncated) {
          return yield* asFailure(
            "workspace_not_ready",
            "This thread has too many changes to merge in one operation.",
          );
        }
        if (patch.stdout.length === 0) {
          return { status: "already_merged" as const, branch, conflictPaths: [] };
        }
        const applied = yield* runGit(
          "workspaceExecution.applySharedWorkspacePatch",
          repositoryRoot,
          ["apply", "--binary", "--whitespace=nowarn"],
          { allowNonZeroExit: true, stdin: patch.stdout },
        );
        if (applied.exitCode !== 0) {
          return yield* asFailure(
            "workspace_not_ready",
            "The shared project changed while this thread was merging. Retry after its changes settle.",
          );
        }
        return { status: "merged" as const, branch, conflictPaths: [] };
      }),
    );
  });

  const resolveConflicts: WorkspaceExecutionService["Service"]["resolveConflicts"] = Effect.fn(
    "WorkspaceExecutionService.resolveConflicts",
  )(function* (scope, input) {
    yield* requireMode(scope, input, "auto-accept-edits");
    const { worktreePath } = yield* ensureWorktree(scope, input);
    if (!(yield* isMergeInProgress(worktreePath))) {
      return yield* asFailure(
        "workspace_not_ready",
        "There is no merge in progress in this thread's isolated workspace.",
      );
    }
    const conflictPaths = yield* readUnmergedPaths(worktreePath);
    if (!input.paths.every((path) => conflictPaths.includes(path))) {
      return yield* asFailure(
        "workspace_not_ready",
        "Resolve only paths returned by t3_workspace_status or t3_workspace_merge.",
      );
    }
    const staged = yield* runGit("workspaceExecution.resolveConflicts", worktreePath, [
      "--literal-pathspecs",
      "add",
      "--",
      ...input.paths,
    ]);
    if (staged.exitCode !== 0) return yield* commandFailed("stage resolved conflict files");
    const remainingConflictPaths = yield* readUnmergedPaths(worktreePath);
    return { resolvedPaths: input.paths, remainingConflictPaths };
  });

  return WorkspaceExecutionService.of({
    readFile,
    writeFile,
    runCommand,
    status,
    merge,
    resolveConflicts,
  });
});

const isWithin = (path: Path.Path, candidate: string, root: string) => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

const parseNulPaths = (stdout: string) => stdout.split("\0").filter((value) => value.length > 0);

export const layer = Layer.effect(WorkspaceExecutionService, make);
