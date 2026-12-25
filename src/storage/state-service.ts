
import type { DatabaseSync } from "node:sqlite";

import { createTask } from "../core/session/task.js";
import { createSession } from "../core/session/session.js";
import { createAttempt } from "../core/session/attempt.js";
import { createEvent } from "../core/event/event.js";

import {
    updateTaskStatus,
    updateSessionStatus,
    updateAttemptStatus
} from "../core/state/lifecycle.js";

import { TaskRepository } from "./repositories/task-repository.js";
import { SessionRepository } from "./repositories/session-repository.js";
import { AttemptRepository } from "./repositories/attempt-repository.js";
import { EventRepository } from "./repositories/event-repository.js";
import { withTransaction } from "./transaction.js";

export class StateService {
    private readonly db: DatabaseSync;
    private readonly tasks: TaskRepository;
    private readonly sessions: SessionRepository;
    private readonly attempts: AttemptRepository;
    private readonly events: EventRepository;

    constructor(db: DatabaseSync) {
        this.db = db;
        this.tasks = new TaskRepository(db);
        this.sessions = new SessionRepository(db);
        this.attempts = new AttemptRepository(db);
        this.events = new EventRepository(db);
    }


    retryRun(taskId: string, agent: string) {
        return withTransaction(this.db, () => {
            const task = this.tasks.findById(taskId);

            if (!task) {
                throw new Error("Task not found");
            }

            if (
                task.status !== "failed" &&
                task.status !== "interrupted"
            ) {
                throw new Error("Task is not eligible for retry");
            }

            const previousSessions =
                this.sessions.findByTask(task.id);

            const hasActiveExecution = previousSessions.some(
                session =>
                    session.status === "active" ||
                    this.attempts
                        .findBySession(session.id)
                        .some(a => a.status === "running")
            );

            if (hasActiveExecution) {
                throw new Error("Task already has an active execution");
            }

            const updatedTask = updateTaskStatus(
                task, "running"
            );

            this.db.prepare(`
                UPDATE tasks
                SET status = ?, updated_at = ?
                WHERE id = ?
            `).run(
                updatedTask.status,
                updatedTask.updatedAt,
                updatedTask.id
            );

            const session = createSession(task.id, agent);
            this.sessions.insert(session);

            const attempt = createAttempt(
                session.id,
                1,
                task.description
            );

            this.attempts.insert(attempt);

            this.events.append(
                createEvent(
                    session.id,
                    null,
                    "session.started",
                    "Recovery session started"
                )
            );

            this.events.append(
                createEvent(
                    session.id,
                    attempt.id,
                    "attempt.started",
                    "New recovery attempt started"
                )
            );

            return {
                task: updatedTask,
                session,
                attempt
            };
        });
    }

  startRun(
    title: string,
    description: string,
    workspacePath: string,
    agent: string,
    externalSessionId?: string
) {
        return withTransaction(this.db, () => {
            const task = updateTaskStatus(
                createTask(title, description, workspacePath),
                "running"
            );

            this.tasks.insert(task);

            const session = {
            ...createSession(task.id, agent),
            ...(externalSessionId !== undefined
                ? { externalSessionId }
                    : {})
                };
            this.sessions.insert(session);

            const attempt = createAttempt(
                session.id,
                1,
                description
            );

            this.attempts.insert(attempt);

            this.events.append(
                createEvent(
                    session.id,
                    null,
                    "session.started",
                    "Agent session started"
                )
            );

            this.events.append(
                createEvent(
                    session.id,
                    attempt.id,
                    "attempt.started",
                    "Agent attempt started"
                )
            );

            return { task, session, attempt };
        });
    }

   
    failRun(
        sessionId: string,
        attemptId: string,
        reason: string
    ) {
        return this.finishRun(
            sessionId, attemptId, "failed", reason
        );
    }

    completeRun(
        sessionId: string,
        attemptId: string
    ) {
        return this.finishRun(
            sessionId, attemptId,
            "succeeded", "Task completed"
        );
    }

    interruptRun(
        sessionId: string,
        attemptId: string,
        reason: string = "Execution interrupted",
        automaticCheckpointFailed = false
    ) {
        return this.finishRun(
            sessionId, attemptId, "interrupted", reason,
            automaticCheckpointFailed
        );
    }

    cancelRun(
        sessionId: string,
        attemptId: string,
        reason: string = "Cancelled by developer"
    ) {
        return this.finishRun(
            sessionId, attemptId, "cancelled", reason
        );
    }

    private finishRun(
        sessionId: string,
        attemptId: string,
        outcome: "succeeded" | "failed" |
                 "interrupted" | "cancelled",
        reason: string,
        automaticCheckpointFailed = false
    ) {
        return withTransaction(this.db, () => {
            const session = this.sessions.findById(sessionId);
            const attempt = this.attempts.findById(attemptId);

            if (!session || !attempt) {
                throw new Error("Session or attempt not found");
            }

            if (attempt.sessionId !== session.id) {
                throw new Error("Attempt does not belong to session");
            }

            const task = this.tasks.findById(session.taskId);

            if (!task) {
                throw new Error("Task not found");
            }

            const otherActiveSession = this.sessions
                .findByTask(task.id)
                .some(s =>
                    s.id !== session.id &&
                    s.status === "active"
                );

            const otherRunningAttempt = this.attempts
                .findBySession(session.id)
                .some(a =>
                    a.id !== attempt.id &&
                    a.status === "running"
                );

            if (otherActiveSession || otherRunningAttempt) {
                throw new Error("Other active execution exists");
            }

            const terminalStatus =
                outcome === "succeeded"
                    ? "completed"
                    : outcome;

            const updatedAttempt = updateAttemptStatus(
                attempt, outcome, reason
            );

            const updatedSession = updateSessionStatus(
                session, terminalStatus
            );

            const updatedTask = updateTaskStatus(
                task, terminalStatus
            );

            this.db.prepare(`
                UPDATE attempts
                SET status = ?, ended_at = ?, failure_reason = ?
                WHERE id = ?
            `).run(
                updatedAttempt.status,
                updatedAttempt.endedAt ?? null,
                updatedAttempt.failureReason ?? null,
                updatedAttempt.id
            );

            this.db.prepare(`
                UPDATE sessions
                SET status = ?, ended_at = ?
                WHERE id = ?
            `).run(
                updatedSession.status,
                updatedSession.endedAt ?? null,
                updatedSession.id
            );

            this.db.prepare(`
                UPDATE tasks
                SET status = ?, updated_at = ?
                WHERE id = ?
            `).run(
                updatedTask.status,
                updatedTask.updatedAt,
                updatedTask.id
            );

            // Persist the warning atomically with the termination state.
            // Do not include raw Git errors, paths or hook payloads.
            if (automaticCheckpointFailed) {
                this.events.append(createEvent(
                    sessionId,
                    attemptId,
                    "checkpoint.failed",
                    "Automatic session-end checkpoint could not be confirmed; inspect recovery state",
                    "warning",
                    { trigger: "session-end", requiresReview: true }
                ));
            }

            const severity =
                outcome === "failed" ? "error" :
                outcome === "succeeded" ? "info" :
                "warning";

            this.events.append(
                createEvent(
                    sessionId,
                    attemptId,
                    `attempt.${outcome}` as const,
                    reason,
                    severity
                )
            );

            this.events.append(
                createEvent(
                    sessionId,
                    null,
                    "session.ended",
                    `Agent session ${terminalStatus}`,
                    severity
                )
            );

            return {
                task: updatedTask,
                session: updatedSession,
                attempt: updatedAttempt
            };
        });
    }
}