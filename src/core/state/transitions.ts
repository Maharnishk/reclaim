
import type { TaskStatus } from "../../types/task.js";
import type { SessionStatus } from "../../types/session.js";
import type { AttemptStatus } from "../../types/attempt.js";

export const taskTransitions: Readonly<
    Record<TaskStatus, readonly TaskStatus[]>
> = {
    pending: ["running", "cancelled"],
    running: ["completed", "failed", "interrupted", "cancelled"],
    completed: [],
    failed: ["running"],
    interrupted: ["running", "cancelled"],
    cancelled: []
};

export const sessionTransitions: Readonly<
    Record<SessionStatus, readonly SessionStatus[]>
> = {
    active: ["completed", "failed", "interrupted", "cancelled"],
    completed: [],
    failed: [],
    interrupted: [],
    cancelled: []
};

export const attemptTransitions: Readonly<
    Record<AttemptStatus, readonly AttemptStatus[]>
> = {
    running: ["succeeded", "failed", "interrupted", "cancelled"],
    succeeded: [],
    failed: [],
    interrupted: [],
    cancelled: []
};

export function canTransition<T extends string>(
    transitions: Readonly<Record<T, readonly T[]>>,
    current: T,
    next: T
): boolean {
    return transitions[current].includes(next);
}
