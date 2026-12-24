
import { describe, it, expect } from "vitest";

import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";

import { TaskRepository } from "../src/storage/repositories/task-repository.js";
import { SessionRepository } from "../src/storage/repositories/session-repository.js";
import { AttemptRepository } from "../src/storage/repositories/attempt-repository.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";

describe("Persistent State Service", () => {
    it("starts and persists a complete run", () => {
        const db = openDatabase(":memory:");

        try {
            const service = new StateService(db);

            const run = service.startRun(
                "Dark mode",
                "Implement theme switching",
                ".",
                "grok-build"
            );

            expect(run.task.status).toBe("running");
            expect(run.session.status).toBe("active");
            expect(run.attempt.status).toBe("running");

            expect(
                new TaskRepository(db).findById(run.task.id)
            ).toEqual(run.task);

            expect(new EventRepository(db).count()).toBe(2);
        } finally {
            db.close();
        }
    });

    it("persists a complete failed run", () => {
        const db = openDatabase(":memory:");

        try {
            const service = new StateService(db);

            const run = service.startRun(
                "Test", "Test task", ".", "grok-build"
            );

            service.failRun(
                run.session.id,
                run.attempt.id,
                "Compilation failed"
            );

            expect(
                new TaskRepository(db)
                    .findById(run.task.id)?.status
            ).toBe("failed");

            expect(
                new SessionRepository(db)
                    .findById(run.session.id)?.status
            ).toBe("failed");

            expect(
                new AttemptRepository(db)
                    .findById(run.attempt.id)?.failureReason
            ).toBe("Compilation failed");

            expect(
                new EventRepository(db)
                    .getBySession(run.session.id)
                    .map(event => event.type)
            ).toEqual([
                "session.started",
                "attempt.started",
                "attempt.failed",
                "session.ended"
            ]);
        } finally {
            db.close();
        }
    });

    it("rejects repeated terminal transitions", () => {
        const db = openDatabase(":memory:");

        try {
            const service = new StateService(db);

            const run = service.startRun(
                "Test", "Test task", ".", "grok-build"
            );

            service.failRun(
                run.session.id,
                run.attempt.id,
                "First failure"
            );

            expect(() =>
                service.failRun(
                    run.session.id,
                    run.attempt.id,
                    "Second failure"
                )
            ).toThrow("Invalid attempt transition");

            expect(new EventRepository(db).count()).toBe(4);
        } finally {
            db.close();
        }
    });

    it("rolls back all changes when event recording fails", () => {
        const db = openDatabase(":memory:");

        try {
            const service = new StateService(db);

            const run = service.startRun(
                "Test", "Test task", ".", "grok-build"
            );

            db.exec(`
                CREATE TRIGGER simulate_failure
                BEFORE INSERT ON events
                WHEN NEW.type = 'session.ended'
                BEGIN
                    SELECT RAISE(
                        ABORT,
                        'Simulated database failure'
                    );
                END;
            `);

            expect(() =>
                service.failRun(
                    run.session.id,
                    run.attempt.id,
                    "Compilation failed"
                )
            ).toThrow("Simulated database failure");

            expect(
                new TaskRepository(db)
                    .findById(run.task.id)?.status
            ).toBe("running");

            expect(
                new SessionRepository(db)
                    .findById(run.session.id)?.status
            ).toBe("active");

            expect(
                new AttemptRepository(db)
                    .findById(run.attempt.id)?.status
            ).toBe("running");

            expect(new EventRepository(db).count()).toBe(2);
        } finally {
            db.close();
        }
    });
});
