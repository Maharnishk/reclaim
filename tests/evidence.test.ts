
import { describe, it, expect } from "vitest";

import {
    assessValidation,
    assessCheckpointEvidence
} from "../src/core/recovery/evidence.js";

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

describe("Evidence Quality Engine", () => {

    it("recognizes complete test evidence", () => {
        const result = assessValidation(
            "test",
            evidence("test", "passed", 10, 10)
        );

        expect(result.quality)
            .toBe("reported-complete");
    });

    it("identifies incomplete test evidence", () => {
        const result = assessValidation(
            "test",
            evidence("test", "passed")
        );

        expect(result.quality)
            .toBe("reported-incomplete");
    });

    it("detects inconsistent test counts", () => {
        const invalid = {
            ...evidence("test", "passed", 10, 10),
            passedTests: 12
        };

        expect(
            assessValidation("test", invalid).quality
        ).toBe("inconsistent");
    });

    it("distinguishes failed tests from incomplete evidence", () => {
        const result = assessValidation(
            "test",
            evidence("test", "failed", 4, 10)
        );

        expect(result.quality)
            .toBe("reported-complete");

        expect(result.status).toBe("failed");
    });

    it("identifies validation execution errors", () => {
        const result = assessValidation(
            "build",
            evidence("build", "error")
        );

        expect(result.quality)
            .toBe("execution-error");
    });

    it("identifies missing evidence", () => {
        const result = assessValidation("lint");

        expect(result.quality).toBe("missing");
    });

    it("calculates weighted evidence completeness", () => {
        const result = assessCheckpointEvidence(
            "checkpoint-1",
            [
                evidence("test", "passed"),
                evidence("typecheck", "passed")
            ]
        );

        expect(result.completenessScore).toBe(50);

        expect(result.independentlyVerified)
            .toBe(false);
    });

    it("uses the latest evidence for each category", () => {
        const result = assessCheckpointEvidence(
            "checkpoint-1",
            [
                evidence("test", "passed", 10, 10),
                evidence("test", "error")
            ]
        );

        expect(result.completenessScore).toBe(0);
        expect(result.hasExecutionErrors).toBe(true);
    });

    it("flags inconsistent checkpoint evidence", () => {
        const invalid = {
            ...evidence("test", "passed", 10, 10),
            passedTests: 8
        };

        const result = assessCheckpointEvidence(
            "checkpoint-1",
            [invalid]
        );

        expect(result.hasInconsistencies).toBe(true);
        expect(result.completenessScore).toBe(0);
    });

    it("rejects evidence from another checkpoint", () => {
        expect(() =>
            assessCheckpointEvidence(
                "different-checkpoint",
                [evidence("build", "passed")]
            )
        ).toThrow(
            "Evidence belongs to another checkpoint"
        );
    });

});
