
import { randomUUID } from "node:crypto";
import type {
    ValidationResult
} from "../../types/validation.js";

export function createValidation(
    input: Omit<
        ValidationResult,
        "id" | "recordedAt" | "source"
    >
): ValidationResult {
    if (!input.checkpointId.trim()) {
        throw new Error("Checkpoint ID is required");
    }

    if (!Number.isSafeInteger(input.durationMs) ||
        input.durationMs < 0) {
        throw new Error("Invalid validation duration");
    }

    if (!input.summary.trim()) {
        throw new Error("Validation summary is required");
    }

    const passed = input.passedTests;
    const total = input.totalTests;

    if ((passed === null) !== (total === null)) {
        throw new Error("Incomplete test statistics");
    }

    if (passed !== null && total !== null) {
        if (
            input.kind !== "test" ||
            !Number.isSafeInteger(passed) ||
            !Number.isSafeInteger(total) ||
            passed < 0 ||
            total < 0 ||
            passed > total
        ) {
            throw new Error("Invalid test statistics");
        }

        if (
            input.status === "passed" &&
            (passed !== total || total === 0)
        ) {
            throw new Error(
                "Inconsistent successful validation"
            );
        }
    }

    return {
        ...input,
        source: "reported",
        id: randomUUID(),
        recordedAt: new Date().toISOString()
    };
}
