import {
  CommandId,
  ProjectId,
  type SyncedWorkspace as WorkspaceConfig,
  type SyncedWorkspaceProjectProgress,
  type SyncedWorkspaceStatus,
  type WorkspaceSyncWake,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Path from "effect/Path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import { watchDirectoryPath } from "../watchDirectoryReplacements.ts";
import {
  resolveSyncRoot,
  syncRelativePath,
  syncWorkspace,
  verifyPrivateWorkspace,
} from "./workspaceSyncGit.ts";

class SyncError extends Schema.TaggedError<SyncError>()("WorkspaceSyncError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

type WorkspaceProject = { readonly relativePath: string; readonly projectId: ProjectId };

export class SyncedWorkspace extends Context.Service<
  SyncedWorkspace,
  {
    readonly sync: () => Effect.Effect<
      {
        readonly revision: string;
        readonly projects: ReadonlyArray<WorkspaceProject>;
      },
      SyncError
    >;
    readonly status: (projectPath?: string) => Stream.Stream<SyncedWorkspaceStatus>;
    readonly published: Stream.Stream<WorkspaceSyncWake>;
    readonly requestAfterPush: (hint: WorkspaceSyncWake) => Effect.Effect<void>;
    readonly requestAfterTurn: (cwd: string) => Effect.Effect<void>;
  }
>()("t3/workspace/SyncedWorkspace") {}

type WorkspaceStatus = Omit<SyncedWorkspaceStatus, "project"> & {
  readonly progress: ReadonlyMap<string, SyncedWorkspaceProjectProgress>;
};

function workspaceStatus(config: WorkspaceConfig | null): WorkspaceStatus {
  return {
    phase: config ? "waiting" : "disabled",
    repository: config?.repository ?? null,
    directory: config?.directory ?? null,
    revision: null,
    lastSyncedAt: null,
    error: null,
    progress: new Map(),
  };
}

function sameConfig(status: SyncedWorkspaceStatus, config: WorkspaceConfig) {
  return status.repository === config.repository && status.directory === config.directory;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const server = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const wake = yield* Queue.sliding<void>(1);
  const published = yield* Queue.sliding<WorkspaceSyncWake>(1);
  const status = yield* SubscriptionRef.make(workspaceStatus(null));
  let registration: {
    readonly key: string;
    readonly projects: ReadonlyArray<WorkspaceProject>;
  } | null = null;

  const syncConfigured = Effect.fn("SyncedWorkspace.syncConfigured")(function* (
    config: WorkspaceConfig,
  ) {
    const snapshot = yield* projects.snapshot.pipe(
      Effect.mapError(() => new SyncError({ reason: "Could not read workspace projects." })),
    );
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const result = yield* Effect.tryPromise({
      try: async (signal) => {
        const root = await resolveSyncRoot(config.directory, server.baseDir);
        await verifyPrivateWorkspace(config, server.stateDir, signal);
        return syncWorkspace(
          { ...config, directory: root },
          server.baseDir,
          server.stateDir,
          signal,
          snapshot.projects.map((project) => project.workspaceRoot),
          (changes) =>
            runPromise(
              SubscriptionRef.update(status, (current) => {
                if (!sameConfig(current, config)) return current;
                const progress = new Map(current.progress);
                for (const [project, pending] of changes) {
                  const previous = progress.get(project);
                  progress.set(project, {
                    fileTree: previous?.fileTree ?? null,
                    checkpointFiles: previous?.checkpointFiles ?? null,
                    ...pending,
                  });
                }
                return { ...current, progress };
              }),
              { signal },
            ),
        );
      },
      catch: (error) =>
        new SyncError({
          reason: error instanceof Error ? error.message.slice(0, 240) : "Workspace sync failed.",
        }),
    });
    if (result.published) {
      yield* Queue.offer(published, { repository: config.repository, revision: result.revision });
    }
    const key = config.repository + "\0" + config.directory + "\0" + result.revision;
    if (registration?.key !== key) {
      const entries = [];
      for (const relative of result.projects) {
        const workspaceRoot = path.join(result.root, relative);
        const id = yield* random
          .uuidV4()
          .pipe(
            Effect.mapError(() => new SyncError({ reason: "Could not allocate a project id." })),
          );
        const projectId = yield* projects
          .bootstrap({
            commandId: CommandId.make("workspace-sync:" + id),
            projectId: ProjectId.make(id),
            workspaceRoot,
            title: path.basename(relative),
          })
          .pipe(
            Effect.map(({ project }) => project.id),
            Effect.catchTags({
              ProjectConflictError: (error) => Effect.succeed(error.conflictingProjectId),
            }),
            Effect.mapError(
              () => new SyncError({ reason: "Could not register a synced project." }),
            ),
          );
        entries.push({ relativePath: relative.normalize("NFC"), projectId });
      }
      registration = { key, projects: entries };
    }
    return {
      revision: result.revision,
      projects: registration.projects,
      checkpoints: result.checkpoints,
    };
  });

  const sync = Effect.fn("SyncedWorkspace.sync")(function* () {
    const config = (yield* settings.getSettings.pipe(
      Effect.mapError(() => new SyncError({ reason: "Could not read workspace settings." })),
    )).syncedWorkspace;
    if (!config) return yield* new SyncError({ reason: "Workspace sync is off." });
    yield* SubscriptionRef.update(status, (current) => {
      const active = sameConfig(current, config) ? current : workspaceStatus(config);
      return {
        ...active,
        phase: "syncing" as const,
        error: null,
        progress: new Map(
          Array.from(active.progress, ([project, checkpoint]) => [
            project,
            { ...checkpoint, pendingUpload: null, pendingApply: null },
          ]),
        ),
      };
    });
    const result = yield* syncConfigured(config).pipe(
      Effect.tapError((error) =>
        SubscriptionRef.update(status, (current) =>
          sameConfig(current, config)
            ? { ...current, phase: "error" as const, error: error.reason }
            : current,
        ),
      ),
    );
    const lastSyncedAt = DateTime.formatIso(yield* DateTime.now);
    const progress = new Map(
      Array.from(result.checkpoints, ([project, checkpoint]) => [
        project,
        { ...checkpoint, pendingUpload: 0, pendingApply: 0 },
      ]),
    );
    yield* SubscriptionRef.update(status, (current) =>
      sameConfig(current, config)
        ? {
            ...current,
            phase: "synced" as const,
            revision: result.revision,
            lastSyncedAt,
            progress,
          }
        : current,
    );
    return { revision: result.revision, projects: result.projects };
  }, lock.withPermits(1));

  const requestAfterTurn = Effect.fn("SyncedWorkspace.requestAfterTurn")(function* (cwd: string) {
    const configured = (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null)))
      ?.syncedWorkspace;
    if (configured && syncRelativePath(configured.directory, cwd) !== null)
      yield* Queue.offer(wake, undefined);
  });

  const requestAfterPush = Effect.fn("SyncedWorkspace.requestAfterPush")(function* (
    hint: WorkspaceSyncWake,
  ) {
    const current = yield* SubscriptionRef.get(status);
    if (
      current.repository?.toLowerCase() === hint.repository.toLowerCase() &&
      (current.revision !== hint.revision || current.phase === "error")
    ) {
      yield* Queue.offer(wake, undefined);
    }
  });

  const watchEdits = (config: WorkspaceConfig) =>
    watchDirectoryPath(
      config.directory,
      Effect.tryPromise({
        try: () => resolveSyncRoot(config.directory, server.baseDir),
        catch: () => new SyncError({ reason: "Could not watch the synced workspace." }),
      }).pipe(
        Effect.map((root) =>
          fs
            .watch(root, {
              recursive: true,
              onReady: () => {
                Queue.offerUnsafe(wake, undefined);
              },
            })
            .pipe(
              Stream.filter(
                ({ path: changed }) => syncRelativePath(root, path.resolve(root, changed)) !== null,
              ),
              Stream.as(undefined),
              Stream.debounce("750 millis"),
            ),
        ),
        Stream.unwrap,
        Stream.ignoreCause,
      ),
      Effect.succeed(false),
    ).pipe(Stream.tap(() => Queue.offer(wake, undefined)));

  const changes = yield* settings.subscribeChanges;
  yield* Stream.concat(Stream.fromEffect(settings.getSettings), changes).pipe(
    Stream.map((next) => next.syncedWorkspace),
    Stream.changesWith((a, b) => a?.directory === b?.directory && a?.repository === b?.repository),
    Stream.tap((config) => SubscriptionRef.set(status, workspaceStatus(config))),
    Stream.switchMap((config) =>
      config
        ? Stream.fromEffect(
            sync().pipe(
              Effect.catch((error) => Effect.logDebug(error.reason)),
              Effect.andThen(Queue.take(wake).pipe(Effect.timeoutOption("60 seconds"))),
              Effect.forever,
            ),
          ).pipe(Stream.drainFork(watchEdits(config)))
        : Stream.empty,
    ),
    Stream.runDrain,
    Effect.ignoreCause({ log: true }),
    forkParked,
  );

  return SyncedWorkspace.of({
    sync,
    status: (projectPath) =>
      SubscriptionRef.changes(status).pipe(
        Stream.map(({ progress, ...overview }) =>
          projectPath === undefined
            ? overview
            : { ...overview, project: progress.get(projectPath.normalize("NFC")) ?? null },
        ),
      ),
    published: Stream.fromQueue(published),
    requestAfterPush,
    requestAfterTurn,
  });
});

export const layer = Layer.effect(SyncedWorkspace, make);
