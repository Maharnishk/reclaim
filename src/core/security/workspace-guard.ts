import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { inspectWorkspace } from "../checkpoint/workspace.js";

// Applies to external entry points, not the temporary index
// environment deliberately created inside the snapshot engine.
export function requireWorkspaceRoot(path: string): string {
    for (const key of [
        "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
        "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES"
    ]) {
        if (process.env[key] !== undefined) {
            throw new Error(`Unsupported Git environment override: ${key}`);
        }
    }
    const root = realpathSync(path);
    const workspace = inspectWorkspace(root);
    if (relative(root, realpathSync(workspace.root)) !== "") {
        throw new Error("Run RECLAIM from the Git repository root");
    }
    return root;
}
