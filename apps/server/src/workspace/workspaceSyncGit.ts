// @effect-diagnostics nodeBuiltinImport:off -- The Git adapter owns its processes and canonical filesystem paths.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import type { SyncedWorkspace, SyncedWorkspaceProjectProgress } from "@t3tools/contracts";
import { isNetworkPath, SYNCED_WORKSPACE_SCRATCH_DIRECTORY } from "@t3tools/shared/path";
import { workspaceGitExcludedPathspecs } from "./workspaceGitExclusions.ts";

const branch = "refs/heads/t3-sync/workspace-v1";
const oid = /^[a-f\d]{40}$/;
const exclusions = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  ".npmrc",
  ".netrc",
  ".ssh",
  ".gnupg",
  "node_modules",
  ".t3",
  ".codex",
  ".claude",
  ".git",
  ".t30code-git-*",
];
const protectedNames = exclusions.map(
  (pattern) =>
    new RegExp(
      "^" +
        pattern
          .split("*")
          .map((part) => part.replaceAll(".", "\\."))
          .join(".*") +
        "$",
      "i",
    ),
);
const idFor = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const lines0 = (value: string) => value.split("\0").filter(Boolean);

export function syncRelativePath(parent: string, child: string): string | null {
  const relative = NodePath.relative(parent, child).split(NodePath.sep).join("/");
  return safeRelative(relative) ? relative : null;
}

function safeRelative(relative: string) {
  return (
    relative === "" ||
    relative
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          !/[\\:\x00-\x1f<>|"?*]/.test(part) &&
          !/[. ]$/.test(part) &&
          !/^(?:\.\.?|git~\d+|con|prn|aux|nul|(?:com|lpt)[\d¹²³])(?:$|\.)/i.test(part) &&
          !protectedNames.some((pattern) => pattern.test(part)),
      )
  );
}

function contains(parent: string, child: string) {
  const relative = NodePath.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(".." + NodePath.sep) &&
      !NodePath.isAbsolute(relative))
  );
}

type CommandOptions = {
  env?: NodeJS.ProcessEnv;
  input?: string;
  signal: AbortSignal;
  allow?: number[];
};

class WorkspaceMergeConflict extends Schema.TaggedError<WorkspaceMergeConflict>()(
  "WorkspaceMergeConflict",
  { output: Schema.String },
) {}
const isWorkspaceMergeConflict = Schema.is(WorkspaceMergeConflict);

