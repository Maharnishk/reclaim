
import { describe, it, expect } from "vitest";

import { createValidation } from
    "../src/core/validation/validation.js";

import { createCheckpoint } from
    "../src/core/checkpoint/checkpoint.js";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

import { CheckpointRepository } from
    "../src/storage/repositories/checkpoint-repository.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

const input = {
    checkpointId: "checkpoint-1",
    kind: "test" as const,
    status: "passed" as const,
    passedTests: 10,
    totalTests: 10,
    durationMs: 250,
    summary: "All tests passed"
};

function fixture() {
    const db = openDatabase(":memory:");

    const state = new StateService(db);

    const run = state.startRun(
        "Test task", "Test", ".", "grok-build"
    );

    const checkpoint = createCheckpoint({
        sessionId: run.session.id,
        attemptId: run.attempt.id,
        label: "Test checkpoint",
        baseCommit: "a".repeat(40),
        snapshotCommit: "b".repeat(40)
    });

    new CheckpointRepository(db).insert(checkpoint);

    return { db, checkpoint };
}

describe("Validation Evidence Engine", () => {
    it("creates valid validation evidence", () => {
        const result = createValidation(input);

        expect(result.id).toBeDefined();
        expect(result.status).toBe("passed");
        expect(result.source).toBe("reported");
        expect(result.passedTests).toBe(10);
    });

    it("rejects invalid test statistics", () => {
        expect(() => createValidation({
            ...input,
            passedTests: 12
        })).toThrow("Invalid test statistics");
    });

    it("rejects inconsistent successful results", () => {
        expect(() => createValidation({
            ...input,
            passedTests: 8
        })).toThrow("Inconsistent successful validation");
    });

    it("stores and retrieves validation evidence", () => {
        const { db, checkpoint } = fixture();

        try {
            const repository =
                new ValidationRepository(db);

            const result = createValidation({
                ...input,
                checkpointId: checkpoint.id
            });

            repository.insert(result);

            expect(
                repository.findByCheckpoint(checkpoint.id)
            ).toEqual([result]);
        } finally {
            db.close();
        }
    });

    it("preserves multiple validation results", () => {
        const { db, checkpoint } = fixture();

        try {
            const repository =
                new ValidationRepository(db);

            repository.insert(createValidation({
                ...input,
                checkpointId: checkpoint.id,
                status: "failed",
                passedTests: 8,
                summary: "Two tests failed"
            }));

            repository.insert(createValidation({
                ...input,
                checkpointId: checkpoint.id
            }));

            const results =
                repository.findByCheckpoint(checkpoint.id);

            expect(results).toHaveLength(2);

            expect(results.map(r => r.status))
                .toEqual(["failed", "passed"]);
        } finally {
            db.close();
        }
    });

    it("rejects evidence for missing checkpoints", () => {
        const db = openDatabase(":memory:");

        try {
            const repository =
                new ValidationRepository(db);

            expect(() =>
                repository.insert(createValidation(input))
            ).toThrow(/FOREIGN KEY/i);
        } finally {
            db.close();
        }
    });
});
