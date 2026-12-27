import type { CaptureProtection } from "./capture-protection.js";
import type { FileChangeStatus } from "../../types/comparison.js";

const MAX_MANIFEST_PATHS = 2048;
const statuses: Record<string, FileChangeStatus> = {
    A: "added", M: "modified", D: "deleted", T: "type-changed"
};

export interface CaptureManifest {
    schemaVersion: 1;
    // Absent on checkpoints created before capture protection.
    protection?: CaptureProtection;
    baseCommit: string;
    tree: string;
    coverage: "tracked-only" | "tracked-and-selected-new";
    includedNewFiles: string[];
    totalChangedPaths: number;
    omittedChangedPaths: number;
    changes: { path: string; status: FileChangeStatus }[];
}

// Describe the actual candidate tree, not the mutable working directory.
// Limit the stored path list, not the capture itself.
export function createCaptureManifest(
    baseCommit: string,
    tree: string,
    selected: readonly string[],
    git: (args: readonly string[]) => string
): CaptureManifest {
    const raw = git([
        "diff", "--no-renames", "--no-ext-diff", "--no-textconv",
        "--ignore-submodules=none", "--name-status", "-z", baseCommit, tree, "--"
    ]);
    const fields = raw.split("\0");
    if (fields.pop() !== "" || fields.length % 2 !== 0) {
        throw new Error("Invalid capture manifest output");
    }
    const changes: CaptureManifest["changes"] = [];
    const added: string[] = [];
    for (let i = 0; i < fields.length; i += 2) {
        const status = statuses[fields[i]!];
        const path = fields[i + 1]!;
        if (!status || !path || path.includes("\uFFFD")) {
            throw new Error("Unsupported capture manifest entry");
        }
        if (status === "added") added.push(path);
        if (changes.length < MAX_MANIFEST_PATHS) changes.push({ path, status });
    }
    if (JSON.stringify(added.sort()) !== JSON.stringify([...selected].sort())) {
        throw new Error("Unexpected new files in capture manifest");
    }
    const totalChangedPaths = fields.length / 2;
    return {
        schemaVersion: 1, baseCommit, tree,
        coverage: selected.length ? "tracked-and-selected-new" : "tracked-only",
        includedNewFiles: [...selected], totalChangedPaths,
        omittedChangedPaths: totalChangedPaths - changes.length, changes
    };
}
