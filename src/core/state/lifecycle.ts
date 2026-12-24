
import type { Task, TaskStatus } from "../../types/task.js";
import type { Session, SessionStatus } from "../../types/session.js";
import type { Attempt, AttemptStatus } from "../../types/attempt.js";

import {
    taskTransitions,
    sessionTransitions,
    attemptTransitions,
    canTransition
} from "./transitions.js";

export function updateTaskStatus(
    task: Task,
    next: TaskStatus
): Task {
    if (!canTransition(taskTransitions, task.status, next)) {
        throw new Error(
            `Invalid task transition: ${task.status} -> ${next}`
        );
    }

    return {
        ...task,
        status: next,
        updatedAt: new Date().toISOString()
    };
}

export function updateSessionStatus(
    session: Session,
    next: SessionStatus
): Session {
    if (!canTransition(sessionTransitions, session.status, next)) {
        throw new Error(
            `Invalid session transition: ${session.status} -> ${next}`
        );
    }

    return {
        ...session,
        status: next,
        endedAt: new Date().toISOString()
    };
}

export function updateAttemptStatus(
    attempt: Attempt,
    next: AttemptStatus,
    failureReason?: string
): Attempt {
    if (!canTransition(attemptTransitions, attempt.status, next)) {
        throw new Error(
            `Invalid attempt transition: ${attempt.status} -> ${next}`
        );
    }

    if (next === "failed" && !failureReason?.trim()) {
        throw new Error("A failed attempt requires a failure reason");
    }

    return {
        ...attempt,
        status: next,
        endedAt: new Date().toISOString(),
        ...(next === "failed" && failureReason !== undefined
            ? { failureReason }
            : {})
    };
}
