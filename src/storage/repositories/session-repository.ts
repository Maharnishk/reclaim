
import type { DatabaseSync } from "node:sqlite";
import type {
    Session,
    SessionStatus
} from "../../types/session.js";

export class SessionRepository {
    constructor(private readonly db: DatabaseSync) {}

    insert(session: Session): void {
        this.db.prepare(`
            INSERT INTO sessions (
                id, task_id, agent,
                external_session_id, status,
                started_at, ended_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            session.id,
            session.taskId,
            session.agent,
            session.externalSessionId ?? null,
            session.status,
            session.startedAt,
            session.endedAt ?? null
        );
    }

    findById(id: string): Session | undefined {
        const row = this.db.prepare(`
            SELECT * FROM sessions WHERE id = ?
        `).get(id);

        return row ? this.mapRow(row) : undefined;
    }

    findByTask(taskId: string): Session[] {
        return this.db.prepare(`
            SELECT * FROM sessions
            WHERE task_id = ?
            ORDER BY started_at, id
        `).all(taskId).map(row => this.mapRow(row));
    }

    private mapRow(row: Record<string, unknown>): Session {
        return {
            id: String(row.id),
            taskId: String(row.task_id),
            agent: String(row.agent),
            status: row.status as SessionStatus,
            startedAt: String(row.started_at),

            ...(row.external_session_id != null
                ? { externalSessionId: String(row.external_session_id) }
                : {}),

            ...(row.ended_at != null
                ? { endedAt: String(row.ended_at) }
                : {})
        };
    }
}
