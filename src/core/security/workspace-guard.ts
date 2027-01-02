import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { inspectWorkspace } from "../checkpoint/workspace.js";
import { assertGitEnvironment } from "./git-environment.js";

// Use native realpath so Windows 8.3 short paths (e.g. RUNNER~1) and symlinks/junctions
// resolve to the same canonical path returned by Git, without blindly lowercasing POSIX paths.
export function canonicalizePath(path: string): string {
    return realpathSync.native(path);
}

export function isSameWorkspacePath(left: string, right: string): boolean {
    return relative(canonicalizePath(left), canonicalizePath(right)) === "";
}

// Applies to external entry points, not the temporary index
// environment deliberately created inside the snapshot engine.
export function requireWorkspaceRoot(path: string): string {
    assertGitEnvironment();
    const root = canonicalizePath(path);
    const workspace = inspectWorkspace(root);
    if (!isSameWorkspacePath(root, workspace.root)) {
        throw new Error("Run RECLAIM from the Git repository root");
    }
    return root;
}
