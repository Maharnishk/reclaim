import { createHash } from "node:crypto";
import { lstatSync, readdirSync, rmdirSync } from "node:fs";
import { workspaceLockPath } from "./workspace-lock.js";

export function inspectOperationLock(path: string): {
    path: string;
    status: "absent" | "present" | "unexpected-path";
    token: string | null;
} {
    try {
        const stat = lstatSync(path, { bigint: true });
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
            return { path, status: "unexpected-path", token: null };
        }
        // Nonempty locks are never eligible for the maintenance command.
        const empty = readdirSync(path).length === 0;
        const token = empty ? createHash("sha256").update(JSON.stringify([
            path, stat.dev.toString(), stat.ino.toString(), stat.birthtimeNs.toString(),
            stat.ctimeNs.toString(), stat.mtimeNs.toString()
        ])).digest("hex") : null;
        return { path, status: "present", token };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return { path, status: "absent", token: null };
    }
}

// This is offline maintenance only: the token detects ordinary changes,
// not live ownership, and does not eliminate filesystem races.
export function releaseAbandonedLock(workspace: string, expectedToken: string,
    options: { approved: boolean; offline: boolean }) {
    if (options.approved !== true || options.offline !== true) {
        throw new Error("Explicit approval and offline confirmation required");
    }
    const path = workspaceLockPath(workspace);
    const current = inspectOperationLock(path);
    if (current.status !== "present" || current.token === null || current.token !== expectedToken) {
        throw new Error("Lock changed, missing or not an empty directory; inspect again");
    }
    // Never recursively delete or accept an arbitrary user-provided path.
    rmdirSync(path);
    return { status: "released" as const, path, requiresStateReview: true as const };
}