function execute(command: "git" | "gh", cwd: string, args: string[], options: CommandOptions) {
  return new Promise<string>((resolve, reject) => {
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "Never",
      GH_PROMPT_DISABLED: "1",
      GH_DEBUG: "",
      GIT_LFS_SKIP_SMUDGE: "1",
      GIT_AUTHOR_NAME: "T3 workspace",
      GIT_AUTHOR_EMAIL: "workspace@localhost",
      GIT_COMMITTER_NAME: "T3 workspace",
      GIT_COMMITTER_EMAIL: "workspace@localhost",
    };
    for (const key of [
      "GIT_DIR",
      "GIT_COMMON_DIR",
      "GIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_OBJECT_DIRECTORY",
      "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ]) {
      delete (env as NodeJS.ProcessEnv)[key];
    }
    const child = NodeChildProcess.execFile(
      command,
      args,
      {
        cwd,
        env: { ...env, ...options.env },
        signal: options.signal,
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (!error || (typeof error.code === "number" && options.allow?.includes(error.code))) {
          resolve(stdout);
        } else if (error.code === 1 && command === "git" && args.includes("merge-tree")) {
          reject(new WorkspaceMergeConflict({ output: stdout }));
        } else {
          reject(
            new Error(
              command === "gh"
                ? "Sign in to GitHub on this machine and check repository access."
                : "A Git workspace operation failed.",
              { cause: error },
            ),
          );
        }
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input);
  });
}

function git(cwd: string, args: string[], options: CommandOptions) {
  return execute(
    "git",
    cwd,
    [
      "-c",
      "core.hooksPath=" + NodeOS.devNull,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.protectNTFS=true",
      "-c",
      "core.protectHFS=true",
      "-c",
      "submodule.recurse=false",
      "-c",
      "gc.auto=0",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "http.followRedirects=false",
      "-c",
      "credential.https://github.com.helper=",
      "-c",
      "credential.https://github.com.helper=!gh auth git-credential",
      ...args,
    ],
    options,
  );
}

type Project = {
  relative: string;
  git: boolean;
  origin: string | null;
  head: string | null;
  branch: string | null;
};
type Snapshot = { project: Project; tree: string };
type ProjectChanges = Pick<SyncedWorkspaceProjectProgress, "pendingUpload" | "pendingApply">;
type ProjectCheckpoint = Pick<SyncedWorkspaceProjectProgress, "fileTree" | "checkpointFiles">;
type Result = {
  root: string;
  projects: string[];
  revision: string;
  published: boolean;
  checkpoints: ReadonlyMap<string, ProjectCheckpoint>;
};

function githubOrigin(value: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(
    value,
  );
  return match ? `https://github.com/${match[1]}.git` : null;
}

async function exists(file: string) {
  return NodeFSP.lstat(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

async function isEmptyDirectory(directory: string) {
  const entries = await NodeFSP.opendir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (entries === null) return false;
  try {
    return (await entries.read()) === null;
  } finally {
    await entries.close();
  }
}

export async function resolveSyncRoot(directory: string, baseDir: string) {
  if (!NodePath.isAbsolute(directory) || isNetworkPath(directory))
    throw new Error("Choose an absolute local folder.");
  const root = await NodeFSP.realpath(directory).catch(() => {
    throw new Error("Create the workspace folder on this machine first.");
  });
  const base = await NodeFSP.realpath(baseDir);
  if (
    root === NodePath.parse(root).root ||
    contains(root, NodeOS.homedir()) ||
    contains(root, base) ||
    contains(base, root) ||
    !(await NodeFSP.lstat(root)).isDirectory()
  ) {
    throw new Error("Choose a dedicated project folder outside the T3 data directory.");
  }
  return root;
}

export async function verifyPrivateWorkspace(
  config: SyncedWorkspace,
  cwd: string,
  signal: AbortSignal,
) {
  const visibility = await execute(
    "gh",
    cwd,
    [
      "api",
      "--hostname",
      "github.com",
      "repos/" + config.repository,
      "--jq",
      'if .private and .permissions.push then "writable-private" else "unavailable" end',
    ],
    { signal },
  );
  if (visibility.trim() !== "writable-private")
    throw new Error("Choose a private GitHub repository you can push to.");
}

/** Each machine has its own index and baseline. Only a non-forced push publishes a checkpoint. */
export async function syncWorkspace(
  config: SyncedWorkspace,
  baseDir: string,
  stateDir: string,
  signal: AbortSignal,
  projectPaths: readonly string[] = [],
  reportChanges?: (changes: ReadonlyMap<string, ProjectChanges>) => Promise<void>,
): Promise<Result> {
  const root = await resolveSyncRoot(config.directory, baseDir);
  const key = idFor(config.repository.toLowerCase() + "\0" + root);
  const storage = NodePath.join(stateDir, "workspace-sync", key);
  await NodeFSP.mkdir(storage, { recursive: true });
  const db = NodePath.join(storage, "objects.git");
  const run = (args: string[], input?: string) =>
    git(storage, ["--git-dir=" + db, ...args], {
      signal,
      ...(input === undefined ? {} : { input }),
    });
  if (!(await exists(NodePath.join(db, "HEAD"))))
    await git(storage, ["init", "--bare", db], { signal });
  const ref = async (name: string) =>
    (
      await git(storage, ["--git-dir=" + db, "rev-parse", "--verify", "--quiet", name], {
        signal,
        allow: [1],
      })
    ).trim();
  const url = `https://github.com/${config.repository}.git`;
  const previous = await ref("refs/t3-sync/applied");
  const advertised = (await run(["ls-remote", "--refs", url, branch]))
    .split("\n")
    .map((line) => line.trim().split("\t"))
    .find(([, name]) => name === branch)?.[0];
  let remote = advertised ?? "";
  if (advertised !== undefined && advertised !== previous) {
    await run(["fetch", "--no-tags", "--no-recurse-submodules", url, branch]);
    remote = await ref("FETCH_HEAD^{commit}");
  }
  if (previous && !remote)
    throw new Error("The workspace branch was removed. Restore it before syncing.");
  if (previous && remote && previous !== remote) {
    const ancestor = (await run(["merge-base", previous, remote])).trim();
    if (ancestor !== previous)
      throw new Error("The workspace branch was rewritten. Restore it before syncing.");
  }
  const emptyTree = (await run(["mktree"], "")).trim();
  const commit = async (tree: string, parents: string[], message: string) =>
    (
      await run([
        "commit-tree",
        tree,
        ...[...new Set(parents.filter(Boolean))].flatMap((p) => ["-p", p]),
        "-m",
        message,
      ])
    ).trim();
  const empty = previous || (await commit(emptyTree, [], "Empty workspace"));
  const readSnapshot = async (revision: string) => {
    const result = new Map<string, Snapshot>();
    if (!revision) return result;
    for (const line of lines0(await run(["ls-tree", "-z", revision]))) {
      const entry = /^040000 tree ([\da-f]{40})\t([\da-f]{64})$/.exec(line);
      if (!entry) throw new Error("Unrecognized workspace checkpoint.");
      const meta: unknown = JSON.parse(await run(["show", entry[1] + ":project"]));
      if (
        !meta ||
        typeof meta !== "object" ||
        !("relative" in meta) ||
        typeof meta.relative !== "string" ||
        !safeRelative(meta.relative) ||
        idFor(meta.relative) !== entry[2] ||
        !("git" in meta) ||
        typeof meta.git !== "boolean" ||
        !("origin" in meta) ||
        !(
          meta.origin === null ||
          (typeof meta.origin === "string" && githubOrigin(meta.origin) === meta.origin)
        ) ||
        !("branch" in meta) ||
        !(
          meta.branch === null ||
          (typeof meta.branch === "string" &&
            /^[\w./-]{1,255}$/.test(meta.branch) &&
            !meta.branch.startsWith("-"))
        ) ||
        !("head" in meta) ||
        !(meta.head === null || (typeof meta.head === "string" && oid.test(meta.head)))
      )
        throw new Error("Invalid project in workspace checkpoint.");
      const tree = (await run(["rev-parse", entry[1] + ":files"])).trim();
      result.set(meta.relative, {
        project: {
          relative: meta.relative,
          git: meta.git,
          origin: meta.origin,
          head: meta.head,
          branch: meta.branch,
        },
        tree,
      });
    }
    return result;
  };
  const baseline = await readSnapshot(previous);
  const remoteSnapshot = remote === previous ? baseline : await readSnapshot(remote);
  const local = new Map<string, Snapshot>();
  const indexFor = (relative: string) => NodePath.join(storage, idFor(relative) + ".index");
  const working = (relative: string, args: string[], index = indexFor(relative)) =>
    git(NodePath.join(root, relative), ["--git-dir=" + db, "--work-tree=.", ...args], {
      signal,
      env: { GIT_INDEX_FILE: index },
    });
  const registered = new Set(
    projectPaths.flatMap((projectPath) => {
      const relative = syncRelativePath(root, projectPath);
      return relative &&
        !relative.startsWith(SYNCED_WORKSPACE_SCRATCH_DIRECTORY + "/") &&
        relative !== SYNCED_WORKSPACE_SCRATCH_DIRECTORY
        ? [relative]
        : [];
    }),
  );
  async function capture(relative: string) {
    const cwd = NodePath.join(root, relative);
    if (!safeRelative(relative) || syncRelativePath(root, await NodeFSP.realpath(cwd)) !== relative)
      throw new Error("Choose a real folder inside the workspace.");
    const hasGit = relative !== "" && (await exists(NodePath.join(cwd, ".git")));
    const stable = baseline.get(relative)?.project;
    const project: Project = { relative, git: hasGit, origin: null, head: null, branch: null };
    if (hasGit) {
      const own = (args: string[], allow?: number[]) =>
        git(cwd, args, { signal, ...(allow ? { allow } : {}) }).then((s) => s.trim());
      project.origin = githubOrigin(await own(["config", "--get", "remote.origin.url"], [1]));
      if (stable?.git && (project.origin === null || project.origin === stable.origin)) {
        project.origin = stable.origin;
        project.head = stable.head;
        project.branch = stable.branch;
      } else {
        const currentBranch = await own(["symbolic-ref", "--short", "-q", "HEAD"], [1]);
        project.branch =
          /^[\w./-]{1,255}$/.test(currentBranch) && !currentBranch.startsWith("-")
            ? currentBranch
            : null;
        const head = await own(["rev-parse", "--verify", "-q", "HEAD"], [1]);
        project.head = project.origin && oid.test(head) ? head : null;
      }
    }
    const paths = lines0(
      await working(relative, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        ".",
        ...workspaceGitExcludedPathspecs,
      ]),
    );
    const prefix = relative ? relative + "/" : relative;
    const candidates = new Set(paths.filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1)));
    if (relative === "") {
      // A folder copied in with its files should be discovered like one created empty.
      // Keep existing root-owned paths and parent ignore rules intact.
      const newFolders = new Set<string>();
      if (!(await exists(NodePath.join(root, ".gitignore")))) {
        for (const file of paths) {
          const slash = file.indexOf("/");
          if (slash > 0 && !file.endsWith("/")) newFolders.add(file.slice(0, slash));
        }
        const roots = new Set([baseline.get("")?.tree, remoteSnapshot.get("")?.tree]);
        for (const tree of roots) {
          if (!tree || tree === emptyTree || newFolders.size === 0) continue;
          for (const name of lines0(await run(["ls-tree", "-z", "--name-only", tree]))) {
            newFolders.delete(name);
          }
        }
      }
      const folders: string[] = [];
      for (const entry of await NodeFSP.readdir(cwd, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          entry.name !== SYNCED_WORKSPACE_SCRATCH_DIRECTORY &&
          safeRelative(entry.name) &&
          (newFolders.has(entry.name) || (await isEmptyDirectory(NodePath.join(cwd, entry.name))))
        ) {
          folders.push(entry.name);
        }
      }
      if (folders.length > 0) {
        const ignored = new Set(
          lines0(
            await git(
              cwd,
              ["--git-dir=" + db, "--work-tree=.", "check-ignore", "--no-index", "-z", "--stdin"],
              {
                signal,
                allow: [1],
                env: { GIT_INDEX_FILE: indexFor(relative) },
                input: folders.map((folder) => "./" + folder + "/\0").join(""),
              },
            ),
          ),
        );
        for (const folder of folders) {
          if (!ignored.has("./" + folder + "/")) candidates.add(folder);
        }
      }
    }
    for (const entry of new Set([...registered, ...baseline.keys(), ...remoteSnapshot.keys()])) {
      if (
        entry !== relative &&
        entry.startsWith(prefix) &&
        (await exists(NodePath.join(root, entry)))
      )
        candidates.add(entry.slice(prefix.length));
    }
    const children = [...candidates]
      .sort((a, b) => a.length - b.length)
      .filter(
        (candidate, index, sorted) =>
          candidate !== "" &&
          !sorted.slice(0, index).some((parent) => candidate.startsWith(parent + "/")),
      );
    for (const child of children) await capture(relative ? relative + "/" + child : child);
    const childExclusions = children.map((child) => ":(exclude,literal)" + child);
    if (children.length > 0 && (await exists(indexFor(relative)))) {
      const nestedFiles = await working(relative, [
        "ls-files",
        "-z",
        "--",
        ...children.map((child) => ":(literal)" + child),
      ]);
      if (nestedFiles)
        await git(
          cwd,
          ["--git-dir=" + db, "--work-tree=.", "update-index", "--force-remove", "-z", "--stdin"],
          { signal, env: { GIT_INDEX_FILE: indexFor(relative) }, input: nestedFiles },
        );
    }
    await working(relative, [
      "add",
      "-A",
      "--",
      ".",
      ...workspaceGitExcludedPathspecs,
      ...childExclusions,
    ]);
    const links = lines0(await working(relative, ["ls-files", "--stage", "-z"])).flatMap(
      (entry) => {
        const tab = entry.indexOf("\t");
        return entry.startsWith("120000 ") || entry.startsWith("160000 ")
          ? [entry.slice(tab + 1)]
          : [];
      },
    );
    if (links.length)
      await git(
        cwd,
        ["--git-dir=" + db, "--work-tree=.", "update-index", "--force-remove", "-z", "--stdin"],
        { signal, env: { GIT_INDEX_FILE: indexFor(relative) }, input: links.join("\0") + "\0" },
      );
    const tree = (await working(relative, ["write-tree"])).trim();
    local.set(relative, { project, tree });
  }
  await capture("");
  if (reportChanges !== undefined) {
    const changes = new Map<string, ProjectChanges>();
    const diffPaths = async (from: string, to: string) =>
      lines0(await run(["diff-tree", "-r", "--no-renames", "--name-only", "-z", from, to]));
    for (const relative of new Set([
      ...baseline.keys(),
      ...local.keys(),
      ...remoteSnapshot.keys(),
    ])) {
      const before = baseline.get(relative)?.tree ?? emptyTree;
      const here = local.get(relative)?.tree ?? emptyTree;
      const there = remoteSnapshot.get(relative)?.tree ?? emptyTree;
      let pendingUpload = 0;
      let pendingApply = 0;
      if (here !== there) {
        if (before === there) pendingUpload = (await diffPaths(there, here)).length;
        else if (before === here) pendingApply = (await diffPaths(here, there)).length;
        else {
          // An edit made on both machines needs no transfer once the file contents agree.
          const different = new Set(await diffPaths(here, there));
          pendingUpload = (await diffPaths(before, here)).filter((file) =>
            different.has(file),
          ).length;
          pendingApply = (await diffPaths(before, there)).filter((file) =>
            different.has(file),
          ).length;
        }
      }
      changes.set(relative.normalize("NFC"), { pendingUpload, pendingApply });
    }
    await reportChanges(changes);
  }
  const makeTree = async (entries: string[]) =>
    (await run(["mktree", "-z"], entries.join("\0") + (entries.length ? "\0" : ""))).trim();
  const entries = [];
  for (const [relative, { project, tree }] of local) {
    const meta = (await run(["hash-object", "-w", "--stdin"], JSON.stringify(project))).trim();
    const node = await makeTree([`100644 blob ${meta}\tproject`, `040000 tree ${tree}\tfiles`]);
    entries.push(`040000 tree ${node}\t${idFor(relative)}`);
  }
  const localTree = await makeTree(entries);
  const prevTree = (await run(["rev-parse", empty + "^{tree}"])).trim();
  const remoteTree = remote && (await run(["rev-parse", remote + "^{tree}"])).trim();
  let next = remote;
  if (localTree !== remoteTree && (localTree !== prevTree || !remote)) {
    const mine = await commit(localTree, [empty], "Checkpoint synced workspace");
    next = mine;
    if (remote && remote !== previous) {
      // An empty new machine contributes no competing root metadata on first join.
      const cleanJoin =
        !previous &&
        local.size === 1 &&
        local.get("")?.tree === emptyTree &&
        !local.get("")?.project.head;
      if (cleanJoin) next = remote;
      else {
        let merged: string;
        try {
          const output = await run([
            "merge-tree",
            "--write-tree",
            "--name-only",
            "-z",
            ...(!previous ? ["--allow-unrelated-histories"] : []),
            mine,
            remote,
          ]);
          merged = output.split("\0", 1)[0]?.trim() ?? "";
          if (!oid.test(merged)) throw new Error("Git returned an invalid workspace merge result.");
        } catch (error) {
          if (!isWorkspaceMergeConflict(error)) throw error;
          await run(["update-ref", "refs/t3-sync/conflict", mine]);
          const roots = new Map(
            [...local.keys(), ...remoteSnapshot.keys(), ...baseline.keys()].map(
              (root) => [idFor(root), root] as const,
            ),
          );
          const conflicts = new Set<string>();
          // merge-tree -z separates the path list from Git's free-form messages with an empty field.
          for (const entry of error.output.split("\0").slice(1)) {
            if (!entry) break;
            const match = /^([a-f\d]{64})\/(?:files\/(.+)|project)$/.exec(entry);
            if (!match) continue;
            const root = roots.get(match[1]!);
            if (root === undefined || !safeRelative(match[2] ?? "")) continue;
            conflicts.add([root, match[2]].filter(Boolean).join("/") || "workspace settings");
          }
          const paths = [...conflicts].slice(0, 3).join(", ");
          const detail = paths ? ` Conflicts in ${paths}${conflicts.size > 3 ? "…" : ""}.` : "";
          throw new Error(`Concurrent edits conflict. Both copies are preserved.${detail}`, {
            cause: error,
          });
        }
        next =
          merged === remoteTree
            ? remote
            : await commit(merged, [remote, mine], "Merge synced workspace edits");
      }
    }
  }
  if (!next) throw new Error("Missing workspace checkpoint.");
  const target = next === remote ? remoteSnapshot : await readSnapshot(next);
  // Project folders may hold local files outside their snapshots.
  for (const relative of local.keys()) {
    if (relative && !target.has(relative))
      throw new Error(
        "A project was removed on another machine. Move its local copy aside to continue.",
      );
  }
  const ordered = [...target.entries()].sort(([a], [b]) => a.length - b.length);
  const names = new Map<string, string>();
  const checked = new Set<string>();
  const filePaths = new Set<string>();
  const checkpoints = new Map<string, ProjectCheckpoint>();
  for (const [relative, { tree }] of ordered) {
    let cursor = "";
    for (const part of relative.split("/").filter(Boolean)) {
      cursor = cursor ? cursor + "/" + part : part;
      checked.add(cursor);
    }
    const files = lines0(await run(["ls-tree", "-rz", tree]));
    checkpoints.set(relative.normalize("NFC"), { fileTree: tree, checkpointFiles: files.length });
    for (const row of files) {
      const entry = /^100(?:644|755) blob [a-f\d]{40}\t(.+)$/u.exec(row);
      if (!entry || !safeRelative(entry[1] ?? ""))
        throw new Error("The workspace contains a path that cannot be synced safely.");
      const file = relative ? relative + "/" + entry[1] : entry[1]!;
      if (filePaths.has(file)) throw new Error("A workspace file belongs to two projects.");
      filePaths.add(file);
      const parts = file.split("/");
      for (let i = 1; i <= parts.length; i++) {
        checked.add(parts.slice(0, i).join("/"));
      }
    }
  }
  for (const name of checked) {
    const key = name.normalize("NFC").toLowerCase();
    if (names.has(key))
      throw new Error("Two workspace paths differ only by case or Unicode normalization.");
    names.set(key, name);
  }
  for (const [relative, { project, tree }] of ordered) {
    const cwd = NodePath.join(root, relative);
    const current = local.get(relative);
    if (current?.tree === tree && JSON.stringify(current.project) === JSON.stringify(project))
      continue;
    // Validate each ancestor before creating directories; a local symlink must never redirect incoming files.
    let dir = root;
    for (const part of relative.split("/").filter(Boolean)) {
      dir = NodePath.join(dir, part);
      if (!(await exists(dir))) await NodeFSP.mkdir(dir);
      if (
        !(await NodeFSP.lstat(dir)).isDirectory() ||
        syncRelativePath(root, await NodeFSP.realpath(dir)) === null
      )
        throw new Error("Workspace path is not a local directory.");
    }
    const projectGit = NodePath.join(cwd, ".git");
    if (project.git && !(await exists(projectGit))) {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(cwd, ".t30code-git-"));
      const seedGit = (args: string[]) => git(cwd, ["--git-dir=" + temporary, ...args], { signal });
      try {
        await seedGit(["init", "--bare", "--initial-branch=" + (project.branch ?? "main")]);
        let seed = "";
        if (project.origin) {
          await seedGit(["remote", "add", "origin", project.origin]);
          if (project.head) {
            seed = await seedGit(["fetch", "--no-tags", project.origin, project.head])
              .then(() => project.head ?? "")
              .catch(() => "");
          }
        }
        if (!seed) {
          seed = await commit(tree, [], "Restore synced workspace files");
          await seedGit(["fetch", "--no-tags", db, seed]);
        }
        await seedGit(["update-ref", "HEAD", seed]);
        await seedGit(["read-tree", seed]);
        await seedGit(["config", "core.bare", "false"]);
        await NodeFSP.rename(temporary, projectGit);
      } finally {
        if (await exists(temporary)) {
          const actual = await NodeFSP.realpath(temporary);
          if (actual === temporary && NodePath.dirname(actual) === cwd)
            await NodeFSP.rm(actual, { recursive: true, force: true });
        }
      }
    }
    if (project.origin && current?.project.git && project.origin !== current.project.origin) {
      const configured = await git(cwd, ["config", "--get", "remote.origin.url"], {
        signal,
        allow: [1],
      });
      if (!configured.trim())
        await git(cwd, ["remote", "add", "origin", project.origin], { signal });
    }
    if (tree !== (current?.tree ?? emptyTree)) {
      const from = current?.tree ?? emptyTree;
      const index = NodePath.join(storage, NodeCrypto.randomUUID() + ".index");
      try {
        await working(relative, ["read-tree", from], index);
        if (from !== emptyTree) await working(relative, ["update-index", "--refresh"], index);
        await working(relative, ["read-tree", "-m", "-u", from, tree], index);
      } finally {
        await NodeFSP.rm(index, { force: true });
      }
    }
  }
  const published = next !== remote;
  if (published) await run(["push", url, next + ":" + branch]);
  await run(["update-ref", "refs/t3-sync/applied", next]);
  return {
    root,
    revision: next,
    projects: [...target.keys()].filter(Boolean),
    published,
    checkpoints,
  };
}
