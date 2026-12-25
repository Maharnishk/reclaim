

export type EventType =
    | "session.started"
    | "session.ended"
    | "attempt.started"
    | "attempt.succeeded"
    | "attempt.failed"
    | "attempt.interrupted"
    | "attempt.cancelled"
    | "file.modified"
    | "validation.completed"
    | "checkpoint.created"
    | "checkpoint.failed"
    | "recovery.recommended";


export type EventSeverity =
    | "info"
    | "warning"
    | "error";

export interface AgentEvent {
    id: string;
    sessionId: string;
    attemptId: string | null;
    type: EventType;
    severity: EventSeverity;
    message: string;
    metadata: Record<string, unknown>;
    timestamp: string;
}
