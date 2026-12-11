import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { syncedWorkspaceProjectPath } from "@t3tools/client-runtime/state/project-grouping";
import {
  isScratchProject,
  workspaceProjectSyncLabel,
  workspaceProjectSyncLines,
  workspaceStatusForConfig,
} from "@t3tools/client-runtime/state/projects";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly workspaceProject?: Parameters<typeof isScratchProject>[0] | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const workspace = serverConfig?.settings.syncedWorkspace;
  const projectPath =
    props.workspaceProject &&
    !isScratchProject(props.workspaceProject, serverConfig?.scratchWorkspaceRoot)
      ? syncedWorkspaceProjectPath(workspace, props.workspaceProject.workspaceRoot, {
          includeRoot: true,
        })
      : null;
  const supportsSync =
    serverConfig?.environment.capabilities.syncedWorkspaceProjectProgress === true;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const syncResult = useAtomValue(
    projectEnvironment.workspaceProjectSyncStatus(
      environmentId,
      supportsSync && canRead ? projectPath : null,
    ),
  );
  const syncStatus =
    syncResult._tag !== "Failure"
      ? workspaceStatusForConfig(
          AsyncResult.getOrElse(syncResult, () => null),
          workspace,
        )
      : null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const syncLabel = !supportsSync
    ? gt`Update needed`
    : !canRead || syncResult._tag === "Failure"
      ? gt`Sync status unavailable`
      : workspaceProjectSyncLabel(syncStatus, m);
  const syncItem =
    projectPath === null
      ? null
      : {
          id: "thread-workspace-sync",
          title: gt`Workspace sync`,
          icon: "arrow.clockwise",
          subtitle: syncLabel,
          onPress: () =>
            Dialog.alert(
              gt`Workspace sync`,
              [
                syncLabel,
                ...workspaceProjectSyncLines(syncStatus?.project, m),
                ...(props.cwd && props.workspaceProject?.workspaceRoot !== props.cwd
                  ? [gt`Counts are for the project folder.`]
                  : []),
                ...(syncStatus?.error ? [syncStatus.error] : []),
              ].join("\n"),
            ),
        };
  const workspaceMenu: AppBarMenu | null =
    syncItem === null
      ? gitMenu
      : gitMenu
        ? { ...gitMenu, items: [...gitMenu.items, syncItem] }
        : { title: syncItem.title, icon: "arrow.clockwise", items: [syncItem] };
  const menus = [workspaceMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
