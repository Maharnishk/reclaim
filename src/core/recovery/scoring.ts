
import type {
    ValidationKind,
    ValidationResult
} from "../../types/validation.js";

import type {
    CheckpointScore,
    ScoreComponent
} from "../../types/scoring.js";

export const VALIDATION_WEIGHTS: Readonly<
    Record<ValidationKind, number>
> = Object.freeze({
    test: 50,
    typecheck: 25,
    build: 15,
    lint: 10
});

const VALIDATION_KINDS: readonly ValidationKind[] = [
    "test",
    "typecheck",
    "build",
    "lint"
];

function scoreValidation(
    kind: ValidationKind,
    result?: ValidationResult
): ScoreComponent {
    const weight = VALIDATION_WEIGHTS[kind];

    if (!result) {
        return {
            kind,
            weight,
            points: 0,
            status: "missing",
            reason: "No validation evidence available"
        };
    }

    let points = 0;
    let reason = "";

    if (result.status === "error") {
        reason = "Validation could not execute";

    } else if (kind === "test") {
        const passed = result.passedTests;
        const total = result.totalTests;

        const validCounts =
            passed !== null &&
            total !== null &&
            Number.isSafeInteger(passed) &&
            Number.isSafeInteger(total) &&
            total > 0 &&
            passed >= 0 &&
            passed <= total;

        if (
            validCounts &&
            passed !== null &&
            total !== null
        ) {
            if (
                result.status === "passed" &&
                passed === total
            ) {
                points = weight;
                reason = "All reported tests passed";

            } else if (result.status === "failed") {
                points = weight * 0.5 * (passed / total);
                reason = `${passed}/${total} tests passed; partial credit`;

            } else {
                reason = "Inconsistent test evidence";
            }

        } else if (
            result.status === "passed" &&
            passed === null &&
            total === null
        ) {
            points = weight * 0.5;
            reason = "Reported success without test counts";

        } else {
            reason = "Insufficient valid test statistics";
        }

    } else if (result.status === "passed") {
        points = weight;
        reason = "Validation reported passing";

    } else {
        reason = "Validation reported failing";
    }

    return {
        kind,
        weight,
        points,
        status: result.status,
        reason
    };
}

export function scoreCheckpoint(
    checkpointId: string,
    evidence: readonly ValidationResult[]
): CheckpointScore {
    const latest = new Map<
        ValidationKind,
        ValidationResult
    >();

    // Evidence must be supplied in repository order:
    // oldest to newest.
    for (const result of evidence) {
        if (result.checkpointId !== checkpointId) {
            throw new Error(
                "Validation belongs to another checkpoint"
            );
        }

        latest.set(result.kind, result);
    }

    const components = VALIDATION_KINDS.map(
        kind => scoreValidation(kind, latest.get(kind))
    );

    const totalScore = components.reduce(
        (sum, component) => sum + component.points,
        0
    );

    const evidenceCoverage = components.reduce(
        (sum, component) =>
            sum + (
                component.status !== "missing"
                    ? component.weight
                    : 0
            ),
        0
    );

    return {
        checkpointId,
        totalScore: Math.round(totalScore * 100) / 100,
        evidenceCoverage,
        components,
        source: "reported"
    };
}
