
import type {
    WorkspaceState,
    WorkspaceChange
} from "../../types/workspace.js";

import { runGit } from "./git.js";

export function parseGitStatus(
    output: string
): WorkspaceChange[] {
    return output
        .split("\0")
        .filter(Boolean)
        .map(entry => {
            if (entry.length < 4 || entry[2] !== " ") {
                throw new Error("Invalid Git status entry");
            }

            const indexStatus = entry.charAt(0);
            const worktreeStatus = entry.charAt(1);

            return {
                path: entry.slice(3),
                indexStatus,
                worktreeStatus,
                untracked:
                    indexStatus === "?" &&
                    worktreeStatus === "?"
            };
        });
}

export function inspectWorkspace(
    workspacePath: string
): WorkspaceState {
    const root = runGit(
        workspacePath,
        ["rev-parse", "--show-toplevel"]
    ).replace(/\r?\n$/, "");

    const headCommit = runGit(
        root,
        ["rev-parse", "--verify", "HEAD^{commit}"]
    ).trim();

    const branchName = runGit(
        root,
        ["rev-parse", "--abbrev-ref", "HEAD"]
    ).trim();

    const statusOutput = runGit(root, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--no-renames",
        "--ignore-submodules=none"
    ]);

    const changes = parseGitStatus(statusOutput);

    return {
        root,
        branch: branchName === "HEAD"
            ? null
            : branchName,
        headCommit,
        isClean: changes.length === 0,
        changes,
        inspectedAt: new Date().toISOString()
    };
}
