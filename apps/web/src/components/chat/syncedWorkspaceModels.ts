import {
  resolveProjectProviderInstanceEnabled,
  supportsWorkspaceExecution,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { sameSyncedWorkspace } from "@t3tools/client-runtime/state/project-grouping";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { getAppModelOptionsForInstance, type AppModelOption } from "../../modelSelection";
import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import type { EnvironmentPresentation } from "../../state/environments";
import type { EnvironmentOption } from "../BranchToolbar.logic";

export type SyncedWorkspaceModelTarget = Pick<
  EnvironmentOption,
  "environmentId" | "projectId" | "syncedPath" | "label"
>;

export interface SyncedWorkspaceModelSource {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly environmentLabel: string;
  readonly entry: ProviderInstanceEntry;
  readonly models: ReadonlyArray<AppModelOption>;
}

export interface SyncedWorkspaceModelPicker {
  readonly activeEnvironmentLabel: string;
  readonly sources: ReadonlyArray<SyncedWorkspaceModelSource>;
  readonly onSelect: (
    environmentId: EnvironmentId,
    projectId: ProjectId | null,
    selection: ModelSelection,
  ) => void;
}

/** Other linked machines with this environment's synced workspace, for a no-project chat. */
export function syncedWorkspaceEnvironmentTargets(
  environments: ReadonlyArray<EnvironmentPresentation>,
  activeEnvironmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentOption[] {
  const active = environments.find(
    (environment) => environment.environmentId === activeEnvironmentId,
  );
  const workspace = active?.serverConfig?.settings.syncedWorkspace;
  if (!workspace) return [];
  return environments.flatMap((environment) => {
    const other = environment.serverConfig?.settings.syncedWorkspace;
    if (!sameSyncedWorkspace(workspace, other)) return [];
    return [
      {
        environmentId: environment.environmentId,
        projectId: null,
        syncedPath: "",
        label: environment.label,
        isPrimary: environment.environmentId === primaryEnvironmentId,
        pinned: environment.pinned === true,
        machine: resolveEnvironmentMachineKind(environment.serverConfig ?? null),
      },
    ];
  });
}

export function syncedWorkspaceModelSources(
  targets: ReadonlyArray<SyncedWorkspaceModelTarget>,
  activeEnvironmentId: EnvironmentId,
  environments: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
  providers: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
  clientSettings: Parameters<typeof getAppModelOptionsForInstance>[0],
  requiresExecutionTools: boolean,
): SyncedWorkspaceModelSource[] {
  return targets.flatMap((target) => {
    if (target.environmentId === activeEnvironmentId || target.syncedPath === undefined) return [];
    const environment = environments.get(target.environmentId);
    const settings = environment?.serverConfig?.settings;
    if (
      !environment?.entry.enabled ||
      environment.connection.phase !== "connected" ||
      !settings?.syncedWorkspace
    )
      return [];
    const cwd = resolveWorkspaceFilePath(target.syncedPath, settings.syncedWorkspace.directory);
    const resolved = resolveProvidersForCwd(providers.get(target.environmentId) ?? [], cwd);
    return deriveProviderInstanceEntries(resolved).flatMap((entry) => {
      if (requiresExecutionTools && !supportsWorkspaceExecution(entry.driverKind)) return [];
      const enabled = resolveProjectProviderInstanceEnabled(
        settings,
        target.projectId,
        entry.instanceId,
      );
      const instance = { ...entry, enabled };
      if (!isProviderInstancePickerReady(instance)) return [];
      const models = getAppModelOptionsForInstance(
        mergeEnvironmentSettings(settings, clientSettings),
        instance,
      );
      if (!models.length) return [];
      return [
        {
          environmentId: target.environmentId,
          projectId: target.projectId,
          environmentLabel: environment.label,
          entry: instance,
          models,
        },
      ];
    });
  });
}
