
import type {
    ValidationKind,
    ValidationResult
} from "../../types/validation.js";

import type {
    EvidenceAssessment,
    EvidenceQuality,
    CheckpointEvidenceAssessment
} from "../../types/evidence.js";

import { VALIDATION_WEIGHTS } from "./scoring.js";

const KINDS: readonly ValidationKind[] = [
    "test",
    "typecheck",
    "build",
    "lint"
];

const QUALITY_FACTORS: Readonly<
    Record<EvidenceQuality, number>
> = Object.freeze({
    "reported-complete": 1,
    "reported-incomplete": 0.5,
    "inconsistent": 0,
    "execution-error": 0,
    "missing": 0
});

export function assessValidation(
    kind: ValidationKind,
    result?: ValidationResult
): EvidenceAssessment {
    if (!result) {
        return {
            kind,
            quality: "missing",
            status: "missing",
            reason: "No validation evidence recorded"
        };
    }

    const assessment = (
        quality: EvidenceQuality,
        reason: string
    ): EvidenceAssessment => ({
        kind,
        quality,
        status: result.status,
        reason
    });

    if (result.kind !== kind) {
        return assessment(
            "inconsistent",
            "Validation category mismatch"
        );
    }

    if (
        !Number.isSafeInteger(result.durationMs) ||
        result.durationMs < 0
    ) {
        return assessment(
            "inconsistent",
            "Invalid validation duration"
        );
    }

    const passed = result.passedTests;
    const total = result.totalTests;

    if ((passed === null) !== (total === null)) {
        return assessment(
            "inconsistent",
            "Incomplete test count pair"
        );
    }

    if (passed !== null && total !== null) {
        if (
            kind !== "test" ||
            !Number.isSafeInteger(passed) ||
            !Number.isSafeInteger(total) ||
            passed < 0 ||
            total < passed
        ) {
            return assessment(
                "inconsistent",
                "Invalid test statistics"
            );
        }

        if (
            result.status === "passed" &&
            (passed !== total || total === 0)
        ) {
            return assessment(
                "inconsistent",
                "Successful result contradicts test counts"
            );
        }
    }

    if (result.status === "error") {
        return assessment(
            "execution-error",
            "Validation execution was unsuccessful"
        );
    }

    if (!result.summary.trim()) {
        return assessment(
            "reported-incomplete",
            "Missing validation summary"
        );
    }

    if (kind === "test") {
        if (
            passed === null ||
            total === null ||
            total === 0
        ) {
            return assessment(
                "reported-incomplete",
                "No usable test counts available"
            );
        }

        if (
            result.status === "failed" &&
            passed === total
        ) {
            return assessment(
                "reported-incomplete",
                "Reported failure is not explained by test counts"
            );
        }
    }

    return assessment(
        "reported-complete",
        "Expected validation information is present"
    );
}

export function assessCheckpointEvidence(
    checkpointId: string,
    evidence: readonly ValidationResult[]
): CheckpointEvidenceAssessment {
    const latest = new Map<
        ValidationKind,
        ValidationResult
    >();

    // Evidence is supplied in repository order:
    // oldest to newest.
    for (const result of evidence) {
        if (result.checkpointId !== checkpointId) {
            throw new Error(
                "Evidence belongs to another checkpoint"
            );
        }

        latest.set(result.kind, result);
    }

    const assessments = KINDS.map(
        kind => assessValidation(
            kind, latest.get(kind)
        )
    );

    const completenessScore = assessments.reduce(
        (sum, item) =>
            sum +
            VALIDATION_WEIGHTS[item.kind] *
            QUALITY_FACTORS[item.quality],
        0
    );

    return {
        checkpointId,
        completenessScore,

        hasInconsistencies: assessments.some(
            item => item.quality === "inconsistent"
        ),

        hasExecutionErrors: assessments.some(
            item => item.quality === "execution-error"
        ),

        independentlyVerified: false,

        assessments
    };
}
