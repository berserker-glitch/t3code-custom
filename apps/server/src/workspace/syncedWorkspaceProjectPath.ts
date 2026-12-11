import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type * as Path from "effect/Path";

export function syncedWorkspaceProjectPath(input: {
  readonly path: Path.Path;
  readonly workspaceRoot: string;
  readonly directory: string;
  readonly baseDir: string;
  readonly home: string;
}): string | null {
  const root = input.path.resolve(input.baseDir, expandHomePath(input.directory, input.home));
  const relative = input.path.relative(root, input.path.resolve(input.workspaceRoot));
  if (
    input.path.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(`..${input.path.sep}`)
  )
    return null;
  return relative === "" ? "." : relative.split(input.path.sep).join("/");
}
