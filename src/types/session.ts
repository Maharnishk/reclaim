
export type SessionStatus =
    | "active"
    | "completed"
    | "failed"
    | "interrupted"
    | "cancelled";

export interface Session {
    id: string;
    taskId: string;
    agent: string;
    externalSessionId?: string;
    status: SessionStatus;
    startedAt: string;
    endedAt?: string;
}
