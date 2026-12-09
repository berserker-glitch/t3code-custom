import {
  CommandId,
  ProjectId,
  type SyncedWorkspace as WorkspaceConfig,
  type SyncedWorkspaceStatus,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Path from "effect/Path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
    readonly status: Stream.Stream<SyncedWorkspaceStatus>;
    readonly requestAfterTurn: (cwd: string) => Effect.Effect<void>;
  }
>()("t3/workspace/SyncedWorkspace") {}

function workspaceStatus(config: WorkspaceConfig | null): SyncedWorkspaceStatus {
  return {
    phase: config ? "waiting" : "disabled",
    repository: config?.repository ?? null,
    directory: config?.directory ?? null,
    revision: null,
    lastSyncedAt: null,
    error: null,
  };
}

function sameConfig(status: SyncedWorkspaceStatus, config: WorkspaceConfig) {
  return status.repository === config.repository && status.directory === config.directory;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const server = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const wake = yield* Queue.sliding<void>(1);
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
        );
      },
      catch: (error) =>
        new SyncError({
          reason: error instanceof Error ? error.message.slice(0, 240) : "Workspace sync failed.",
        }),
    });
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
    return { revision: result.revision, projects: registration.projects };
  });

  const sync = Effect.fn("SyncedWorkspace.sync")(function* () {
    const config = (yield* settings.getSettings.pipe(
      Effect.mapError(() => new SyncError({ reason: "Could not read workspace settings." })),
    )).syncedWorkspace;
    if (!config) return yield* new SyncError({ reason: "Workspace sync is off." });
    yield* SubscriptionRef.update(status, (current) => ({
      ...(sameConfig(current, config) ? current : workspaceStatus(config)),
      phase: "syncing" as const,
      error: null,
    }));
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
    yield* SubscriptionRef.update(status, (current) =>
      sameConfig(current, config)
        ? { ...current, phase: "synced" as const, revision: result.revision, lastSyncedAt }
        : current,
    );
    return result;
  }, lock.withPermits(1));

  const requestAfterTurn = Effect.fn("SyncedWorkspace.requestAfterTurn")(function* (cwd: string) {
    const configured = (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null)))
      ?.syncedWorkspace;
    if (configured && syncRelativePath(configured.directory, cwd) !== null)
      yield* Queue.offer(wake, undefined);
  });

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
          )
        : Stream.empty,
    ),
    Stream.runDrain,
    Effect.ignoreCause({ log: true }),
    forkParked,
  );

  return SyncedWorkspace.of({ sync, status: SubscriptionRef.changes(status), requestAfterTurn });
});

export const layer = Layer.effect(SyncedWorkspace, make);
