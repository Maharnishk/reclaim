import { mkdirSync, realpathSync, rmdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { runGit } from "../checkpoint/git.js";
import { requireWorkspaceRoot } from "./workspace-guard.js";

// Linked worktrees must coordinate using their shared Git metadata directory.
export function workspaceLockPath(workspacePath: string): string {
    const root = requireWorkspaceRoot(workspacePath);
    const common = runGit(root, [
        "rev-parse", "--path-format=absolute", "--git-common-dir"
    ]).trim();
    if (!isAbsolute(common)) {
        throw new Error("Invalid Git common directory");
    }
    return join(realpathSync(common), "reclaim-operation.lock");
}

// Synchronous operations only. No timeout-based or automatic stale-lock removal.
// This coordinates cooperating RECLAIM processes, not external Git commands.
export function withWorkspaceLock<T>(
    workspacePath: string,
    operation: () => T
): T {
    const path = workspaceLockPath(workspacePath);
    try {
        // Non-recursive mkdir is the exclusive acquisition step.
        mkdirSync(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new Error(`RECLAIM repository is busy or has an unresolved lock: ${path}`, { cause: error });
        }
        throw error;
    }

    let failed = false;
    let failure: unknown;
    try {
        return operation();
    } catch (error) {
        failed = true;
        failure = error;
        throw error;
    } finally {
        try {
            // Only remove the empty directory acquired above. Never delete recursively.
            rmdirSync(path);
        } catch (releaseError) {
            if (failed) {
                throw new AggregateError([failure, releaseError], "RECLAIM operation and lock release failed");
            }
            throw new Error(`RECLAIM operation returned but lock release failed: ${path}; inspect state before retrying`, { cause: releaseError });
        }
    }
}
