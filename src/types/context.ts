
import type { TaskStatus } from "./task.js";
import type { AttemptStatus } from "./attempt.js";
import type { CheckpointScore } from "./scoring.js";

import type {
    CheckpointEvidenceAssessment
} from "./evidence.js";

export interface AttemptContext {
    sessionId: string;
    attemptId: string;
    attemptNumber: number;
    agent: string;
    status: AttemptStatus;
    startedAt: string;
    endedAt: string | null;
    repeatedFailureFingerprint: string | null;
}

export interface RepeatedFailureContext {
    fingerprint: string;
    fingerprintVersion: number;
    occurrenceCount: number;
    affectedSessions: number;
}

export interface RecoveryContext {
    schemaVersion: 1;

    task: {
        id: string;
        title: string;
        description: string;
        status: TaskStatus;
    };

    checkpoint: {
        id: string;
        label: string;
        baseCommit: string;
        snapshotCommit: string;
        createdAt: string;
    };

    score: CheckpointScore;
    evidence: CheckpointEvidenceAssessment;

    history: {
        totalAttempts: number;
        omittedAttempts: number;
        totalFailedAttempts: number;
        skippedFailures: number;
        recentAttempts: AttemptContext[];
        repeatedFailures: RepeatedFailureContext[];
        omittedFailureGroups: number;
    };

    limitations: string[];
    requiresApproval: true;
    generatedAt: string;
}
