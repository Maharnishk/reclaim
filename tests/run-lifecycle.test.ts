
import { describe, it, expect } from "vitest";

import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { SessionRepository } from "../src/storage/repositories/session-repository.js";
import { AttemptRepository } from "../src/storage/repositories/attempt-repository.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";

describe("Run Lifecycle", () => {
    it.each([
        ["completeRun", "completed", "succeeded"],
        ["interruptRun", "interrupted", "interrupted"],
        ["cancelRun", "cancelled", "cancelled"]
    ] as const)(
        "%s updates all related states",
        (method, status, attemptStatus) => {
            const db = openDatabase(":memory:");

            try {
                const service = new StateService(db);

                const run = service.startRun(
                    "Test", "Test task", ".", "grok-build"
                );

                const result = service[method](
                    run.session.id,
                    run.attempt.id
                );

                expect(result.task.status).toBe(status);
                expect(result.session.status).toBe(status);
                expect(result.attempt.status).toBe(attemptStatus);

                expect(
                    new AttemptRepository(db)
                        .findById(run.attempt.id)?.status
                ).toBe(attemptStatus);

                expect(
                    new EventRepository(db)
                        .getByAttempt(run.attempt.id)
                        .map(event => event.type)
                ).toEqual([
                    "attempt.started",
                    `attempt.${attemptStatus}`
                ]);
            } finally {
                db.close();
            }
        }
    );

    it.each(["failed", "interrupted"] as const)(
        "retries a %s task without destroying history",
        status => {
            const db = openDatabase(":memory:");

            try {
                const service = new StateService(db);

                const first = service.startRun(
                    "Test", "Test task", ".", "grok-build"
                );

                if (status === "failed") {
                    service.failRun(
                        first.session.id,
                        first.attempt.id,
                        "Compilation failed"
                    );
                } else {
                    service.interruptRun(
                        first.session.id,
                        first.attempt.id
                    );
                }

                const retry = service.retryRun(
                    first.task.id,
                    "grok-build"
                );

                expect(retry.task.id).toBe(first.task.id);
                expect(retry.task.status).toBe("running");
                expect(retry.session.id).not.toBe(first.session.id);
                expect(retry.attempt.id).not.toBe(first.attempt.id);

                expect(
                    new SessionRepository(db)
                        .findByTask(first.task.id)
                ).toHaveLength(2);

                expect(
                    new AttemptRepository(db)
                        .findById(first.attempt.id)?.status
                ).toBe(status);
            } finally {
                db.close();
            }
        }
    );

    it("rejects retrying a completed task", () => {
        const db = openDatabase(":memory:");

        try {
            const service = new StateService(db);

            const run = service.startRun(
                "Test", "Test task", ".", "grok-build"
            );

            service.completeRun(
                run.session.id,
                run.attempt.id
            );

            expect(() =>
                service.retryRun(run.task.id, "grok-build")
            ).toThrow("Task is not eligible for retry");
        } finally {
            db.close();
        }
    });
});
