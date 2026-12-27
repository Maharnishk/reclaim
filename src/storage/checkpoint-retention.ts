import type { DatabaseSync } from "node:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { runGit } from "../core/checkpoint/git.js";
import { requireWorkspaceRoot } from "../core/security/workspace-guard.js";
import { withWorkspaceLock } from "../core/security/workspace-lock.js";
import { withTransaction } from "./transaction.js";
import { SCHEMA_VERSION } from "./schema.js";

const PREFIX = "refs/reclaim/checkpoints/";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MIN_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export type RetentionState = "pinned" | "pending" | "retired";

export function checkpointRetentionState(db: DatabaseSync, id: string): RetentionState | undefined {
    return db.prepare("SELECT status FROM checkpoint_retention WHERE checkpoint_id = ?").get(id)?.status as RetentionState | undefined;
}
export function assertCheckpointAvailable(db: DatabaseSync, id: string): void {
    const state = checkpointRetentionState(db, id);
    if (state === "pending" || state === "retired") throw new Error("Checkpoint is retired or retirement is pending");
}
function requireSchema(db: DatabaseSync) {
    if (Number(db.prepare("PRAGMA user_version").get()?.user_version) !== SCHEMA_VERSION) {
        throw new Error(`Retention requires schema V${SCHEMA_VERSION}; run status to migrate first`);
    }
}
function local(root: string, workspace: unknown): boolean {
    if (typeof workspace !== "string" || !isAbsolute(workspace)) return false;
    try { return relative(root, realpathSync(workspace)) === ""; } catch { return false; }
}
function readRef(root: string, ref: string): string | null {
    try { runGit(root, ["symbolic-ref", "--quiet", ref]); }
    catch (error) {
        if ((error as {status?: number}).status !== 1) throw error;
        try { runGit(root, ["show-ref", "--verify", "--quiet", ref]); }
        catch (missing) { if ((missing as {status?: number}).status === 1) return null; throw missing; }
        const hash = runGit(root, ["--no-replace-objects", "show-ref", "--verify", "--hash", ref]).trim();
        if (!HASH.test(hash) || runGit(root, ["--no-replace-objects", "cat-file", "-t", hash]).trim() !== "commit") throw new Error("Invalid checkpoint commit reference");
        return hash;
    }
    throw new Error("Symbolic checkpoint reference; refusing maintenance");
}
interface Approval { approved: boolean; offline: boolean; }
function approve(options: Approval) {
    if (options.approved !== true || options.offline !== true) throw new Error("Explicit approval and offline confirmation required");
}
function identity(id: string, commit: string) {
    if (!ID.test(id) || !HASH.test(commit)) throw new Error("Invalid checkpoint identity");
}

