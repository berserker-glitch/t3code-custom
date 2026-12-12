import type {
  EditorId,
  EnvironmentId,
  ProjectId,
  ProjectScript,
  OrchestrationV2ExecutionTarget,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  sameSyncedWorkspace,
  syncedWorkspaceProjectPath,
} from "@t3tools/client-runtime/state/project-grouping";

import type { ComposerThreadTarget, DraftId } from "../../composerDraftStore";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { type EnvMode, type EnvironmentOption } from "../BranchToolbar.logic";
import { BranchToolbar } from "../BranchToolbar";
import GitActionsControl from "../GitActionsControl";
import ProjectScriptsControl, { type ProjectScriptActionResult } from "../ProjectScriptsControl";
import { T, Var } from "gt-react";
import { useState, type ComponentProps, type ReactNode } from "react";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { OpenInPicker } from "./OpenInPicker";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadAutomationsPanel } from "./ThreadAutomationsPanel";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { ThreadRepositorySections } from "./ThreadRepositorySections";
import { ThreadServersPanel } from "./ThreadServersPanel";
import {
  ThreadDetailsContext,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "./ThreadDetailsUsage";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";
import { ThreadDetailsWorkspaceSync } from "./ThreadDetailsWorkspaceSync";
import { ThreadDetailsExecutionWorkspace } from "./ThreadDetailsExecutionWorkspace";
import { useRightPanelStore } from "../../rightPanelStore";
import type { TaskListPlan } from "../../session-logic";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import {
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  THREAD_DETAILS_ITEMS,
  type ThreadDetailsBlockId,
} from "./threadDetailsItems";
import { ThreadDetailsBlocks } from "./ThreadDetailsBlocks";
import { useClientSettings } from "../../hooks/useSettings";
import { useProject, useProjects, useServerConfigs } from "../../state/entities";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { ThreadDetailsThreadPrRows } from "./ThreadDetailsPrRows";
import { cn } from "../../lib/utils";
import { MessagesSquare, SlidersHorizontalIcon } from "lucide-react";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { Menu, MenuPopup } from "../ui/menu";

interface ThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "anchor" | "handle"
> {
  forceNewWorktree?: boolean;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  executionTarget?: OrchestrationV2ExecutionTarget | null;
  worktreePath: string | null;
  isServerThread: boolean;
  draftId?: DraftId;
  composerDraftTarget: ComposerThreadTarget;
  activeProjectName: string | undefined;
  activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  preferredScriptId: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  showOpenInPicker: boolean;
  openInShortcutEnabled: boolean;
  gitCwd: string | null;
  workspaceMutationId: string | null;
  isGitRepo: boolean;
  /** False when no worktree can come from this folder, so it offers no workspace modes. */
  offersWorkspaceModes: boolean;
  envLocked: boolean;
  availableEnvironments: readonly EnvironmentOption[];
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest: () => void;
  onOpenChanges?: () => void;
  onRunProjectScript: (script: ProjectScript) => void;
  onAddProjectScript: ComponentProps<typeof ProjectScriptsControl>["onAddScript"];
  onUpdateProjectScript: ComponentProps<typeof ProjectScriptsControl>["onUpdateScript"];
  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  usage: ThreadDetailsUsageInput;
  taskList: TaskListPlan | null;
}

export function ThreadDetailsPanel(props: ThreadDetailsPanelProps) {
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const order = useClientSettings(resolveThreadDetailsOrder);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const t3File = useT3ProjectFileState(
    props.environmentId,
    props.activeProjectScripts && visible.scripts ? props.gitCwd : null,
  );
  const activeThreadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const project = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const executionTarget = props.executionTarget ?? null;
  const executionProject = useProject(
    executionTarget
      ? scopeProjectRef(executionTarget.environmentId, executionTarget.projectId)
      : null,
  );
  const serverConfigs = useServerConfigs();
  const serverConfig = serverConfigs.get(props.environmentId);
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const localEnvironmentHasSnapshot = useEnvironmentShellHasSnapshot(localEnvironmentId);
  const localEnvironment = localEnvironmentId ? serverConfigs.get(localEnvironmentId) : undefined;
  const projects = useProjects();
  const { environments } = useEnvironments();
  const sourceGitEnvironmentId = executionTarget?.environmentId ?? props.environmentId;
  const sourceGitProject = executionTarget ? executionProject : project;
  const sourceGitWorkspace = serverConfigs.get(sourceGitEnvironmentId)?.settings.syncedWorkspace;
  const sourceGitWorkspacePath =
    executionTarget?.workspacePath ??
    (sourceGitProject && sourceGitWorkspace
      ? syncedWorkspaceProjectPath(sourceGitWorkspace, sourceGitProject.workspaceRoot, {
          includeRoot: true,
        })
      : null);
  const localSyncedWorkspace = localEnvironment?.settings.syncedWorkspace;
  const matchingLocalGitProjects =
    localEnvironmentId &&
    sourceGitWorkspace &&
    localSyncedWorkspace &&
    sourceGitWorkspacePath !== null &&
    sameSyncedWorkspace(sourceGitWorkspace, localSyncedWorkspace)
      ? projects.filter(
          (candidate) =>
            candidate.environmentId === localEnvironmentId &&
            syncedWorkspaceProjectPath(localSyncedWorkspace, candidate.workspaceRoot, {
              includeRoot: true,
            }) === sourceGitWorkspacePath,
        )
      : [];
  const localGitProject =
    localEnvironmentId === sourceGitEnvironmentId
      ? sourceGitProject
      : matchingLocalGitProjects.length === 1
        ? (matchingLocalGitProjects[0] ?? null)
        : null;
  const routeGitToLocalMachine =
    executionTarget !== null ||
    sourceGitEnvironmentId !== localEnvironmentId ||
    sourceGitWorkspacePath !== null;
  const gitActionsUseProjectRoot =
    executionTarget !== null || localEnvironmentId !== sourceGitEnvironmentId;
  const gitActionEnvironmentId = routeGitToLocalMachine
    ? localGitProject
      ? localEnvironmentId
      : null
    : props.environmentId;
  const gitActionProject = routeGitToLocalMachine ? localGitProject : project;
  const gitActionCwd = routeGitToLocalMachine
    ? localGitProject
      ? gitActionsUseProjectRoot
        ? localGitProject.workspaceRoot
        : props.gitCwd
      : null
    : props.gitCwd;
  const gitActionsUseLocalMachine =
    routeGitToLocalMachine &&
    localGitProject !== null &&
    gitActionEnvironmentId === localEnvironmentId;
  const gitActionEnvironmentLabel = environments.find(
    (environment) => environment.environmentId === gitActionEnvironmentId,
  )?.label;
  const gitActionServerConfig =
    gitActionEnvironmentId === null ? undefined : serverConfigs.get(gitActionEnvironmentId);
  const offersGitActions =
    gitActionCwd !== null &&
    gitActionServerConfig !== undefined &&
    gitActionProject !== null &&
    !isScratchProject(gitActionProject, gitActionServerConfig.scratchWorkspaceRoot);
  const gitActionTracksFolders = (gitActionProject?.trackedFolders?.length ?? 0) > 0;
  const gitActionFolderIsRepo = gitActionsUseLocalMachine || props.isGitRepo;
  const gitTargetResolutionReady =
    localEnvironmentId === null ||
    (localEnvironmentHasSnapshot &&
      localEnvironment !== undefined &&
      serverConfigs.has(sourceGitEnvironmentId) &&
      (executionTarget?.workspacePath !== undefined || sourceGitProject !== null));
  const gitTargetUnavailable =
    !(project && isScratchProject(project, serverConfig?.scratchWorkspaceRoot)) &&
    routeGitToLocalMachine &&
    (localEnvironmentId === null || (gitTargetResolutionReady && localGitProject === null));
  const workspaceProjectPath = executionTarget
    ? sourceGitWorkspacePath
    : project && serverConfig && !isScratchProject(project, serverConfig.scratchWorkspaceRoot)
      ? syncedWorkspaceProjectPath(serverConfig.settings.syncedWorkspace, project.workspaceRoot, {
          includeRoot: true,
        })
      : null;
  const tracksFolders = (project?.trackedFolders?.length ?? 0) > 0;
  // A worktree thread reaches tracked repositories only through its own task folder.
  const taskFolderQuery = useEnvironmentQuery(
    // Asked whatever the project tracks now: a thread keeps its task folder when that changes.
    props.isServerThread && props.worktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: props.environmentId,
          input: { worktreePath: props.worktreePath },
        })
      : null,
  );
  const taskFolder = taskFolderQuery.data?.taskFolder ?? null;
  // A task folder's plain project directory can sit inside someone else's repository.
  const folderIsRepo = props.isGitRepo && taskFolder?.projectIsWorktree !== false;
  // A No project thread's folder sits inside the shared scratch root, so it must never get git.
  // Until the config and project load, a No project thread looks like any other folder.
  const offersGit =
    props.gitCwd !== null &&
    serverConfig !== undefined &&
    project !== null &&
    !isScratchProject(project, serverConfig.scratchWorkspaceRoot);
  const showThreadBranchControls =
    offersGit &&
    folderIsRepo &&
    gitActionEnvironmentId === props.environmentId &&
    executionTarget === null;
  const branchToolbarProps = {
    showGitControls: folderIsRepo,
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: props.projectId,
    worktreePath: props.worktreePath,
    isServerThread: props.isServerThread,
    ...(props.draftId ? { draftId: props.draftId } : {}),
    onEnvModeChange: props.onEnvModeChange,
    startFromOrigin: props.startFromOrigin,
    onStartFromOriginChange: props.onStartFromOriginChange,
    envMode: props.envMode,
    ...(props.activeThreadBranchOverride !== undefined
      ? { activeThreadBranchOverride: props.activeThreadBranchOverride }
      : {}),
    ...(props.onActiveThreadBranchOverrideChange
      ? { onActiveThreadBranchOverrideChange: props.onActiveThreadBranchOverrideChange }
      : {}),
    envLocked: props.envLocked,
    forceNewWorktree: props.forceNewWorktree ?? false,
    onComposerFocusRequest: props.onComposerFocusRequest,
    ...(props.onCheckoutPullRequestRequest
      ? { onCheckoutPullRequestRequest: props.onCheckoutPullRequestRequest }
      : {}),
  };

  return (
    <ThreadDetailsCard
      threadRef={{ environmentId: props.environmentId, threadId: props.threadId }}
      anchor={props.anchor}
      handle={props.handle}
      contentKey={`${order.join()}:${THREAD_DETAILS_ITEMS.filter((item) => visible[item.id])
        .map((item) => item.id)
        .join()}`}
      onContextMenu={(event) => {
        // Popups the card opens bubble here through React; they, fields, links, and selected text
        // keep their own menus.
        const target = event.target;
        const selection = window.getSelection();
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest("input, textarea, [contenteditable], a[href]") ||
          (selection &&
            !selection.isCollapsed &&
            (event.currentTarget.contains(selection.anchorNode) ||
              event.currentTarget.contains(selection.focusNode)))
        )
          return;
        event.preventDefault();
        setMenuPosition({ x: event.clientX, y: event.clientY });
      }}
    >
      {(density) => {
        // Section flags follow the rows that will render, so no empty section steals the divider rule.
        const show = {
          environment: density === "full" && visible.environment,
          messages: visible.messages,
          openIn: density !== "essential" && visible.openIn && props.showOpenInPicker,
          scripts: visible.scripts && props.activeProjectScripts !== undefined,
          branch: showThreadBranchControls && visible.branch,
          // Without a branch selector, linked pull requests still need somewhere to show.
          pullRequests: !showThreadBranchControls && visible.branch,
          // A plain folder that tracks repositories is not asked to become one itself.
          git: gitTargetUnavailable
            ? visible.gitActions
            : offersGitActions &&
              gitActionProject?.title !== undefined &&
              (gitActionFolderIsRepo || (!gitActionTracksFolders && taskFolder === null)) &&
              (visible.gitActions ||
                (visible.changes &&
                  gitActionFolderIsRepo &&
                  gitActionEnvironmentId === props.environmentId &&
                  executionTarget === null)),
          // Also for a project that tracks nothing: a thread can change a submodule.
          repositories:
            offersGit &&
            gitActionEnvironmentId === props.environmentId &&
            density !== "essential" &&
            visible.gitActions,
        };
        const blocks: Record<ThreadDetailsBlockId, ReactNode> = {
          messages:
            props.isServerThread && show.messages ? (
              <ThreadDetailsControl
                size="xs"
                variant="ghost"
                part="row"
                panel
                onClick={() => useRightPanelStore.getState().open(activeThreadRef, "messages")}
              >
                <MessagesSquare className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                <span className="ml-0.5">
                  <T>Messages</T>
                </span>
              </ThreadDetailsControl>
            ) : null,
          environment: show.environment ? (
            <>
              <BranchToolbar
                layout="panel"
                panelSection="workspace"
                availableEnvironments={props.availableEnvironments}
                {...(props.onEnvironmentChange
                  ? { onEnvironmentChange: props.onEnvironmentChange }
                  : {})}
                autoEnvironmentLabel={props.autoEnvironmentLabel}
                onAutoEnvironment={props.onAutoEnvironment}
                {...branchToolbarProps}
                // Workspace modes follow the composer's rule, not this folder's own status.
                showGitControls={props.offersWorkspaceModes && !props.executionTarget}
              />
              {props.executionTarget ? (
                <ThreadDetailsExecutionWorkspace
                  providerEnvironmentId={props.environmentId}
                  target={props.executionTarget}
                  showWorkspaceSync={visible.workspaceSync}
                />
              ) : null}
            </>
          ) : null,
          openIn: show.openIn ? (
            <OpenInPicker
              keybindings={props.keybindings}
              environmentId={props.environmentId}
              availableEditors={props.availableEditors}
              openInCwd={props.gitCwd}
              enableShortcut={props.openInShortcutEnabled}
              displayMode="panel"
            />
          ) : null,
          workspaceSync:
            visible.workspaceSync &&
            workspaceProjectPath !== null &&
            !(props.executionTarget && show.environment) ? (
              <ThreadDetailsWorkspaceSync
                environmentId={sourceGitEnvironmentId}
                projectPath={workspaceProjectPath}
                separateCheckout={
                  !!executionTarget || props.envMode === "worktree" || props.worktreePath !== null
                }
              />
            ) : null,
          scripts:
            show.scripts && props.activeProjectScripts ? (
              <ProjectScriptsControl
                environmentId={props.environmentId}
                displayMode="panel"
                scripts={props.activeProjectScripts}
                fileScripts={t3File.scripts}
                onActionsMenuOpen={t3File.refresh}
                preferredScriptId={props.preferredScriptId}
                onRunScript={props.onRunProjectScript}
                onAddScript={props.onAddProjectScript}
                onUpdateScript={props.onUpdateProjectScript}
                onDeleteScript={props.onDeleteProjectScript}
              />
            ) : null,
          branch:
            show.branch || show.pullRequests ? (
              <>
                {show.branch ? (
                  <BranchToolbar layout="panel" panelSection="branch" {...branchToolbarProps} />
                ) : null}
                {show.pullRequests ? (
                  <ThreadDetailsThreadPrRows
                    threadRef={activeThreadRef}
                    project={project}
                    composerTarget={props.composerDraftTarget}
                  />
                ) : null}
              </>
            ) : null,
          git:
            show.git && gitTargetUnavailable ? (
              <p role="status" className="px-2.5 py-1 text-xs text-muted-foreground">
                <T>
                  Add this folder as a project on this T30 machine to commit and push with its
                  GitHub credentials.
                </T>
              </p>
            ) : show.git && gitActionCwd && gitActionEnvironmentId ? (
              <>
                {gitActionsUseLocalMachine ? (
                  <p className="px-2.5 py-1 text-xs text-muted-foreground">
                    <T>
                      Commit and push run on{" "}
                      <Var>{gitActionEnvironmentLabel ?? gitActionEnvironmentId}</Var> using that
                      machine's GitHub credentials.
                    </T>
                  </p>
                ) : null}
                <GitActionsControl
                  compact={density !== "full"}
                  showActions={visible.gitActions}
                  showChanges={
                    visible.changes &&
                    gitActionEnvironmentId === props.environmentId &&
                    executionTarget === null
                  }
                  gitCwd={gitActionCwd}
                  name={gitActionProject?.title ?? props.activeProjectName ?? ""}
                  workspaceMutationId={
                    gitActionEnvironmentId === props.environmentId && executionTarget === null
                      ? props.workspaceMutationId
                      : null
                  }
                  activeThreadRef={activeThreadRef}
                  sourceControlEnvironmentId={gitActionEnvironmentId}
                  {...(gitActionProject ? { sourceControlProjectId: gitActionProject.id } : {})}
                  tracksThreadBranch={executionTarget === null}
                  {...(props.draftId ? { draftId: props.draftId } : {})}
                  {...(props.onOpenChanges &&
                  gitActionEnvironmentId === props.environmentId &&
                  executionTarget === null
                    ? { onOpenChanges: props.onOpenChanges }
                    : {})}
                />
              </>
            ) : null,
          repositories: show.repositories ? (
            <ThreadRepositorySections
              environmentId={props.environmentId}
              threadId={props.threadId}
              projectId={props.projectId}
              isServerThread={props.isServerThread}
              threadCwd={props.gitCwd}
              taskFolder={taskFolder}
              reachesTracked={props.worktreePath === null ? tracksFolders : taskFolder !== null}
              onTaskFolderChange={taskFolderQuery.refresh}
              explainsEmpty={!folderIsRepo}
              showActions={visible.gitActions}
            />
          ) : null,
          servers:
            density === "full" && !props.draftId && visible.servers ? (
              <ThreadServersPanel environmentId={props.environmentId} threadId={props.threadId} />
            ) : null,
          automations:
            density === "full" && !props.draftId && visible.automations ? (
              <ThreadAutomationsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
              />
            ) : null,
          relationships:
            density === "full" && !props.draftId && (visible.lineage || visible.sideChats) ? (
              <ThreadRelationshipsPanel
                environmentId={props.environmentId}
                threadId={props.threadId}
                showLineage={visible.lineage}
                showSideChats={visible.sideChats}
              />
            ) : null,
          tasks:
            visible.tasks && props.taskList ? (
              <ThreadDetailsTasks plan={props.taskList} compact={density !== "full"} />
            ) : null,
          usage: visible.usage ? (
            <ThreadDetailsUsage {...props.usage} environmentId={props.environmentId} />
          ) : null,
          context:
            visible.context && props.usage.contextWindow ? (
              <ThreadDetailsContext usage={props.usage.contextWindow} />
            ) : null,
          machineLoad: visible.machineLoad ? (
            <ThreadDetailsMachineLoad environmentId={props.environmentId} />
          ) : null,
        };
        return (
          <>
            <div className="group/details-items">
              <ThreadDetailsBlocks order={order} blocks={blocks} density={density} />

              {/* Shown only when no section above has content, so an emptied card can be refilled. */}
              <div className="p-2 group-has-[[data-thread-details-block]:not(:empty)]/details-items:hidden">
                <ThreadDetailsControl
                  size="xs"
                  variant="ghost"
                  part="row"
                  panel
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuPosition({ x: rect.left, y: rect.bottom });
                  }}
                >
                  <SlidersHorizontalIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
                  <span className={cn("ml-0.5", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                    <T>Choose what to show</T>
                  </span>
                </ThreadDetailsControl>
              </div>
            </div>

            <Menu
              open={menuPosition !== null}
              onOpenChange={(open) => !open && setMenuPosition(null)}
            >
              <MenuPopup
                anchor={
                  menuPosition
                    ? {
                        getBoundingClientRect: () =>
                          new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                      }
                    : undefined
                }
                align="start"
                side="bottom"
              >
                <ThreadDetailsItemsMenuItems />
              </MenuPopup>
            </Menu>
          </>
        );
      }}
    </ThreadDetailsCard>
  );
}
