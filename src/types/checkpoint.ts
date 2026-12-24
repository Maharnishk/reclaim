
export interface Checkpoint {
    id: string;
    sessionId: string;
    attemptId: string;
    label: string;
    baseCommit: string;
    snapshotCommit: string;
    createdAt: string;
}
