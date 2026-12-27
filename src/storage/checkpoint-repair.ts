import type { DatabaseSync } from "node:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { runGit } from "../core/checkpoint/git.js";
import { requireWorkspaceRoot } from "../core/security/workspace-guard.js";
import { withWorkspaceLock } from "../core/security/workspace-lock.js";
import { assertCheckpointAvailable } from "./checkpoint-retention.js";
import { SCHEMA_VERSION } from "./schema.js";

const PREFIX = "refs/reclaim/checkpoints/";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export interface CheckpointRepairOptions {
    checkpointId: string;
    expectedCommit: string;
    approved: boolean;
    offline: boolean;
}

function assertIdentity(id: string, commit: string): void {
    if (!ID.test(id) || !HASH.test(commit)) {
        throw new Error("Invalid checkpoint ID or commit hash");
    }
}

function readTransaction<T>(db: DatabaseSync, operation: () => T): T {
    if (db.isTransaction) throw new Error("Checkpoint maintenance requires its own read transaction");
    db.exec("BEGIN;");
    try {
        const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
        if (version !== SCHEMA_VERSION) throw new Error(`Checkpoint maintenance requires schema V${SCHEMA_VERSION}; found V${version}`);
        return operation();
    } finally {
        db.exec("ROLLBACK;");
    }
}

// Resolve raw Git objects rather than replacement objects or peeled tags.
function inspectCommit(root: string, commit: string) {
    const git = (args: readonly string[]) => runGit(root, ["--no-replace-objects", ...args]);
    if (git(["cat-file", "-t", commit]).trim() !== "commit") {
        throw new Error("Expected a Git commit object");
    }
    const raw = git(["cat-file", "-p", commit]);
    const headerEnd = raw.indexOf("\n\n");
    if (headerEnd < 0) throw new Error("Malformed Git commit object");
    const headers = raw.slice(0, headerEnd).split("\n");
    const trees = headers.filter(line => line.startsWith("tree ")).map(line => line.slice(5));
    const parents = headers.filter(line => line.startsWith("parent ")).map(line => line.slice(7));
    const tree = trees[0];
    if (trees.length !== 1 || !tree || !HASH.test(tree) || tree.length !== commit.length ||
        parents.length !== 1 || !parents[0] || !HASH.test(parents[0]) || parents[0].length !== commit.length) {
        throw new Error("Expected a snapshot commit with one parent and a valid tree");
    }
    if (git(["cat-file", "-t", tree]).trim() !== "tree" || git(["cat-file", "-t", parents[0]]).trim() !== "commit") {
        throw new Error("Snapshot tree or parent is unavailable");
    }
    return { tree, parent: parents[0] };
}

function requireAbsentRef(root: string, ref: string): void {
    // symbolic-ref detects even a dangling symbolic reference. Only its documented
    // exit code 1 (not symbolic) is accepted; other failures are not absence.
    try {
        runGit(root, ["symbolic-ref", "--quiet", ref]);
    } catch (error) {
        if ((error as { status?: number }).status !== 1) throw error;
        try {
            runGit(root, ["show-ref", "--verify", "--quiet", ref]);
        } catch (showError) {
            if ((showError as { status?: number }).status === 1) return;
            throw showError;
        }
        throw new Error("Checkpoint reference already exists; refusing to overwrite it");
    }
    throw new Error("Checkpoint reference is symbolic; refusing to overwrite it");
}

export class CheckpointRepairService {
    constructor(private readonly db: DatabaseSync) {}

    repairMissingReference(workspacePath: string, options: CheckpointRepairOptions) {
        if (options.approved !== true || options.offline !== true) {
            throw new Error("Explicit approval and offline confirmation required");
        }
        assertIdentity(options.checkpointId, options.expectedCommit);
        const root = requireWorkspaceRoot(workspacePath);
        return withWorkspaceLock(root, () => readTransaction(this.db, () => {
            const row = this.db.prepare(`
                SELECT c.snapshot_commit AS snapshotCommit, c.base_commit AS baseCommit,
                       t.workspace_path AS workspacePath
                FROM checkpoints c JOIN sessions s ON s.id = c.session_id
                JOIN tasks t ON t.id = s.task_id WHERE c.id = ?
            `).get(options.checkpointId);
            if (!row) throw new Error("Checkpoint metadata not found");
            assertCheckpointAvailable(this.db, options.checkpointId);
            if (typeof row.workspacePath !== "string" || !isAbsolute(row.workspacePath) ||
                relative(root, realpathSync(row.workspacePath)) !== "") {
                throw new Error("Checkpoint belongs to another workspace");
            }
            if (row.snapshotCommit !== options.expectedCommit) throw new Error("Checkpoint metadata changed or expected commit does not match");
            if (typeof row.baseCommit !== "string" || !HASH.test(row.baseCommit) || row.baseCommit.length !== options.expectedCommit.length) {
                throw new Error("Invalid recorded base commit");
            }
            const ref = PREFIX + options.checkpointId;
            requireAbsentRef(root, ref);
            const object = inspectCommit(root, options.expectedCommit);
            if (object.parent !== row.baseCommit) throw new Error("Snapshot parent does not match recorded base commit");

            // Disable repository hooks for the reference mutation. The old all-zero
            // object ID is a compare-and-create condition, not a forced replacement.
            const hooks = mkdtempSync(join(tmpdir(), "reclaim-repair-hooks-"));
            try {
                runGit(root, ["-c", `core.hooksPath=${hooks}`, "--no-replace-objects",
                    "update-ref", "--no-deref", ref, options.expectedCommit,
                    "0".repeat(options.expectedCommit.length)]);
            } finally {
                rmSync(hooks, { recursive: true, force: true });
            }
            const actual = runGit(root, ["--no-replace-objects", "show-ref", "--verify", "--hash", ref]).trim();
            if (actual !== options.expectedCommit) throw new Error("Reference verification failed; inspect state before retrying");
            return { status: "reference-repaired" as const, checkpointId: options.checkpointId,
                ref, snapshotCommit: actual, baseCommit: row.baseCommit, repairedAt: new Date().toISOString() };
        }));
    }

    // Unmatched refs are not necessarily orphans. Never attribute a snapshot to an
    // execution based on its commit message, timestamp, or matching base alone.
    inspectUnmatched(workspacePath: string, checkpointId: string, expectedCommit: string) {
        assertIdentity(checkpointId, expectedCommit);
        const root = requireWorkspaceRoot(workspacePath);
        return readTransaction(this.db, () => {
            const record = this.db.prepare("SELECT id FROM checkpoints WHERE id = ?").get(checkpointId);
            if (record) throw new Error("Checkpoint metadata exists in this database; use inspect-recovery");
            const ref = PREFIX + checkpointId;
            const actual = runGit(root, ["--no-replace-objects", "show-ref", "--verify", "--hash", ref]).trim();
            if (actual !== expectedCommit) throw new Error("Reference changed or expected commit does not match");
            const object = inspectCommit(root, actual);
            return { status: "unmatched-reference" as const, checkpointId, ref, snapshotCommit: actual,
                baseCommit: object.parent, tree: object.tree, ownership: "unknown" as const,
                preserved: true, limitations: ["No task or attempt attribution is established.",
                    "This reference may belong to another worktree or database.",
                    "Commit headers and tree identity checked; full object integrity not verified."] };
        });
    }
}
