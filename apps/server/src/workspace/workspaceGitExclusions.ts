const excludedWorkspaceNames = [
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

export const workspaceGitExcludedPathspecs = excludedWorkspaceNames.flatMap((name) => [
  `:(exclude,glob,icase)**/${name}`,
  `:(exclude,glob,icase)**/${name}/**`,
]);
