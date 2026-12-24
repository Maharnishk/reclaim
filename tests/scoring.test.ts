
import { describe, it, expect } from "vitest";

import { scoreCheckpoint } from
    "../src/core/recovery/scoring.js";

import { createValidation } from
    "../src/core/validation/validation.js";

import type {
    ValidationKind,
    ValidationStatus
} from "../src/types/validation.js";

function evidence(
    kind: ValidationKind,
    status: ValidationStatus,
    passedTests: number | null = null,
    totalTests: number | null = null
) {
    return createValidation({
        checkpointId: "checkpoint-1",
        kind,
        status,
        passedTests,
        totalTests,
        durationMs: 100,
        summary: `${kind}: ${status}`
    });
}

describe("Checkpoint Scoring Engine", () => {

    it("awards full points for complete passing evidence", () => {
        const result = scoreCheckpoint("checkpoint-1", [
            evidence("test", "passed", 10, 10),
            evidence("typecheck", "passed"),
            evidence("build", "passed"),
            evidence("lint", "passed")
        ]);

        expect(result.totalScore).toBe(100);
        expect(result.evidenceCoverage).toBe(100);
        expect(result.source).toBe("reported");
    });

    it("returns zero for missing evidence", () => {
        const result = scoreCheckpoint(
            "checkpoint-1", []
        );

        expect(result.totalScore).toBe(0);
        expect(result.evidenceCoverage).toBe(0);

        expect(
            result.components.every(
                c => c.status === "missing"
            )
        ).toBe(true);
    });

    it("awards limited credit for partially passing tests", () => {
        const result = scoreCheckpoint("checkpoint-1", [
            evidence("test", "failed", 8, 10)
        ]);

        expect(result.totalScore).toBe(20);
        expect(result.evidenceCoverage).toBe(50);
    });

    it("does not award points for execution errors", () => {
        const result = scoreCheckpoint("checkpoint-1", [
            evidence("test", "error"),
            evidence("build", "error")
        ]);

        expect(result.totalScore).toBe(0);
        expect(result.evidenceCoverage).toBe(65);
    });

    it("uses the latest result for each validation kind", () => {
        const result = scoreCheckpoint("checkpoint-1", [
            evidence("test", "passed", 10, 10),
            evidence("test", "failed", 4, 10)
        ]);

        expect(result.totalScore).toBe(10);
        expect(result.evidenceCoverage).toBe(50);
    });

    it("limits credit for success without test counts", () => {
        const result = scoreCheckpoint("checkpoint-1", [
            evidence("test", "passed")
        ]);

        expect(result.totalScore).toBe(25);
    });

    it("rejects evidence belonging to another checkpoint", () => {
        const result = {
            ...evidence("build", "passed"),
            checkpointId: "different-checkpoint"
        };

        expect(() =>
            scoreCheckpoint("checkpoint-1", [result])
        ).toThrow(
            "Validation belongs to another checkpoint"
        );
    });

    it("provides an explainable score breakdown", () => {
        const result = scoreCheckpoint("checkpoint-1", [
            evidence("test", "passed", 10, 10),
            evidence("typecheck", "failed")
        ]);

        expect(result.totalScore).toBe(50);
        expect(result.components).toHaveLength(4);

        expect(
            result.components.find(c => c.kind === "test")
        ).toMatchObject({
            weight: 50,
            points: 50,
            status: "passed"
        });
    });

});
