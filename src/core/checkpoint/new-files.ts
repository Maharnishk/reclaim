import { lstatSync, realpathSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { runGit } from "./git.js";

// Conservative opt-in policy for newly created source files only.
export const MAX_NEW_FILES = 32;
export const MAX_NEW_FILE_BYTES = 1024 * 1024;
export const MAX_NEW_TOTAL_BYTES = 8 * 1024 * 1024;

const extensions = new Set([
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py",
    ".java", ".c", ".cpp", ".h", ".hpp", ".rs", ".go", ".cs",
    ".html", ".css", ".scss", ".sql"
]);
const excludedDirectories = new Set([
    "node_modules", "vendor", "dist", "build", "coverage", "target"
]);

// Can be called at configuration load before the files exist.
export function validateNewFileSelection(requested: unknown): string[] {
    if (!Array.isArray(requested) || requested.length > MAX_NEW_FILES) {
        throw new Error("Invalid new-file selection size");
    }
    const seen = new Set<string>();
    const selected: string[] = [];
    for (const path of requested as unknown[]) {
        // Portable relative file names only. No pathspecs, traversal or hidden paths.
        if (typeof path !== "string" || path.length > 240 ||
            !path.split("/").every(part =>
                /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) &&
                !part.endsWith(".") &&
                !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part) &&
                !excludedDirectories.has(part.toLowerCase()) &&
                !/(?:secret|credential|password|private[-_.]?key|api[-_.]?key|token)/i.test(part)
            ) || !extensions.has(extname(path).toLowerCase())) {
            throw new Error("New-file path is outside the supported source-file policy");
        }
        const key = path.toLowerCase();
        if (seen.has(key)) throw new Error("Duplicate new-file selection");
        seen.add(key);
        selected.push(path);
    }
    return selected.sort();
}

export function validateNewFiles(
    workspaceRoot: string,
    requested: readonly string[]
): string[] {
    const selected = validateNewFileSelection(requested);
    if (selected.length === 0) return [];
    const root = realpathSync(workspaceRoot);
    const untracked = new Set(runGit(root, [
        "ls-files", "--others", "--exclude-standard", "-z"
    ]).split("\0").filter(Boolean));
    const headTracked = new Set(runGit(root, [
        "ls-tree", "-r", "--name-only", "-z", "HEAD"
    ]).split("\0").filter(Boolean));
    let total = 0;
    for (const path of selected) {
        if (!untracked.has(path) || headTracked.has(path)) {
            throw new Error("Selected file must be untracked and not ignored");
        }
        const parts = path.split("/");
        let current = root;
        for (const [index, part] of parts.entries()) {
            current = join(current, part);
            const stat = lstatSync(current);
            if (stat.isSymbolicLink() || relative(current, realpathSync(current)) !== "") {
                throw new Error("New-file selection must not traverse symbolic links");
            }
            if (index < parts.length - 1) {
                if (!stat.isDirectory()) throw new Error("Invalid new-file parent directory");
            } else {
                if (!stat.isFile() || stat.nlink !== 1) {
                    throw new Error("New-file selection must be a regular, non-hardlinked file");
                }
                if (stat.size > MAX_NEW_FILE_BYTES) throw new Error("New-file size limit exceeded");
                total += stat.size;
                if (total > MAX_NEW_TOTAL_BYTES) throw new Error("Total new-file size limit exceeded");
            }
        }
    }
    return selected;
}

// Check the actual temporary-index entries, including post-filter sizes.
export function verifyNewFileEntries(
    root: string,
    baseCommit: string,
    selected: readonly string[],
    git: (args: readonly string[]) => string
): void {
    const added = git([
        "diff", "--cached", "--no-renames", "--no-ext-diff", "--no-textconv",
        "--name-only", "--diff-filter=A", "-z", baseCommit, "--"
    ]).split("\0").filter(Boolean).sort();
    if (JSON.stringify(added) !== JSON.stringify(selected)) {
        throw new Error("Unexpected new files in snapshot index");
    }
    let total = 0;
    for (const path of selected) {
        const entry = git(["--literal-pathspecs", "ls-files", "--stage", "-z", "--", path]);
        const match = /^(100644|100755) ([0-9a-f]{40}|[0-9a-f]{64}) 0\t([^\0]+)\0$/.exec(entry);
        const oid = match?.[2];
        if (!oid || match?.[3] !== path) throw new Error("Unexpected new-file index entry");
        const size = Number(runGit(root, ["cat-file", "-s", oid]).trim());
        if (!Number.isSafeInteger(size) || size < 0 || size > MAX_NEW_FILE_BYTES) {
            throw new Error("New-file blob size limit exceeded");
        }
        total += size;
        if (total > MAX_NEW_TOTAL_BYTES) throw new Error("Total new-file blob size limit exceeded");
    }
}
