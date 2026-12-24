
export type AttemptStatus =
    | "running"
    | "succeeded"
    | "failed"
    | "interrupted"
    | "cancelled";

export interface Attempt {
    id: string;
    sessionId: string;
    attemptNumber: number;
    objective: string;
    status: AttemptStatus;
    startedAt: string;
    endedAt?: string;
    failureReason?: string;
}
