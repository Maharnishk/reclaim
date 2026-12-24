
import type { DatabaseSync } from "node:sqlite";
import type {
    AgentEvent,
    EventType,
    EventSeverity
} from "../../types/event.js";

export class EventRepository {
    constructor(private readonly db: DatabaseSync) {}

    append(event: AgentEvent): void {
        this.db.prepare(`
            INSERT INTO events (
                id, session_id, attempt_id,
                type, severity, message,
                metadata, timestamp
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            event.id,
            event.sessionId,
            event.attemptId,
            event.type,
            event.severity,
            event.message,
            JSON.stringify(event.metadata),
            event.timestamp
        );
    }

    getBySession(sessionId: string): AgentEvent[] {
        return this.db.prepare(`
            SELECT * FROM events
            WHERE session_id = ?
            ORDER BY sequence ASC
        `).all(sessionId).map(row => this.mapRow(row));
    }

    getByAttempt(attemptId: string): AgentEvent[] {
        return this.db.prepare(`
            SELECT * FROM events
            WHERE attempt_id = ?
            ORDER BY sequence ASC
        `).all(attemptId).map(row => this.mapRow(row));
    }

    count(): number {
        const row = this.db.prepare(`
            SELECT COUNT(*) AS total FROM events
        `).get();

        return Number(row?.total ?? 0);
    }

    private mapRow(row: Record<string, unknown>): AgentEvent {
        return {
            id: String(row.id),
            sessionId: String(row.session_id),
            attemptId: row.attempt_id == null
                ? null
                : String(row.attempt_id),
            type: row.type as EventType,
            severity: row.severity as EventSeverity,
            message: String(row.message),
            metadata: JSON.parse(String(row.metadata)),
            timestamp: String(row.timestamp)
        };
    }
}