export class CheckpointRetentionService {
    constructor(private readonly db: DatabaseSync) {}
    private rows(root: string) {
        requireSchema(this.db);
        return this.db.prepare(`SELECT c.id AS checkpointId, c.snapshot_commit AS snapshotCommit,
            c.created_at AS createdAt, c.attempt_id AS attemptId, t.id AS taskId,
            t.status AS taskStatus, t.workspace_path AS workspacePath, r.status AS retentionStatus,
            r.expected_commit AS retirementCommit, r.updated_at AS retentionUpdatedAt,
            EXISTS (SELECT 1 FROM validations v WHERE v.checkpoint_id=c.id) AS hasEvidence,
            EXISTS (SELECT 1 FROM sessions x WHERE x.task_id=t.id AND (x.status='active' OR EXISTS
                (SELECT 1 FROM attempts a WHERE a.session_id=x.id AND a.status='running'))) AS hasActiveExecution,
            EXISTS (SELECT 1 FROM checkpoints n WHERE n.attempt_id=c.attempt_id
                AND NOT EXISTS (SELECT 1 FROM checkpoint_retention nr WHERE nr.checkpoint_id=n.id AND nr.status IN ('pending','retired'))
                AND (n.created_at > c.created_at OR (n.created_at=c.created_at AND n.id>c.id))) AS hasNewer
            FROM checkpoints c JOIN sessions s ON s.id=c.session_id JOIN tasks t ON t.id=s.task_id
            LEFT JOIN checkpoint_retention r ON r.checkpoint_id=c.id ORDER BY c.created_at, c.id`).all()
            .filter(row => local(root, row.workspacePath));
    }
    private hasUsableNewer(row: ReturnType<CheckpointRetentionService["rows"]>[number], rows: ReturnType<CheckpointRetentionService["rows"]>, resolve: (id: string) => string | null): boolean {
        return rows.some(n => n.attemptId === row.attemptId && n.retentionStatus !== "pending" && n.retentionStatus !== "retired" &&
            (String(n.createdAt) > String(row.createdAt) || (n.createdAt === row.createdAt && String(n.checkpointId) > String(row.checkpointId))) &&
            ID.test(String(n.checkpointId)) && HASH.test(String(n.snapshotCommit)) && resolve(String(n.checkpointId)) === n.snapshotCommit);
    }
    private policy(row: ReturnType<CheckpointRetentionService["rows"]>[number], now: number): string[] {
        const reasons: string[] = [];
        if (row.retentionStatus === "pinned") reasons.push("pinned");
        if (row.retentionStatus === "retired") reasons.push("retired");
        if (row.taskStatus !== "completed" && row.taskStatus !== "cancelled") reasons.push("task-not-terminal-for-retention");
        if (row.hasActiveExecution !== 0) reasons.push("active-execution");
        if (row.hasEvidence !== 0) reasons.push("validation-evidence");
        if (row.hasNewer !== 1) reasons.push("latest-available-in-attempt");
        const created = Date.parse(String(row.createdAt));
        if (!Number.isFinite(created) || now - created < MIN_AGE_MS) reasons.push("minimum-age-not-met");
        return reasons;
    }
    preview(workspacePath: string) {
        const root = requireWorkspaceRoot(workspacePath);
        const now = Date.now();
        if (this.db.isTransaction) throw new Error("Retention preview requires its own transaction");
        this.db.exec("BEGIN;");
        try {
            const rows = this.rows(root);
            const refs = new Map<string, {commit: string; symbolic: boolean}>();
            const listing = runGit(root, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref)%09%(objecttype)", PREFIX]);
            for (const line of listing.split(/\r?\n/).filter(Boolean)) {
                const [ref, commit, symbolic, type] = line.split("\t");
                if (!ref?.startsWith(PREFIX) || !commit || !HASH.test(commit)) throw new Error("Unexpected checkpoint reference listing");
                refs.set(ref, {commit, symbolic: Boolean(symbolic) || type !== "commit"});
            }
            const checkpoints = rows.map(row => {
                const id = String(row.checkpointId), commit = String(row.snapshotCommit);
                const reasons = this.policy(row, now);
                if (!ID.test(id) || !HASH.test(commit)) reasons.push("invalid-identity");
                const ref = refs.get(PREFIX + id);
                if (row.hasNewer === 1 && !this.hasUsableNewer(row, rows, other => {
                    const entry = refs.get(PREFIX + other);
                    return entry && !entry.symbolic ? entry.commit : null;
                })) reasons.push("no-usable-newer-reference");
                if (ref?.symbolic || (ref && ref.commit !== commit)) reasons.push("reference-mismatch");
                if (!ref && row.retentionStatus !== "pending" && row.retentionStatus !== "retired") reasons.push("reference-missing");
                if (row.retentionStatus === "pending" && row.retirementCommit !== commit) reasons.push("retirement-identity-mismatch");
                if (row.retentionStatus === "retired" && ref) reasons.push("retired-reference-present");
                return { checkpointId: id, snapshotCommit: commit, taskId: row.taskId, attemptId: row.attemptId,
                    createdAt: row.createdAt, status: row.retentionStatus ?? "available", eligible: reasons.length === 0,
                    reasons, referencePresent: Boolean(ref) };
            });
            return { workspace: root, minimumAgeDays: 30, checkpoints, generatedAt: new Date(now).toISOString(),
                limitations: ["Advisory preview; retirement rechecks policy and direct reference identity.", "No automatic deletion or garbage collection."] };
        } finally { this.db.exec("ROLLBACK;"); }
    }
    setPinned(workspacePath: string, id: string, commit: string, pinned: boolean, options: Approval) {
        approve(options); identity(id, commit);
        const root = requireWorkspaceRoot(workspacePath);
        return withWorkspaceLock(root, () => withTransaction(this.db, () => {
            const row = this.rows(root).find(r => r.checkpointId === id);
            if (!row || row.snapshotCommit !== commit) throw new Error("Checkpoint not found in workspace or expected commit changed");
            assertCheckpointAvailable(this.db, id);
            if (readRef(root, PREFIX + id) !== commit) throw new Error("Checkpoint reference missing or mismatched");
            if (pinned) this.db.prepare(`INSERT INTO checkpoint_retention(checkpoint_id,status,expected_commit,updated_at)
                VALUES (?, 'pinned', ?, ?) ON CONFLICT(checkpoint_id) DO UPDATE SET updated_at=excluded.updated_at`).run(id, commit, new Date().toISOString());
            else this.db.prepare("DELETE FROM checkpoint_retention WHERE checkpoint_id=? AND status='pinned'").run(id);
            return {checkpointId: id, status: pinned ? "pinned" : "available"};
        }));
    }
    retire(workspacePath: string, id: string, commit: string, options: Approval) {
        approve(options); identity(id, commit);
        const root = requireWorkspaceRoot(workspacePath), ref = PREFIX + id;
        return withWorkspaceLock(root, () => {
            const check = () => {
                const rows = this.rows(root);
                const row = rows.find(r => r.checkpointId === id);
                if (!row || row.snapshotCommit !== commit) throw new Error("Checkpoint not found in workspace or expected commit changed");
                const reasons = this.policy(row, Date.now());
                if (reasons.length) throw new Error(`Checkpoint protected: ${reasons.join(", ")}`);
                if (!this.hasUsableNewer(row, rows, other => readRef(root, PREFIX + other))) throw new Error("Checkpoint protected: no-usable-newer-reference");
                if (row.retentionStatus === "pending" && row.retirementCommit !== commit) throw new Error("Retirement identity changed");
                const actual = readRef(root, ref);
                if (actual !== commit && !(actual === null && row.retentionStatus === "pending")) throw new Error("Checkpoint reference missing or mismatched");
                return {row, actual};
            };
            // Durable intent first: recovery and repair must never treat a partially
            // retired checkpoint as available, even if the process crashes.
            withTransaction(this.db, () => {
                const {row} = check();
                if (row.retentionStatus !== "pending") this.db.prepare(`INSERT INTO checkpoint_retention
                    (checkpoint_id,status,expected_commit,updated_at) VALUES (?, 'pending', ?, ?)`).run(id, commit, new Date().toISOString());
            });
            return withTransaction(this.db, () => {
                const {actual} = check();
                if (actual !== null) {
                    const hooks = mkdtempSync(join(tmpdir(), "reclaim-retire-hooks-"));
                    try { runGit(root, ["-c", `core.hooksPath=${hooks}`, "--no-replace-objects", "update-ref", "--no-deref", "-d", ref, commit]); }
                    finally { rmSync(hooks, {recursive:true, force:true}); }
                }
                if (readRef(root, ref) !== null) throw new Error("Reference still present; inspect pending retirement");
                this.db.prepare("UPDATE checkpoint_retention SET status='retired', updated_at=? WHERE checkpoint_id=? AND status='pending'").run(new Date().toISOString(), id);
                return {checkpointId:id, snapshotCommit:commit, status:"retired" as const, metadataPreserved:true};
            });
        });
    }
}
