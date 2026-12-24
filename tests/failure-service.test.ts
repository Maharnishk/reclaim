
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from "vitest";

import type { DatabaseSync } from "node:sqlite";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

import { FailureService } from
    "../src/storage/failure-service.js";

describe("Repeated Failure Detection", () => {
    let db: DatabaseSync;
    let state: StateService;
    let failures: FailureService;

    beforeEach(() => {
        db = openDatabase(":memory:");
        state = new StateService(db);
        failures = new FailureService(db);
    });

    afterEach(() => {
        db.close();
    });

    function createFailedTask(reasons: string[]) {
        let run = state.startRun(
            "Test task",
            "Implement feature",
            ".",
            "grok-build"
        );

        const taskId = run.task.id;

        for (const [index, reason] of reasons.entries()) {
            if (index > 0) {
                run = state.retryRun(
                    taskId, "grok-build"
                );
            }

            state.failRun(
                run.session.id,
                run.attempt.id,
                reason
            );
        }

        return taskId;
    }

    it("detects repeated failures across sessions", () => {
        const taskId = createFailedTask([
            "Compilation failed",
            "Compilation failed",
            "Compilation failed"
        ]);

        const report = failures.analyzeTask(taskId);

        expect(report.totalFailedAttempts).toBe(3);
        expect(report.uniqueFailures).toBe(1);
        expect(report.repeatedFailures).toHaveLength(1);

        expect(report.repeatedFailures[0])
            .toMatchObject({
                occurrenceCount: 3,
                affectedSessions: 3
            });
    });

    it("groups normalized TypeScript diagnostics", () => {
        const taskId = createFailedTask([
            "src/index.ts(10,5): error TS2322: Type mismatch",
            "src/index.ts(30,8): error TS2322: Type mismatch"
        ]);

        const report = failures.analyzeTask(taskId);

        expect(report.uniqueFailures).toBe(1);

        expect(
            report.repeatedFailures[0]?.occurrenceCount
        ).toBe(2);
    });

    it("distinguishes and ranks different failure groups", () => {
        const taskId = createFailedTask([
            "Compilation failed",
            "Build failed",
            "Compilation failed",
            "Build failed",
            "Compilation failed",
            "Lint failed"
        ]);

        const report = failures.analyzeTask(taskId);

        expect(report.uniqueFailures).toBe(3);
        expect(report.repeatedFailures).toHaveLength(2);

        expect(
            report.repeatedFailures.map(
                failure => failure.occurrenceCount
            )
        ).toEqual([3, 2]);
    });

    it("isolates failures belonging to different tasks", () => {
        const first = createFailedTask([
            "Compilation failed",
            "Compilation failed"
        ]);

        const second = createFailedTask([
            "Compilation failed"
        ]);

        const firstReport =
            failures.analyzeTask(first);

        const secondReport =
            failures.analyzeTask(second);

        expect(firstReport.totalFailedAttempts).toBe(2);
        expect(secondReport.totalFailedAttempts).toBe(1);

        expect(firstReport.repeatedFailures)
            .toHaveLength(1);

        expect(secondReport.repeatedFailures)
            .toHaveLength(0);
    });

    it("returns no repeated failures for a single failure", () => {
        const taskId = createFailedTask([
            "Compilation failed"
        ]);

        const report = failures.analyzeTask(taskId);

        expect(report.totalFailedAttempts).toBe(1);
        expect(report.uniqueFailures).toBe(1);
        expect(report.repeatedFailures).toEqual([]);
    });

    it("returns an empty report for a successful task", () => {
        const run = state.startRun(
            "Test", "Test task", ".", "grok-build"
        );

        state.completeRun(
            run.session.id,
            run.attempt.id
        );

        const report = failures.analyzeTask(run.task.id);

        expect(report.totalFailedAttempts).toBe(0);
        expect(report.uniqueFailures).toBe(0);
        expect(report.repeatedFailures).toEqual([]);
    });

    it("skips failures without usable diagnostic content", () => {
        const taskId = createFailedTask([
            "\u001b[31m\u001b[0m",
            "Compilation failed"
        ]);

        const report = failures.analyzeTask(taskId);

        expect(report.totalFailedAttempts).toBe(2);
        expect(report.skippedFailures).toBe(1);
        expect(report.uniqueFailures).toBe(1);
        expect(report.repeatedFailures).toEqual([]);
    });

    it("rejects nonexistent tasks", () => {
        expect(() =>
            failures.analyzeTask("nonexistent-task")
        ).toThrow("Task not found");
    });
});
