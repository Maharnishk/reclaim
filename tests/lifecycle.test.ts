
import { describe, it, expect } from "vitest";

import { createTask } from "../src/core/session/task.js";
import { createSession } from "../src/core/session/session.js";
import { createAttempt } from "../src/core/session/attempt.js";

import {
    updateTaskStatus,
    updateSessionStatus,
    updateAttemptStatus
} from "../src/core/state/lifecycle.js";

describe("State Transition Engine", () => {
    it("allows valid task transitions", () => {
        const task = createTask("Test", "Test", ".");
        const updated = updateTaskStatus(task, "running");

        expect(updated.status).toBe("running");
        expect(task.status).toBe("pending");
    });

    it("rejects invalid task transitions", () => {
        const task = createTask("Test", "Test", ".");

        expect(() =>
            updateTaskStatus(task, "completed")
        ).toThrow();
    });

    it("records session termination timestamps", () => {
        const session = createSession("t1", "grok-build");
        const updated = updateSessionStatus(session, "completed");

        expect(updated.endedAt).toBeDefined();
        expect(updated.status).toBe("completed");
    });

    it("records attempt failures", () => {
        const attempt = createAttempt("s1", 1, "Test");

        const failed = updateAttemptStatus(
            attempt,
            "failed",
            "Compilation failed"
        );

        expect(failed.status).toBe("failed");
        expect(failed.failureReason).toBe("Compilation failed");
        expect(failed.endedAt).toBeDefined();
    });

    it("requires a failure reason", () => {
        const attempt = createAttempt("s1", 1, "Test");

        expect(() =>
            updateAttemptStatus(attempt, "failed")
        ).toThrow("A failed attempt requires a failure reason");
    });

    it("prevents restarting a terminal attempt", () => {
        const attempt = createAttempt("s1", 1, "Test");

        const failed = updateAttemptStatus(
            attempt,
            "failed",
            "Compilation failed"
        );

        expect(() =>
            updateAttemptStatus(failed, "running")
        ).toThrow("Invalid attempt transition");
    });
});
