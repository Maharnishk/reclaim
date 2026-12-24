
import type { DatabaseSync } from "node:sqlite";

import { fingerprintFailure } from
    "../core/recovery/fingerprint.js";

import { TaskRepository } from
    "./repositories/task-repository.js";

import { SessionRepository } from
    "./repositories/session-repository.js";

import { AttemptRepository } from
    "./repositories/attempt-repository.js";

import type {
    FailureOccurrence,
    RepeatedFailure,
    FailureReport
} from "../types/failure-history.js";

interface FailureGroup {
    fingerprint: string;
    fingerprintVersion: number;
    occurrences: FailureOccurrence[];
}

export class FailureService {
    private readonly tasks: TaskRepository;
    private readonly sessions: SessionRepository;
    private readonly attempts: AttemptRepository;

    constructor(db: DatabaseSync) {
        this.tasks = new TaskRepository(db);
        this.sessions = new SessionRepository(db);
        this.attempts = new AttemptRepository(db);
    }

    analyzeTask(taskId: string): FailureReport {
        const task = this.tasks.findById(taskId);

        if (!task) {
            throw new Error("Task not found");
        }

        const sessions = this.sessions.findByTask(taskId);

        const groups = new Map<string, FailureGroup>();

        let totalFailedAttempts = 0;
        let skippedFailures = 0;

        for (const session of sessions) {
            const attempts =
                this.attempts.findBySession(session.id);

            for (const attempt of attempts) {
                if (attempt.status !== "failed") {
                    continue;
                }

                totalFailedAttempts++;

                if (!attempt.failureReason?.trim()) {
                    skippedFailures++;
                    continue;
                }

                let signature;

                try {
                    signature = fingerprintFailure(
                        attempt.failureReason
                    );
                } catch (error) {
                    if (
                        error instanceof Error &&
                        error.message ===
                            "Failure message is required"
                    ) {
                        skippedFailures++;
                        continue;
                    }

                    throw error;
                }

                const occurrence: FailureOccurrence = {
                    sessionId: session.id,
                    attemptId: attempt.id,
                    attemptNumber: attempt.attemptNumber,
                    timestamp:
                        attempt.endedAt ?? attempt.startedAt
                };

                const existing = groups.get(
                    signature.fingerprint
                );

                if (existing) {
                    existing.occurrences.push(occurrence);
                } else {
                    groups.set(signature.fingerprint, {
                        fingerprint: signature.fingerprint,
                        fingerprintVersion: signature.version,
                        occurrences: [occurrence]
                    });
                }
            }
        }

        const repeatedFailures: RepeatedFailure[] = [];

        for (const group of groups.values()) {
            if (group.occurrences.length < 2) {
                continue;
            }

            const occurrences = [...group.occurrences]
                .sort((a, b) =>
                    a.timestamp.localeCompare(b.timestamp) ||
                    a.attemptId.localeCompare(b.attemptId)
                );

            const affectedSessions = new Set(
                occurrences.map(item => item.sessionId)
            ).size;

            repeatedFailures.push({
                fingerprint: group.fingerprint,
                fingerprintVersion: group.fingerprintVersion,

                occurrenceCount: occurrences.length,
                affectedSessions,

                firstSeenAt: occurrences[0]!.timestamp,
                lastSeenAt: occurrences.at(-1)!.timestamp,

                occurrences
            });
        }

        repeatedFailures.sort((a, b) =>
            b.occurrenceCount - a.occurrenceCount ||
            b.lastSeenAt.localeCompare(a.lastSeenAt) ||
            a.fingerprint.localeCompare(b.fingerprint)
        );

        return {
            taskId,
            totalFailedAttempts,
            skippedFailures,
            uniqueFailures: groups.size,
            repeatedFailures
        };
    }
}
