
import { createTask } from "./core/session/task.js";
import { createSession } from "./core/session/session.js";
import { createAttempt } from "./core/session/attempt.js";

import {
    updateTaskStatus,
    updateSessionStatus,
    updateAttemptStatus
} from "./core/state/lifecycle.js";

let task = createTask(
    "Implement dark mode",
    "Add dark mode support",
    process.cwd()
);

task = updateTaskStatus(task, "running");

let session = createSession(task.id, "grok-build");

let attempt = createAttempt(
    session.id,
    1,
    "Implement theme switching"
);

console.log("RECLAIM State Transition Test");

console.log("Initial states:");
console.table({
    task: task.status,
    session: session.status,
    attempt: attempt.status
});

attempt = updateAttemptStatus(
    attempt,
    "failed",
    "TypeScript compilation failed"
);

session = updateSessionStatus(session, "failed");
task = updateTaskStatus(task, "failed");

console.log("Updated states:");
console.table({
    task: task.status,
    session: session.status,
    attempt: attempt.status
});

console.log("Failure reason:", attempt.failureReason);

console.log("Testing invalid transition:");

try {
    updateAttemptStatus(attempt, "running");
    throw new Error("Invalid transition was accepted");
} catch (error) {
    console.log(
        error instanceof Error ? error.message : error
    );
}
