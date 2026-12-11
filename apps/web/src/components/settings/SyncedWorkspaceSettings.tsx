import {
  requiredScopesForServerSettingsPatch,
  sessionGrantsScope,
  type EnvironmentId,
  type SyncedWorkspace,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, Var, useGT, useLocale, useMessages } from "gt-react";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import type { EnvironmentPresentation } from "~/state/environments";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { projectEnvironment } from "~/state/projects";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentSessionState } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const workspaceScopes = requiredScopesForServerSettingsPatch({ syncedWorkspace: null });
const statusesAtom = environmentAtomList("settings-workspace-sync", (environmentId) =>
  projectEnvironment.workspaceSyncStatus({ environmentId, input: {} }),
);
const linkedNamesAtom = environmentAtomList("settings-workspace-peer-names", (environmentId) =>
  peerLinkEnvironment.names({ environmentId, input: {} }),
);

function WorkspaceStatusView({
  environments,
  peerLinkHostIds,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly peerLinkHostIds: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const knownIds = new Set(environments.map((env) => env.environmentId));
  const linkedNames = useAtomValue(linkedNamesAtom(environmentIdsKey(peerLinkHostIds)));
  const peerOnly = new Map<EnvironmentId, string>();
  for (const result of linkedNames) {
    if (result._tag !== "Success") continue;
    for (const link of result.value.links) {
      if (!knownIds.has(link.environmentId)) peerOnly.set(link.environmentId, link.label);
    }
  }
  const supportsSync = environments.filter(
    (env) => env.serverConfig?.environment.capabilities.syncedWorkspace === true,
  );
  const results = useAtomValue(
    statusesAtom(environmentIdsKey(supportsSync.map((env) => env.environmentId))),
  );
  const statuses = new Map(supportsSync.map((env, i) => [env.environmentId, results[i]]));
  const rows = environments.map((env) => {
    const result = statuses.get(env.environmentId);
    const status = result ? AsyncResult.getOrElse(result, () => null) : null;
    const connected = env.connection.phase === "connected";
    const config = env.serverConfig?.settings.syncedWorkspace;
    const hasCurrentStatus =
      status?.repository === config?.repository && status?.directory === config?.directory;
    const activeStatus = hasCurrentStatus ? status : null;
    const error =
      env.entry.enabled && connected && config
        ? result?._tag === "Failure"
          ? formatEnvironmentQueryError(result.cause, m)
          : (activeStatus?.error ?? null)
        : null;
    const label = !env.entry.enabled
      ? gt`Disabled`
      : !connected
        ? gt`Offline`
        : env.serverConfig?.environment.capabilities.syncedWorkspace !== true
          ? gt`Update needed`
          : !config
            ? gt`Not configured`
            : error
              ? gt`Needs attention`
              : activeStatus?.phase === "syncing"
                ? gt`Syncing`
                : activeStatus?.phase === "synced"
                  ? gt`Synced`
                  : gt`Waiting for first sync`;
    const current = connected && env.entry.enabled && !error && activeStatus?.phase === "synced";
    const variant = current ? "success" : error ? "warning" : "outline";
    return { env, status, config, label, current, error, variant } as const;
  });
  const first = rows[0];
  const allMatch =
    rows.length > 1 &&
    peerOnly.size === 0 &&
    linkedNames.every((result) => result._tag === "Success" && !result.waiting) &&
    first?.current &&
    first.status?.revision &&
    rows.every(
      (row) =>
        row.current &&
        row.config?.repository.toLowerCase() === first.config?.repository.toLowerCase() &&
        row.status?.revision === first.status?.revision,
    );
  const differentRevisions =
    new Set(
      rows.flatMap((row) => (row.current && row.status?.revision ? [row.status.revision] : [])),
    ).size > 1;
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return (
    <div className="space-y-3 px-3 py-3 sm:px-4">
      <div role="status" className="text-sm font-medium">
        {allMatch ? (
          <T>All machines matched at their last sync</T>
        ) : differentRevisions ? (
          <T>Machines last synced different revisions</T>
        ) : (
          <T>Workspace sync status</T>
        )}
      </div>
      {rows.length === 1 && peerOnly.size === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Only one machine is visible here. Connect another machine to compare sync status.</T>
        </p>
      ) : null}
      <ul className="divide-y divide-border/60">
        {rows.map(({ env, status, config, label, error, variant }) => (
          <li key={env.environmentId} className="grid gap-1 py-2">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">{env.label}</span>
              <Badge variant={variant} size="sm">
                {label}
              </Badge>
            </div>
            {config ? (
              <p className="break-all text-xs text-muted-foreground">
                {config.repository} · {config.directory}
              </p>
            ) : null}
            {status?.repository === config?.repository &&
            status?.directory === config?.directory &&
            status?.revision &&
            status.lastSyncedAt ? (
              <p className="text-xs text-muted-foreground">
                {gt`Last synced ${{ time: formatter.format(new Date(status.lastSyncedAt)) }}`}
                {" · "}
                <code>{status.revision.slice(0, 8)}</code>
                {config ? (
                  <>
                    {" · "}
                    <a
                      href={`https://github.com/${config.repository}/tree/${status.revision}`}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2"
                    >
                      <T>View checkpoint on GitHub</T>
                    </a>
                  </>
                ) : null}
              </p>
            ) : null}
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
          </li>
        ))}
        {[...peerOnly].map(([id, label]) => (
          <li key={id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span className="min-w-0 truncate">{label}</span>
            <Badge variant="outline" size="sm">
              <T>Connect to check sync</T>
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

function WorkspaceForm({
  environment,
  initial,
}: {
  readonly environment: EnvironmentPresentation;
  readonly initial: SyncedWorkspace | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [repository, setRepository] = useState(initial?.repository ?? "");
  const [directory, setDirectory] = useState(initial?.directory ?? "");
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const { data: session } = useEnvironmentSessionState(environment.environmentId);
  const save = useUpdateEnvironmentSettings(environment.environmentId);
  const sync = useAtomCommand(projectEnvironment.syncWorkspace, { reportFailure: false });
  const permitted =
    environment.connection.phase === "connected" &&
    session !== null &&
    workspaceScopes.every((scope) => sessionGrantsScope(session, scope));
  const changed =
    repository.trim() !== (initial?.repository ?? "") ||
    directory.trim() !== (initial?.directory ?? "");
  const syncNow = async () => {
    setWorking(true);
    setResult(gt`Syncing workspace…`);
    const outcome = await sync({ environmentId: environment.environmentId, input: {} });
    setResult(
      outcome._tag === "Success"
        ? gt`Workspace synced.`
        : (thrownErrorMessage(squashAtomCommandFailure(outcome), m) ?? gt`Workspace sync failed.`),
    );
    setWorking(false);
  };
  const saveWorkspace = (value: SyncedWorkspace | null) => {
    setWorking(true);
    setResult(null);
    save(
      { syncedWorkspace: value },
      {
        onFailed: () => setWorking(false),
        onSaved: () => {
          setWorking(false);
          if (value !== null) void syncNow();
        },
      },
    );
  };
  return (
    <form
      className="space-y-3 px-3 py-3 sm:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (permitted && changed && !working)
          saveWorkspace({
            repository: repository.trim().toLowerCase(),
            directory: directory.trim(),
          });
      }}
    >
      <div className="text-sm font-medium">{environment.label}</div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-xs text-muted-foreground">
          <T>Private GitHub repository</T>
          <Input
            required
            value={repository}
            onChange={(event) => setRepository(event.currentTarget.value)}
            placeholder="org/workspace"
            disabled={!permitted || working}
          />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          <T>Absolute folder path on this machine</T>
          <Input
            required
            value={directory}
            onChange={(event) => setDirectory(event.currentTarget.value)}
            disabled={!permitted || working}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!permitted || working || !changed}>
          <T>Save workspace</T>
        </Button>
        {initial !== null ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!permitted || working || changed}
              onClick={() => void syncNow()}
            >
              <T>Sync now</T>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!permitted || working}
              onClick={() => saveWorkspace(null)}
            >
              <T>Stop syncing</T>
            </Button>
          </>
        ) : null}
        <span role="status" className="text-xs text-muted-foreground">
          {result}
        </span>
      </div>
    </form>
  );
}

export function SyncedWorkspaceSettings({
  environments,
  peerLinkHostIds,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly peerLinkHostIds: ReadonlyArray<EnvironmentId>;
}) {
  const { id, title } = useSearchableSetting()("synced-workspace");
  const eligible = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.syncedWorkspace === true,
  );
  if (environments.length === 0) return null;
  return (
    <SettingsSection
      id={id}
      title={title}
      description={
        <T>
          Use the same private GitHub repository on each machine and choose a local folder on each.
          Files in those folders are shared with everyone who can read the repository. Sign in with{" "}
          <Var>{<code>gh auth login</code>}</Var> on each machine first.
        </T>
      }
    >
      <WorkspaceStatusView environments={environments} peerLinkHostIds={peerLinkHostIds} />
      {eligible.map((environment) => {
        const initial = environment.serverConfig?.settings.syncedWorkspace ?? null;
        return (
          <WorkspaceForm
            key={environment.environmentId}
            environment={environment}
            initial={initial}
          />
        );
      })}
    </SettingsSection>
  );
}
