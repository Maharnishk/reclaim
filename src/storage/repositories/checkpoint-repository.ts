
import type { DatabaseSync } from "node:sqlite";
import type { Checkpoint } from "../../types/checkpoint.js";

export class CheckpointRepository {
    constructor(private readonly db: DatabaseSync) {}

    insert(checkpoint: Checkpoint): void {
        this.db.prepare(`
            INSERT INTO checkpoints (
                id,
                session_id,
                attempt_id,
                label,
                base_commit,
                snapshot_commit,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            checkpoint.id,
            checkpoint.sessionId,
            checkpoint.attemptId,
            checkpoint.label,
            checkpoint.baseCommit,
            checkpoint.snapshotCommit,
            checkpoint.createdAt
        );
    }

    findById(id: string): Checkpoint | undefined {
        const row = this.db.prepare(`
            SELECT * FROM checkpoints
            WHERE id = ?
        `).get(id);

        return row ? this.mapRow(row) : undefined;
    }

    findBySession(sessionId: string): Checkpoint[] {
        return this.db.prepare(`
            SELECT * FROM checkpoints
            WHERE session_id = ?
            ORDER BY created_at ASC, id ASC
        `).all(sessionId).map(row => this.mapRow(row));
    }

    findByAttempt(attemptId: string): Checkpoint[] {
        return this.db.prepare(`
            SELECT * FROM checkpoints
            WHERE attempt_id = ?
            ORDER BY created_at ASC, id ASC
        `).all(attemptId).map(row => this.mapRow(row));
    }

    private mapRow(
        row: Record<string, unknown>
    ): Checkpoint {
        return {
            id: String(row.id),
            sessionId: String(row.session_id),
            attemptId: String(row.attempt_id),
            label: String(row.label),
            baseCommit: String(row.base_commit),
            snapshotCommit: String(row.snapshot_commit),
            createdAt: String(row.created_at)
        };
    }
}
