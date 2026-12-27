import type { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";

import { withWorkspaceLock } from "../core/security/workspace-lock.js";
import { createSnapshot, createChangedSnapshot, type SnapshotOptions } from "../core/checkpoint/snapshot.js";
import type { Checkpoint } from "../types/checkpoint.js";
import { createCheckpoint } from "../core/checkpoint/checkpoint.js";
import { createEvent } from "../core/event/event.js";

import { TaskRepository } from "./repositories/task-repository.js";
import { SessionRepository } from "./repositories/session-repository.js";
import { AttemptRepository } from "./repositories/attempt-repository.js";
import { EventRepository } from "./repositories/event-repository.js";
import { CheckpointRepository } from "./repositories/checkpoint-repository.js";

import { withTransaction } from "./transaction.js";

export class CheckpointService {
    private readonly tasks: TaskRepository;
    private readonly sessions: SessionRepository;
    private readonly attempts: AttemptRepository;
    private readonly events: EventRepository;
    private readonly checkpoints: CheckpointRepository;

    constructor(private readonly db: DatabaseSync) {
        this.tasks = new TaskRepository(db);
        this.sessions = new SessionRepository(db);
        this.attempts = new AttemptRepository(db);
        this.events = new EventRepository(db);
        this.checkpoints = new CheckpointRepository(db);
    }

    private getActiveRun(
        sessionId: string,
        attemptId: string
    ) {
        const session = this.sessions.findById(sessionId);
        const attempt = this.attempts.findById(attemptId);

        if (!session || !attempt) {
            throw new Error("Session or attempt not found");
        }

        if (attempt.sessionId !== session.id) {
            throw new Error(
                "Attempt does not belong to session"
            );
        }

        const task = this.tasks.findById(session.taskId);

        if (!task) {
            throw new Error("Task not found");
        }

        if (
            task.status !== "running" ||
            session.status !== "active" ||
            attempt.status !== "running"
        ) {
            throw new Error(
                "Checkpoint requires an active execution"
            );
        }

        return { task, session, attempt };
    }

    capture(
        sessionId: string,
        attemptId: string,
        label: string,
        options: SnapshotOptions = {}
    ): Checkpoint {
        const checkpoint = this.captureInternal(sessionId, attemptId, label, options);
        if (!checkpoint) throw new Error("Unexpected skipped manual checkpoint");
        return checkpoint;
    }

    captureIfChanged(
        sessionId: string,
        attemptId: string,
        label: string,
        options: SnapshotOptions,
        comparisonCommit: string,
        expectedBaseCommit: string
    ): Checkpoint | null {
        return this.captureInternal(sessionId, attemptId, label, options, { comparisonCommit, expectedBaseCommit });
    }

    private captureInternal(
        sessionId: string,
        attemptId: string,
        label: string,
        options: SnapshotOptions,
        comparison?: { comparisonCommit: string; expectedBaseCommit: string }
    ): Checkpoint | null {
        if (!label.trim()) {
            throw new Error("Checkpoint label is required");
        }

        const { task } = this.getActiveRun(
            sessionId, attemptId
        );

        if (!isAbsolute(task.workspacePath)) {
            throw new Error(
                "Checkpoint requires an absolute workspace path"
            );
        }

        return withWorkspaceLock(task.workspacePath, () => {
            const lockedRun = this.getActiveRun(sessionId, attemptId);
            if (lockedRun.task.workspacePath !== task.workspacePath) {
                throw new Error("Workspace changed before capture");
            }

            if (comparison) {
                const latest = this.checkpoints.findBySession(sessionId).at(-1);
                const expected = latest?.snapshotCommit ?? comparison.expectedBaseCommit;
                if (expected !== comparison.comparisonCommit ||
                    (latest && latest.baseCommit !== comparison.expectedBaseCommit)) {
                    throw new Error("Latest checkpoint changed before automatic capture");
                }
            }

            const snapshot = comparison
                ? createChangedSnapshot(task.workspacePath, options, comparison.comparisonCommit, comparison.expectedBaseCommit)
                : createSnapshot(task.workspacePath, options);
            if (!snapshot) return null;

            try {
                return withTransaction(this.db, () => {
                    const current = this.getActiveRun(
                        sessionId, attemptId
                    );

                    if (
                        current.task.workspacePath !==
                        task.workspacePath
                    ) {
                        throw new Error(
                            "Workspace changed during capture"
                        );
                    }

                    const checkpoint = createCheckpoint({
                        sessionId,
                        attemptId,
                        label: label.trim(),
                        baseCommit: snapshot.baseCommit,
                        snapshotCommit: snapshot.snapshotCommit
                    }, snapshot.id);

                    this.checkpoints.insert(checkpoint);

                    this.events.append(
                        createEvent(
                            sessionId,
                            attemptId,
                            "checkpoint.created",
                            "Workspace checkpoint captured",
                            "info",
                            {
                                checkpointId: checkpoint.id,
                                snapshotCommit: checkpoint.snapshotCommit,
                                ref: snapshot.ref,
                                includedNewFiles: snapshot.includedNewFiles,
                                captureManifest: { ...snapshot.manifest, origin: comparison ? "automatic" : "manual" }
                            }
                        )
                    );

                    return checkpoint;
                });
            } catch (error) {
                throw new Error(
                    `Checkpoint persistence failed. Snapshot retained at ${snapshot.ref}`,
                    { cause: error }
                );
            }
        });
    }
}
