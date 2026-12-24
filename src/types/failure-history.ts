
export interface FailureOccurrence {
    sessionId: string;
    attemptId: string;
    attemptNumber: number;
    timestamp: string;
}

export interface RepeatedFailure {
    fingerprint: string;
    fingerprintVersion: number;
    occurrenceCount: number;
    affectedSessions: number;
    firstSeenAt: string;
    lastSeenAt: string;
    occurrences: FailureOccurrence[];
}

export interface FailureReport {
    taskId: string;
    totalFailedAttempts: number;
    skippedFailures: number;
    uniqueFailures: number;
    repeatedFailures: RepeatedFailure[];
}
