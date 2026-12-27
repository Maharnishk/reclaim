import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { requireWorkspaceRoot } from "../core/security/workspace-guard.js";
import { TaskRepository } from "./repositories/task-repository.js";
import { withTransaction } from "./transaction.js";

export const CONTINUATION_AGENT = "grok-build";
const WINDOW_MS = 10 * 60 * 1000;

export function assertContinuationTask(db: DatabaseSync, root: string, taskId: string) {
    const task = new TaskRepository(db).findById(taskId);
    if (!task || !isAbsolute(task.workspacePath) || relative(root, task.workspacePath) !== "" ||
        relative(root, realpathSync(task.workspacePath)) !== "") {
        throw new Error("Task does not belong to this workspace");
    }
    if (task.status !== "failed" && task.status !== "interrupted") {
        throw new Error("Task is not eligible for continuation");
    }
    if (!db.prepare("SELECT 1 FROM sessions WHERE task_id=? AND agent=? LIMIT 1").get(taskId, CONTINUATION_AGENT)) {
        throw new Error("Task has no prior Grok session");
    }
    if (db.prepare(`SELECT 1 FROM sessions s LEFT JOIN attempts a ON a.session_id=s.id
        WHERE s.task_id=? AND (s.status='active' OR a.status='running') LIMIT 1`).get(taskId)) {
        throw new Error("Task already has an active execution");
    }
    return task;
}

export function inspectContinuation(db: DatabaseSync, root: string) {
    const row = db.prepare(`SELECT id AS requestId, task_id AS taskId, armed_at AS armedAt,
        expires_at AS expiresAt, observed_task_updated_at AS observedTaskUpdatedAt,
        observed_session_count AS observedSessionCount FROM task_continuation_requests WHERE workspace_path=? AND agent=?`)
        .get(root, CONTINUATION_AGENT);
    if (!row) return null;
    if (typeof row.requestId !== "string" || typeof row.taskId !== "string" ||
        typeof row.armedAt !== "string" || typeof row.expiresAt !== "string" ||
        typeof row.observedTaskUpdatedAt !== "string" || typeof row.observedSessionCount !== "number" ||
        !Number.isSafeInteger(row.observedSessionCount) || row.observedSessionCount < 1 ||
        !Number.isFinite(Date.parse(row.armedAt)) || !Number.isFinite(Date.parse(row.expiresAt))) {
        throw new Error("Invalid continuation record");
    }
    return { requestId: row.requestId, taskId: row.taskId, armedAt: row.armedAt, expiresAt: row.expiresAt,
        observedTaskUpdatedAt: row.observedTaskUpdatedAt, observedSessionCount: row.observedSessionCount,
        status: Date.now() >= Date.parse(row.expiresAt) ? "expired" as const : "armed" as const };
}

export function continuationSessionCount(db: DatabaseSync, taskId: string): number {
    return Number(db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE task_id=?").get(taskId)?.count);
}

export class TaskContinuationService {
    constructor(private readonly db: DatabaseSync) {}

    arm(workspace: string, taskId: string, options: { approved: boolean; offline: boolean }) {
        if (options.approved !== true || options.offline !== true) throw new Error("Explicit approval and offline confirmation required");
        const root = requireWorkspaceRoot(workspace);
        return withTransaction(this.db, () => {
            if (inspectContinuation(this.db, root)) throw new Error("Existing continuation request; cancel it first");
            const task = assertContinuationTask(this.db, root, taskId);
            const sessionCount = continuationSessionCount(this.db, taskId);
            const now = Date.now();
            const requestId = randomUUID();
            const armedAt = new Date(now).toISOString();
            const expiresAt = new Date(now + WINDOW_MS).toISOString();
            this.db.prepare(`INSERT INTO task_continuation_requests
                (id, workspace_path, agent, task_id, armed_at, expires_at, observed_task_updated_at, observed_session_count) VALUES (?,?,?,?,?,?,?,?)`)
                .run(requestId, root, CONTINUATION_AGENT, taskId, armedAt, expiresAt, task.updatedAt, sessionCount);
            return { requestId, taskId, armedAt, expiresAt, status: "armed" as const };
        });
    }

    cancel(workspace: string, requestId: string, approved: boolean) {
        if (approved !== true) throw new Error("Explicit approval required");
        const root = requireWorkspaceRoot(workspace);
        return withTransaction(this.db, () => {
            const request = inspectContinuation(this.db, root);
            if (!request || request.requestId !== requestId) throw new Error("Continuation request changed or not found");
            this.db.prepare("DELETE FROM task_continuation_requests WHERE id=?").run(requestId);
            return { requestId, taskId: request.taskId, status: "cancelled" as const };
        });
    }
}
