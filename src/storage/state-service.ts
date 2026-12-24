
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

    startRun(
        title: string,
        description: string,
        workspacePath: string,
        agent: string
    ) {
        return withTransaction(this.db, () => {
            const task = updateTaskStatus(
                createTask(title, description, workspacePath),
                "running"
            );

            this.tasks.insert(task);

            const session = createSession(task.id, agent);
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

            const failedAttempt = updateAttemptStatus(
                attempt,
                "failed",
                reason
            );

            const failedSession = updateSessionStatus(
                session,
                "failed"
            );

            const failedTask = updateTaskStatus(
                task,
                "failed"
            );

            this.db.prepare(`
                UPDATE attempts
                SET status = ?, ended_at = ?, failure_reason = ?
                WHERE id = ?
            `).run(
                failedAttempt.status,
                failedAttempt.endedAt ?? null,
                failedAttempt.failureReason ?? null,
                failedAttempt.id
            );

            this.db.prepare(`
                UPDATE sessions
                SET status = ?, ended_at = ?
                WHERE id = ?
            `).run(
                failedSession.status,
                failedSession.endedAt ?? null,
                failedSession.id
            );

            this.db.prepare(`
                UPDATE tasks
                SET status = ?, updated_at = ?
                WHERE id = ?
            `).run(
                failedTask.status,
                failedTask.updatedAt,
                failedTask.id
            );

            this.events.append(
                createEvent(
                    sessionId,
                    attemptId,
                    "attempt.failed",
                    reason,
                    "error"
                )
            );

            this.events.append(
                createEvent(
                    sessionId,
                    null,
                    "session.ended",
                    "Agent session failed",
                    "error"
                )
            );

            return {
                task: failedTask,
                session: failedSession,
                attempt: failedAttempt
            };
        });
    }
}
