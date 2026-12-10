# Synced workspace

Use **Settings → Environments → Synced workspace** on web or desktop to share a folder between your t30code machines.

1. Create a private GitHub repository for the workspace. Install Git and the GitHub CLI on each host, give its GitHub account write access, and sign in with `gh auth login`.
2. Connect the machines to the app. Enter the same GitHub `owner/repository` for each one. Choose an existing local directory on each machine, such as `D:\Work` on Windows and `/Users/you/Work` on Mac.
3. Click **Save workspace** for each machine. Start with an empty folder on a new machine if another machine already holds the files.

Projects under the chosen directory show up on other machines after sync. In a fresh chat for a synced project, including **No project**, the model chooser lists providers from the connected copies. The provider runs on the machine where it's signed in and uses that machine's copy. Choose **Current checkout** to keep edits in the synced folder.

## Connect machines over Tailscale HTTPS

Enable **Tailscale HTTPS** on each t30code host. Open **Settings → Environments → Tailscale mesh** on desktop or web and click **Find and import machines**. The scan finds reachable t30code servers on your tailnet using the default HTTPS port. A machine you've already saved through a custom HTTPS port can join too.

The app imports machines it can pair with through an existing full-access link. Click **Pair machine** for a new host and enter a one-time pairing code from that host. Select the machines that should work with each other and click **Create full-access mesh**. With three machines, each gets two outgoing links. Add a fourth machine and run setup again to give each machine three.

Clients that can manage access on a mesh host import its peers in the background. Each link appears under **Linked environments** on the sending host and **Authorized clients** on the receiving host. Revoke a peer link or an imported client session under **Authorized clients** on its receiving host. Use **Stop automatic imports** to turn off imports for the selected machines.

## Check every machine

Open **Workspace sync status** under **Synced workspace** to see each machine, its folder and repository, and the revision it last synced. When the machines show the same revision, their synced files matched at those checkpoints. If a linked machine says **Connect to check sync**, connect it to the app to read its status. An offline machine catches up when its server comes back. Click **Sync now** to check a machine immediately. On mobile, open **Settings → Environments** to check the status.

## What GitHub stores

The private workspace repository holds snapshots on the `t3-sync/workspace-v1` branch. Snapshots can include saved, uncommitted edits. Ignored files, symbolic links, and common credential files such as `.env`, `.npmrc`, and private keys stay local. Anyone with read access to the workspace repository can read its snapshots and history.

Projects with their own Git repositories retain their local Git history, staging area, and remotes. On a new machine, t30code uses the original GitHub commit when it can fetch it and applies the synced files on top. If that commit is unavailable, the new copy starts with a snapshot and retains the original GitHub URL for future fetches.

Sync runs after turns and periodically while the t30code server is running. If changes conflict, the status view shows **Needs attention** and the copies are preserved. Resolve the conflicting files on one machine before retrying. Removing a project on one machine may require you to move its existing copy aside on the other machines before synced deletions can proceed.
