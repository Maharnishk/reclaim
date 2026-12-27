import type { DatabaseSync } from "node:sqlite";
import { inspectOperationLock } from "../core/security/lock-recovery.js";
import { isAbsolute, relative } from "node:path";
import { runGit } from "../core/checkpoint/git.js";
import { requireWorkspaceRoot } from "../core/security/workspace-guard.js";
import { workspaceLockPath } from "../core/security/workspace-lock.js";
import { SCHEMA_VERSION } from "./schema.js";

const PREFIX = "refs/reclaim/checkpoints/";

// Inspection is advisory: Git and SQLite cannot share an atomic read snapshot.
// Never remove a lock, replay an event or infer that an active session is dead.
export class ReconciliationService {
    constructor(private readonly db: DatabaseSync) {}

    inspect(workspacePath: string) {
        const root = requireWorkspaceRoot(workspacePath);
        const lockPath = workspaceLockPath(root);
        const lock = inspectOperationLock(lockPath);
        const lockStatus = lock.status;

        if (this.db.isTransaction) {
            throw new Error("Reconciliation inspection requires its own read transaction");
        }
        this.db.exec("BEGIN;");
        try {
            const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version);
            if (version !== SCHEMA_VERSION) {
                throw new Error(`Reconciliation requires schema V${SCHEMA_VERSION}; found V${version}`);
            }
            const receipts = this.db.prepare(`
                SELECT agent, event_id AS eventId, external_session_id AS externalSessionId,
                       event_type AS eventType, status, received_at AS receivedAt, updated_at AS updatedAt
                FROM agent_event_receipts r WHERE status IN ('processing', 'uncertain')
                AND NOT EXISTS (SELECT 1 FROM agent_receipt_reviews v
                    WHERE v.agent = r.agent AND v.event_id = r.event_id
                    AND v.observed_status = r.status AND v.observed_updated_at = r.updated_at)
                ORDER BY received_at, agent, event_id
            `).all();
            const reviewedReceipts = this.db.prepare(`
                SELECT agent, event_id AS eventId, observed_status AS observedStatus,
                       observed_updated_at AS observedUpdatedAt, reason, reviewed_at AS reviewedAt
                FROM agent_receipt_reviews ORDER BY reviewed_at, agent, event_id
            `).all();
            const activeSessions = this.db.prepare(`
                SELECT s.id AS sessionId, s.task_id AS taskId, s.agent,
                       s.status AS sessionStatus, t.status AS taskStatus,
                       s.started_at AS startedAt,
                       (SELECT COUNT(*) FROM attempts a WHERE a.session_id = s.id AND a.status = 'running') AS runningAttempts
                FROM sessions s JOIN tasks t ON t.id = s.task_id
                WHERE s.status = 'active' OR EXISTS (
                    SELECT 1 FROM attempts a WHERE a.session_id = s.id AND a.status = 'running'
                ) ORDER BY s.started_at, s.id
            `).all();
            // Historical warnings are not proof of a still-unresolved operation.
            const checkpointFailureHistory = this.db.prepare(`
                SELECT e.id AS eventId, e.session_id AS sessionId,
                       e.attempt_id AS attemptId, e.timestamp, e.message
                FROM events e WHERE e.type = 'checkpoint.failed'
                ORDER BY e.sequence DESC LIMIT 50
            `).all();
            const rows = this.db.prepare(`
                SELECT c.id AS checkpointId, c.snapshot_commit AS snapshotCommit,
                       t.workspace_path AS workspacePath, r.status AS retentionStatus, r.expected_commit AS retirementCommit
                FROM checkpoints c JOIN sessions s ON s.id = c.session_id
                JOIN tasks t ON t.id = s.task_id
                LEFT JOIN checkpoint_retention r ON r.checkpoint_id=c.id ORDER BY c.id
            `).all();
            const localRows = rows.filter(row => typeof row.workspacePath === "string" &&
                isAbsolute(row.workspacePath) && relative(root, row.workspacePath) === "");

            const refs = new Map<string, string>();
            const listing = runGit(root, ["for-each-ref", "--format=%(refname)%09%(objectname)", PREFIX]);
            for (const line of listing.split(/\r?\n/).filter(Boolean)) {
                const [ref, hash] = line.split("\t");
                if (!ref || !ref.startsWith(PREFIX) || !hash || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) {
                    throw new Error("Unexpected checkpoint reference listing");
                }
                refs.set(ref, hash);
            }
            const expected = new Set(localRows.map(row => PREFIX + String(row.checkpointId)));
            const missingReferences: { checkpointId: string; expectedCommit: string }[] = [];
            const mismatchedReferences: { checkpointId: string; expectedCommit: string; actualCommit: string }[] = [];
            const retentionReview: { checkpointId: string; status: string; expectedCommit: string; actualCommit: string | null }[] = [];
            let retiredRecords = 0;
            for (const row of localRows) {
                const checkpointId = String(row.checkpointId);
                const expectedCommit = String(row.snapshotCommit);
                const actualCommit = refs.get(PREFIX + checkpointId);
                if (row.retentionStatus === "pending" || row.retentionStatus === "retired") {
                    if (row.retentionStatus === "retired") retiredRecords++;
                    if (row.retentionStatus === "pending" || actualCommit !== undefined || row.retirementCommit !== expectedCommit) {
                        retentionReview.push({checkpointId, status: String(row.retentionStatus), expectedCommit, actualCommit: actualCommit ?? null});
                    }
                    continue;
                }
                if (actualCommit === undefined) missingReferences.push({ checkpointId, expectedCommit });
                else if (actualCommit !== expectedCommit) mismatchedReferences.push({ checkpointId, expectedCommit, actualCommit });
            }
            const unmatchedReferences = [...refs].filter(([ref]) => !expected.has(ref))
                .map(([ref, commit]) => ({ ref, commit }));
            return {
                schemaVersion: 1 as const,
                workspace: root,
                lock,
                unresolvedReceipts: receipts,
                reviewedReceipts,
                activeSessions,
                checkpointFailureHistory,
                checkpoints: {
                    localRecords: localRows.length,
                    otherWorkspaceRecords: rows.length - localRows.length,
                    repositoryReferences: refs.size,
                    missingReferences, mismatchedReferences, unmatchedReferences, retiredRecords, retentionReview
                },
                requiresReview: lockStatus !== "absent" || receipts.length > 0 || activeSessions.length > 0 ||
                    retentionReview.length > 0 || missingReferences.length > 0 || mismatchedReferences.length > 0 || unmatchedReferences.length > 0 || rows.length !== localRows.length,
                limitations: [
                    "Active sessions and existing locks may belong to live processes.",
                    "Reviewed receipts remain blocked from replay; acknowledgment is not successful processing.",
                    "Checkpoint failure history shows up to 50 recent warnings; it does not establish unresolved state.",
                    "Unmatched references may belong to another linked worktree or database.",
                    "Git reference identity is compared; object integrity is not independently verified.",
                    "Git and database observations are not atomic; inspect while other operations are stopped."
                ],
                generatedAt: new Date().toISOString()
            };
        } finally {
            this.db.exec("ROLLBACK;");
        }
    }
}
