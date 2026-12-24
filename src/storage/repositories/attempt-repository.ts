
import type { DatabaseSync } from "node:sqlite";
import type {
    Attempt,
    AttemptStatus
} from "../../types/attempt.js";

export class AttemptRepository {
    constructor(private readonly db: DatabaseSync) {}

    insert(attempt: Attempt): void {
        this.db.prepare(`
            INSERT INTO attempts (
                id, session_id, attempt_number,
                objective, status, started_at,
                ended_at, failure_reason
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            attempt.id,
            attempt.sessionId,
            attempt.attemptNumber,
            attempt.objective,
            attempt.status,
            attempt.startedAt,
            attempt.endedAt ?? null,
            attempt.failureReason ?? null
        );
    }

    findById(id: string): Attempt | undefined {
        const row = this.db.prepare(`
            SELECT * FROM attempts WHERE id = ?
        `).get(id);

        return row ? this.mapRow(row) : undefined;
    }

    findBySession(sessionId: string): Attempt[] {
        return this.db.prepare(`
            SELECT * FROM attempts
            WHERE session_id = ?
            ORDER BY attempt_number ASC
        `).all(sessionId).map(row => this.mapRow(row));
    }

    private mapRow(row: Record<string, unknown>): Attempt {
        return {
            id: String(row.id),
            sessionId: String(row.session_id),
            attemptNumber: Number(row.attempt_number),
            objective: String(row.objective),
            status: row.status as AttemptStatus,
            startedAt: String(row.started_at),

            ...(row.ended_at != null
                ? { endedAt: String(row.ended_at) }
                : {}),

            ...(row.failure_reason != null
                ? { failureReason: String(row.failure_reason) }
                : {})
        };
    }
}
