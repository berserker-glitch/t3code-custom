# Synced workspace

Use **Settings → Environments → Synced workspace** on web or desktop to share a folder between your t30 machines.

1. Create a private GitHub repository for the workspace. Install Git and the GitHub CLI on each host, give its GitHub account write access, and sign in with `gh auth login`.
2. Connect the machines to the app. Enter the same GitHub `owner/repository` for each one. Choose an existing local directory on each machine, such as `D:\Work` on Windows and `/Users/you/Work` on Mac.
3. Click **Save workspace** for each machine. Start with an empty folder on a new machine if another machine already holds the files.

Projects under the chosen directory show up on other machines after sync, including empty project folders created directly inside it. In a fresh chat for a synced project, including **No project**, the model chooser lists available providers from connected machines sharing the same workspace repository. The provider runs on the machine where you signed in to that subscription.

GitHub sync shares files. Machine links and provider sign-ins stay on each machine. To see another machine's providers here, add it as an environment in this T30 installation. To let a provider on that machine work on files here, it needs a link back. Use **Create full-access mesh** only for machines you trust with that access.

For a synced Git project, a thread using Claude Code or Codex gets its own private Git worktree on the machine where you opened the project. A provider on another machine edits it through workspace tools. Child threads use their own worktrees. Changes reach the shared project after the agent merges its worktree. If both copies changed the same lines, the agent receives the conflicting paths so it can resolve them and retry.

**No project** uses the shared `.t30code-scratch` folder. In that folder and in plain folders without Git, the provider works on its machine's synced copy. These chats have no private worktrees. Avoid editing the same file in two places at once.

In an existing thread, choosing a provider on another machine moves the conversation there. The old copy becomes read-only. Send your next message in the moved thread to continue. Threads with a private execution workspace keep the same workspace machine. Update T30 on each participating machine before switching.

In a synced project, **Commit and push** in the desktop app uses the corresponding local project and the Git credentials on the computer where you click the button. Check the machine shown in **Thread details**. Wait for the merged changes to sync there first. Your project's own remote and the private workspace repository are separate.

## Connect machines over Tailscale HTTPS

Open T30 on each machine and enable **Tailscale HTTPS** in **Settings → Sharing & access**. New desktop setups use port 8443 so T30 and T3 Code can run side by side. Open **Settings → Environments → Tailscale mesh** and click **Find and import machines**. Discovery checks both 8443 and the older port 443. A bare Tailscale hostname defaults to 8443. Paste the full pairing link to use a different port.

**Only T3 Code answered** means the scan reached the original app. **No T30 response** means the scan could not reach a T30 server on either port. Check that T30 is running and sharing on the other machine. A machine can be online in Tailscale even when its T30 server is unavailable.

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
