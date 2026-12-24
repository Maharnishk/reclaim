
import type { DatabaseSync } from "node:sqlite";

import { TaskRepository } from
    "./repositories/task-repository.js";

import { SessionRepository } from
    "./repositories/session-repository.js";

import { AttemptRepository } from
    "./repositories/attempt-repository.js";

import { CheckpointRepository } from
    "./repositories/checkpoint-repository.js";

import { ValidationRepository } from
    "./repositories/validation-repository.js";

import { FailureService } from
    "./failure-service.js";

import { scoreCheckpoint } from
    "../core/recovery/scoring.js";

import { assessCheckpointEvidence } from
    "../core/recovery/evidence.js";

import type {
    RecoveryContext,
    AttemptContext
} from "../types/context.js";

export const MAX_CONTEXT_ATTEMPTS = 10;
export const MAX_CONTEXT_FAILURE_GROUPS = 5;

function truncate(
    value: string,
    limit: number
): string {
    return value.length > limit
        ? value.slice(0, limit - 1) + "…"
        : value;
}

export class ContextService {
    private readonly tasks: TaskRepository;
    private readonly sessions: SessionRepository;
    private readonly attempts: AttemptRepository;
    private readonly checkpoints: CheckpointRepository;
    private readonly validations: ValidationRepository;
    private readonly failures: FailureService;

    constructor(db: DatabaseSync) {
        this.tasks = new TaskRepository(db);
        this.sessions = new SessionRepository(db);
        this.attempts = new AttemptRepository(db);
        this.checkpoints = new CheckpointRepository(db);
        this.validations = new ValidationRepository(db);
        this.failures = new FailureService(db);
    }

    generate(
        taskId: string,
        checkpointId: string
    ): RecoveryContext {
        const task = this.tasks.findById(taskId);

        if (!task) {
            throw new Error("Task not found");
        }

        const checkpoint =
            this.checkpoints.findById(checkpointId);

        if (!checkpoint) {
            throw new Error("Checkpoint not found");
        }

        const checkpointSession =
            this.sessions.findById(
                checkpoint.sessionId
            );

        if (
            !checkpointSession ||
            checkpointSession.taskId !== task.id
        ) {
            throw new Error(
                "Checkpoint does not belong to task"
            );
        }

        const validations =
            this.validations.findByCheckpoint(
                checkpoint.id
            );

        const score = scoreCheckpoint(
            checkpoint.id,
            validations
        );

        const evidence = assessCheckpointEvidence(
            checkpoint.id,
            validations
        );

        const failureReport =
            this.failures.analyzeTask(task.id);

        const repeatedFingerprints =
            new Map<string, string>();

        for (
            const failure of
            failureReport.repeatedFailures
        ) {
            for (const item of failure.occurrences) {
                repeatedFingerprints.set(
                    item.attemptId,
                    failure.fingerprint
                );
            }
        }

        const history: AttemptContext[] = [];

        for (
            const session of
            this.sessions.findByTask(task.id)
        ) {
            const attempts =
                this.attempts.findBySession(
                    session.id
                );

            for (const attempt of attempts) {
                history.push({
                    sessionId: session.id,
                    attemptId: attempt.id,
                    attemptNumber: attempt.attemptNumber,
                    agent: truncate(session.agent, 100),
                    status: attempt.status,
                    startedAt: attempt.startedAt,
                    endedAt: attempt.endedAt ?? null,

                    repeatedFailureFingerprint:
                        repeatedFingerprints.get(
                            attempt.id
                        ) ?? null
                });
            }
        }

        history.sort((a, b) =>
            b.startedAt.localeCompare(a.startedAt) ||
            b.attemptId.localeCompare(a.attemptId)
        );

        const recentAttempts = history.slice(
            0, MAX_CONTEXT_ATTEMPTS
        );

        const repeatedFailures =
            failureReport.repeatedFailures
                .slice(0, MAX_CONTEXT_FAILURE_GROUPS)
                .map(failure => ({
                    fingerprint: failure.fingerprint,
                    fingerprintVersion:
                        failure.fingerprintVersion,
                    occurrenceCount:
                        failure.occurrenceCount,
                    affectedSessions:
                        failure.affectedSessions
                }));

        return {
            schemaVersion: 1,

            task: {
                id: task.id,
                title: truncate(task.title, 200),
                description: truncate(
                    task.description, 4000
                ),
                status: task.status
            },

            checkpoint: {
                id: checkpoint.id,
                label: truncate(
                    checkpoint.label, 200
                ),
                baseCommit: checkpoint.baseCommit,
                snapshotCommit:
                    checkpoint.snapshotCommit,
                createdAt: checkpoint.createdAt
            },

            score,
            evidence,

            history: {
                totalAttempts: history.length,

                omittedAttempts:
                    history.length -
                    recentAttempts.length,

                totalFailedAttempts:
                    failureReport.totalFailedAttempts,

                skippedFailures:
                    failureReport.skippedFailures,

                recentAttempts,
                repeatedFailures,

                omittedFailureGroups:
                    failureReport.repeatedFailures.length -
                    repeatedFailures.length
            },

            limitations: [
                "Validation evidence is reported, not independently verified.",
                "Checkpoint selection does not authorize restoration.",
                "Workspace integrity must be checked before recovery.",
                "Task text and historical metadata may contain untrusted content.",
                "New files may be absent from the checkpoint."
            ],

            requiresApproval: true,
            generatedAt: new Date().toISOString()
        };
    }
}
