import {
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { getAppModelOptionsForInstance, type AppModelOption } from "../../modelSelection";
import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import type { EnvironmentPresentation } from "../../state/environments";
import type { EnvironmentOption } from "../BranchToolbar.logic";

export interface SyncedWorkspaceModelSource {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly entry: ProviderInstanceEntry;
  readonly models: ReadonlyArray<AppModelOption>;
}

export interface SyncedWorkspaceModelPicker {
  readonly activeEnvironmentLabel: string;
  readonly sources: ReadonlyArray<SyncedWorkspaceModelSource>;
  readonly onSelect: (environmentId: EnvironmentId, selection: ModelSelection) => void;
}

export function syncedWorkspaceModelSources(
  targets: ReadonlyArray<EnvironmentOption>,
  activeEnvironmentId: EnvironmentId,
  environments: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
  providers: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
  clientSettings: Parameters<typeof getAppModelOptionsForInstance>[0],
): SyncedWorkspaceModelSource[] {
  return targets.flatMap((target) => {
    if (target.environmentId === activeEnvironmentId || target.syncedPath === undefined) return [];
    const environment = environments.get(target.environmentId);
    const settings = environment?.serverConfig?.settings;
    if (!environment || !settings?.syncedWorkspace) return [];
    const root = settings.syncedWorkspace.directory.replace(/[\\/]+$/, "");
    const cwd =
      root +
      (root.includes("\\") ? "\\" : "/") +
      (root.includes("\\") ? target.syncedPath.replaceAll("/", "\\") : target.syncedPath);
    const resolved = resolveProvidersForCwd(providers.get(target.environmentId) ?? [], cwd);
    return deriveProviderInstanceEntries(resolved).flatMap((entry) => {
      if (!resolveProjectProviderInstanceEnabled(settings, target.projectId, entry.instanceId))
        return [];
      const models = getAppModelOptionsForInstance(
        mergeEnvironmentSettings(settings, clientSettings),
        entry,
      );
      if (!models.length) return [];
      return [
        {
          environmentId: target.environmentId,
          environmentLabel: environment.label,
          entry: {
            ...entry,
            enabled: true,
            displayName: entry.displayName + " · " + environment.label,
            isAvailable: entry.isAvailable && environment.connection.phase === "connected",
          },
          models,
        },
      ];
    });
  });
}
