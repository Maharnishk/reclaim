
import { randomUUID } from "node:crypto";
import type {
    AgentEvent,
    EventType,
    EventSeverity
} from "../../types/event.js";

export function createEvent(
    sessionId: string,
    attemptId: string | null,
    type: EventType,
    message: string,
    severity: EventSeverity = "info",
    metadata: Record<string, unknown> = {}
): AgentEvent {
    return {
        id: randomUUID(),
        sessionId,
        attemptId,
        type,
        severity,
        message,
        metadata,
        timestamp: new Date().toISOString()
    };
}
