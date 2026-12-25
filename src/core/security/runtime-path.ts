import { lstatSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "../checkpoint/git.js";

export function assertLocalPath(path: string, directory: boolean): void {
    let stat;
    try {
        stat = lstatSync(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
    }
    if (stat.isSymbolicLink() ||
        (directory ? !stat.isDirectory() : !stat.isFile())) {
        throw new Error("Invalid RECLAIM runtime path");
    }
}

// Call only with a canonical, already validated repository root.
// Missing paths are permitted for CLI initialization.
export function validateRuntimePaths(root: string) {
    const runtime = join(root, ".reclaim");
    const databasePath = join(runtime, "reclaim.db");
    const configPath = join(runtime, "grok-config.json");
    assertLocalPath(runtime, true);
    const files = [
        "reclaim.db", "reclaim.db-wal", "reclaim.db-shm",
        "reclaim.db-journal", "grok-config.json"
    ];
    for (const file of files) {
        assertLocalPath(join(runtime, file), false);
    }
    const tracked = runGit(root, ["ls-files", "-z", "--", ".reclaim"]);
    if (tracked.length > 0) {
        throw new Error("RECLAIM runtime files are tracked by Git");
    }
    for (const file of files) {
        try {
            runGit(root, ["check-ignore", "--quiet", "--", `.reclaim/${file}`]);
        } catch {
            throw new Error("Add .reclaim/ to .gitignore before initialization");
        }
    }
    return { runtime, databasePath, configPath };
}
