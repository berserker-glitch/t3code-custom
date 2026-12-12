import { useAtomValue } from "@effect/atom-react";
import { sameSyncedWorkspace } from "@t3tools/client-runtime/state/project-grouping";
import {
  workspaceProjectSyncLabel,
  workspaceProjectSyncLines,
  workspaceStatusForConfig,
} from "@t3tools/client-runtime/state/projects";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useId } from "react";

import { useEnvironments } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentsWithScope } from "../../state/session";
import { Badge } from "../ui/badge";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const statusesAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [projectPath, ids] = JSON.parse(key) as [string, EnvironmentId[]];
    return new Map(
      ids.map((id) => [id, get(projectEnvironment.workspaceProjectSyncStatus(id, projectPath))]),
    );
  }).pipe(Atom.withLabel(`thread-details:workspace-sync:${key}`)),
);

export function ThreadDetailsWorkspaceSync({
  environmentId,
  projectPath,
  separateCheckout,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectPath: string;
  readonly separateCheckout: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const headingId = useId();
  const { environments } = useEnvironments();
  const source = environments.find((env) => env.environmentId === environmentId);
  const workspace = source?.serverConfig?.settings.syncedWorkspace;
  const members = environments.filter(
    (env) =>
      env.environmentId === environmentId ||
      sameSyncedWorkspace(workspace, env.serverConfig?.settings.syncedWorkspace),
  );
  const readable = useEnvironmentsWithScope(members, AuthOrchestrationReadScope);
  const results = useAtomValue(
    statusesAtom(
      JSON.stringify([
        projectPath,
        members.flatMap((env) =>
          env.entry.enabled &&
          env.connection.phase === "connected" &&
          env.serverConfig?.environment.capabilities.syncedWorkspaceProjectProgress === true &&
          readable.has(env.environmentId)
            ? [env.environmentId]
            : [],
        ),
      ]),
    ),
  );
  if (!source || !workspace) return null;

  const rows = members.map((env) => {
    const result = results.get(env.environmentId);
    const candidate = result ? AsyncResult.getOrElse(result, () => null) : null;
    const config = env.serverConfig?.settings.syncedWorkspace;
    const status = result?._tag === "Failure" ? null : workspaceStatusForConfig(candidate, config);
    const unavailable = !env.entry.enabled
      ? gt`Disabled`
      : env.connection.phase !== "connected"
        ? gt`Offline`
        : env.serverConfig?.environment.capabilities.syncedWorkspaceProjectProgress !== true
          ? gt`Update needed`
          : !readable.has(env.environmentId) || result?._tag === "Failure"
            ? gt`Sync status unavailable`
            : null;
    return { env, status, unavailable };
  });
  const current = rows.find((row) => row.env.environmentId === environmentId);
  const status = current?.status ?? null;
  const checkpoint = status?.project?.fileTree;
  const matching = rows.filter(
    (row) =>
      checkpoint &&
      row.unavailable === null &&
      row.status?.phase === "synced" &&
      row.status.project?.fileTree === checkpoint,
  ).length;
  const incomplete = status?.phase === "synced" && checkpoint && matching < rows.length;
  const label =
    current?.unavailable ??
    (incomplete
      ? gt`Machines at this checkpoint: ${{ matching }} of ${{ total: rows.length }}`
      : workspaceProjectSyncLabel(status, m));
  const variant =
    status?.phase === "error" || incomplete
      ? "warning"
      : status?.phase === "synced" && checkpoint && !current?.unavailable
        ? "success"
        : "outline";

  return (
    <ThreadDetailsSection headingId={headingId} title={gt`Workspace sync`} separated={false}>
      <div className="grid gap-1 px-2.5 pb-1 text-xs text-muted-foreground">
        <div role="status" className="grid gap-1">
          <div>
            <Badge variant={variant} size="sm">
              {label}
            </Badge>
          </div>
          {workspaceProjectSyncLines(status?.project, m).map((line) => (
            <p key={line}>{line}</p>
          ))}
          {status?.error ? <p className="break-words text-destructive">{status.error}</p> : null}
        </div>
        {separateCheckout ? (
          <p>
            <T>Counts are for the project folder. This thread uses a separate checkout.</T>
          </p>
        ) : null}
        {rows.length > 1 ? (
          <details className="pt-1">
            <summary className="cursor-pointer">
              {checkpoint && !incomplete
                ? gt`Machines at this checkpoint: ${{ matching }} of ${{ total: rows.length }}`
                : gt`Workspace machines`}
            </summary>
            <ul data-thread-details-sync-machines className="grid gap-1.5 pt-1.5">
              {rows.map((row) => (
                <li key={row.env.environmentId} className="flex justify-between gap-2">
                  <span className="min-w-0 truncate" aria-label={row.env.label}>
                    {row.env.label}
                  </span>
                  <span className="shrink-0">
                    {row.unavailable ??
                      (row.status?.phase === "synced" &&
                      row.status.project?.fileTree &&
                      checkpoint &&
                      row.status.project.fileTree !== checkpoint
                        ? gt`Different checkpoint`
                        : workspaceProjectSyncLabel(row.status, m))}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
