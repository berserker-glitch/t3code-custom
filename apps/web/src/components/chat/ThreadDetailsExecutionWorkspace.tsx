import type { EnvironmentId, OrchestrationV2ExecutionTarget } from "@t3tools/contracts";
import { syncedWorkspaceProjectPath } from "@t3tools/client-runtime/state/project-grouping";
import { useGT } from "gt-react";
import { useId } from "react";

import { useProject } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { Badge } from "../ui/badge";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsWorkspaceSync } from "./ThreadDetailsWorkspaceSync";

export function ThreadDetailsExecutionWorkspace({
  providerEnvironmentId,
  target,
  showWorkspaceSync,
}: {
  readonly providerEnvironmentId: EnvironmentId;
  readonly target: OrchestrationV2ExecutionTarget;
  readonly showWorkspaceSync: boolean;
}) {
  const gt = useGT();
  const headingId = useId();
  const { environments } = useEnvironments();
  const provider = environments.find((entry) => entry.environmentId === providerEnvironmentId);
  const environment = environments.find((entry) => entry.environmentId === target.environmentId);
  const project = useProject(scopeProjectRef(target.environmentId, target.projectId));
  const connected = environment?.connection.phase === "connected";
  const workspacePath =
    target.workspacePath ??
    (environment?.serverConfig && project
      ? syncedWorkspaceProjectPath(
          environment.serverConfig.settings.syncedWorkspace,
          project.workspaceRoot,
          { includeRoot: true },
        )
      : null);

  return (
    <ThreadDetailsSection headingId={headingId} title={gt`Execution workspace`} separated={false}>
      <div className="grid gap-1 px-2.5 pb-1 text-xs text-muted-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          <span>{gt`Provider`}</span>
          <Badge variant="outline" size="sm">
            {provider?.label ?? providerEnvironmentId}
          </Badge>
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <span>{gt`Files`}</span>
          <Badge variant={connected ? "success" : "outline"} size="sm">
            {environment?.label ?? target.environmentId}
          </Badge>
          <span className="truncate">{project?.title ?? target.projectId}</span>
        </div>
        <p>
          {connected
            ? gt`The selected model runs on the provider machine and edits a private Git checkout here. Merge it to update the shared project.`
            : gt`This machine is offline. Reconnect it before asking the thread to continue editing.`}
        </p>
        {environment && !connected ? (
          <p>{gt`Reconnect ${environment.label} to continue this workspace.`}</p>
        ) : null}
        {showWorkspaceSync && workspacePath === null ? (
          <p>
            {gt`This project is outside the configured synced directory. Its files stay on the selected machine.`}
          </p>
        ) : null}
      </div>
      {!showWorkspaceSync || workspacePath === null ? null : (
        <ThreadDetailsWorkspaceSync
          environmentId={target.environmentId}
          projectPath={workspacePath}
          separateCheckout
        />
      )}
    </ThreadDetailsSection>
  );
}
