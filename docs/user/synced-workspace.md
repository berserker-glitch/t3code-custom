# Synced workspace

Use **Settings → Environments → Synced workspace** on web or desktop to share a folder between your t30 machines.

1. Create a private GitHub repository for the workspace. Install Git and the GitHub CLI on each host, give its GitHub account write access, and sign in with `gh auth login`.
2. Connect the machines to the app. Enter the same GitHub `owner/repository` for each one. Choose an existing local directory on each machine, such as `D:\Work` on Windows and `/Users/you/Work` on Mac.
3. Click **Save workspace** for each machine. Start with an empty folder on a new machine if another machine already holds the files.

Projects under the chosen directory show up on other machines after sync, including empty project folders created directly inside it. In a fresh chat for a synced project, including **No project**, the model chooser lists providers from connected machines. The selected provider runs on the machine where that subscription is signed in. The project you opened remains the workspace machine, so the provider can work on files there without needing its own subscription on that machine.

When you choose a provider on another machine, T30 gives that thread a private Git worktree on the workspace machine and the provider edits it through T3 workspace tools. Other threads get separate worktrees too. T30 refreshes a thread from the latest shared files as it works. Changes reach the shared project and GitHub after the agent merges its worktree. If both the thread and shared project changed the same file, the merge returns the conflicting paths to the agent so it can resolve them and retry; T30 does not overwrite the other changes. A child thread launched on another linked machine inherits the same workspace when that machine has the matching project path inside its synced directory.

For Claude Code and Codex on a synced project, T30 creates a private worktree even when provider and workspace are on the same machine. Other providers currently use the existing **Current checkout** or **New worktree** controls.

## Connect machines over Tailscale HTTPS

Enable **Tailscale HTTPS** in **Settings → Sharing & access** on each t30 host. New desktop setups use port 8443 so t30 and T3 Code can run side by side. Open **Settings → Environments → Tailscale mesh** and click **Find and import machines**. Discovery checks both 8443 and the older port 443. To pair using a different port, paste the full pairing link from the host.

The app imports machines it can pair with through an existing full-access link. To add a machine manually, create a pairing link in **Sharing & access** on that machine. Paste the full link into **Add environment** on the other device. Each link works once and expires after 15 minutes. Select the machines that should work with each other and click **Create full-access mesh**. With three machines, each gets two outgoing links. Add a fourth machine and run setup again to give each machine three.

Clients that can manage access on a mesh host import its peers in the background. Each link appears under **Linked environments** on the sending host and **Authorized clients** on the receiving host. Revoke a peer link or an imported client session under **Authorized clients** on its receiving host. Use **Stop automatic imports** to turn off imports for the selected machines.

## Check every machine

Open **Workspace sync status** under **Synced workspace** to see each machine, its folder and repository, and the revision it last synced. When the machines show the same revision, their synced files matched at those checkpoints. If a linked machine says **Connect to check sync**, connect it to the app to read its status. An offline machine catches up when its server comes back. Click **Sync now** to check a machine immediately. On mobile, open **Settings → Environments** to check the status.

From a synced project's chat, open **Thread details → Workspace sync** to see how many files were in the last project checkpoint, how many changes are waiting to upload or apply, and which machines are at the same project checkpoint. On mobile, open **Workspace sync** in the thread menu for the file counts. If your thread uses a separate worktree, the counts still describe the project folder.

## What GitHub stores

The private workspace repository holds snapshots on the `t3-sync/workspace-v1` branch. Snapshots can include saved, uncommitted edits. Ignored files, symbolic links, and common credential files such as `.env`, `.npmrc`, and private keys stay local. Anyone with read access to the workspace repository can read its snapshots and history.

Projects with their own Git repositories retain their local Git history, staging area, and remotes. On a new machine, t30 uses the original GitHub commit when it can fetch it and applies the synced files on top. If that commit is unavailable, the new copy starts with a snapshot and retains the original GitHub URL for future fetches.

Saved edits trigger sync while the t30 server is running. After GitHub accepts a checkpoint, t30 asks machines with a full access Tailscale link to check GitHub immediately. Every machine also checks about once a minute, so it can catch up if it missed a notification.

If changes conflict, the status view shows **Needs attention** and the copies are preserved. Resolve the conflicting files on one machine before retrying. Removing a project on one machine may require you to move its existing copy aside on the other machines before synced deletions can proceed.
