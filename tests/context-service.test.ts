
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import type { DatabaseSync } from "node:sqlite";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

import {
    ContextService,
    MAX_CONTEXT_ATTEMPTS
} from "../src/storage/context-service.js";

import { createCheckpoint } from
    "../src/core/checkpoint/checkpoint.js";

import { createValidation } from
    "../src/core/validation/validation.js";

import { CheckpointRepository } from
    "../src/storage/repositories/checkpoint-repository.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

describe("Recovery Context Engine", () => {
    let db: DatabaseSync;
    let state: StateService;
    let context: ContextService;

    beforeEach(() => {
        db = openDatabase(":memory:");
        state = new StateService(db);
        context = new ContextService(db);
    });

    afterEach(() => {
        db.close();
    });

    function fixture(
        description = "Implement theme switching"
    ) {
        const run = state.startRun(
            "Implement dark mode",
            description,
            ".",
            "grok-build"
        );

        const checkpoint = createCheckpoint({
            sessionId: run.session.id,
            attemptId: run.attempt.id,
            label: "Working implementation",
            baseCommit: "a".repeat(40),
            snapshotCommit: "b".repeat(40)
        });

        new CheckpointRepository(db)
            .insert(checkpoint);

        return { run, checkpoint };
    }

    it("generates structured recovery context", () => {
        const { run, checkpoint } = fixture();

        new ValidationRepository(db).insert(
            createValidation({
                checkpointId: checkpoint.id,
                kind: "test",
                status: "passed",
                passedTests: 10,
                totalTests: 10,
                durationMs: 100,
                summary: "All tests passed"
            })
        );

        state.failRun(
            run.session.id,
            run.attempt.id,
            "Compilation failed"
        );

        const result = context.generate(
            run.task.id,
            checkpoint.id
        );

        expect(result.schemaVersion).toBe(1);
        expect(result.task.id).toBe(run.task.id);
        expect(result.task.status).toBe("failed");

        expect(result.checkpoint.id)
            .toBe(checkpoint.id);

        expect(result.score.totalScore).toBe(50);

        expect(result.history.totalAttempts).toBe(1);
        expect(result.requiresApproval).toBe(true);

        expect(result.evidence.independentlyVerified)
            .toBe(false);
    });

    it("includes repeated failure fingerprints without raw diagnostics", () => {
        const { run, checkpoint } = fixture();

        const privateMessage =
            "Compilation failed: PRIVATE_TEST_VALUE";

        state.failRun(
            run.session.id,
            run.attempt.id,
            privateMessage
        );

        const retry = state.retryRun(
            run.task.id,
            "grok-build"
        );

        state.failRun(
            retry.session.id,
            retry.attempt.id,
            privateMessage
        );

        const result = context.generate(
            run.task.id,
            checkpoint.id
        );

        expect(result.history.totalFailedAttempts)
            .toBe(2);

        expect(result.history.repeatedFailures)
            .toHaveLength(1);

        expect(
            result.history.repeatedFailures[0]
                ?.occurrenceCount
        ).toBe(2);

        expect(
            result.history.recentAttempts.every(
                attempt =>
                    attempt.repeatedFailureFingerprint
                        !== null
            )
        ).toBe(true);

        expect(JSON.stringify(result))
            .not.toContain("PRIVATE_TEST_VALUE");
    });

    it("rejects checkpoints from another task", () => {
        const first = fixture();
        const second = fixture();

        expect(() =>
            context.generate(
                first.run.task.id,
                second.checkpoint.id
            )
        ).toThrow(
            "Checkpoint does not belong to task"
        );
    });

    it("rejects missing checkpoints", () => {
        const { run } = fixture();

        expect(() =>
            context.generate(
                run.task.id,
                "nonexistent-checkpoint"
            )
        ).toThrow("Checkpoint not found");
    });

    it("limits historical attempts and task text", () => {
        const { run, checkpoint } = fixture(
            "x".repeat(5000)
        );

        let current = run;

        for (let i = 0; i < 12; i++) {
            state.failRun(
                current.session.id,
                current.attempt.id,
                "Compilation failed"
            );

            if (i < 11) {
                current = state.retryRun(
                    run.task.id,
                    "grok-build"
                );
            }
        }

        const result = context.generate(
            run.task.id,
            checkpoint.id
        );

        expect(result.history.totalAttempts).toBe(12);

        expect(result.history.recentAttempts)
            .toHaveLength(MAX_CONTEXT_ATTEMPTS);

        expect(result.history.omittedAttempts)
            .toBe(2);

        expect(result.task.description.length)
            .toBe(4000);
    });

    it("handles checkpoints without validation evidence", () => {
        const { run, checkpoint } = fixture();

        const result = context.generate(
            run.task.id,
            checkpoint.id
        );

        expect(result.score.totalScore).toBe(0);
        expect(result.evidence.completenessScore)
            .toBe(0);

        expect(result.requiresApproval).toBe(true);
    });
});
