
export interface CheckpointPolicyInput {
    enabled: boolean;
    active: boolean;
    hasChanges: boolean;
    hasStagedChanges: boolean;
    lastCheckpointAt: string | null;
    nowMs: number;
    minimumIntervalMs: number;
}

export type CheckpointDecision =
    | "capture"
    | "disabled"
    | "inactive-session"
    | "staged-changes"
    | "no-changes"
    | "rate-limited";

export function evaluateCheckpointPolicy(
    input: CheckpointPolicyInput
): CheckpointDecision {

    if (
        !Number.isSafeInteger(input.minimumIntervalMs) ||
        input.minimumIntervalMs < 0 ||
        !Number.isFinite(input.nowMs)
    ) {
        throw new Error("Invalid checkpoint policy configuration");
    }

    if (!input.enabled) {
        return "disabled";
    }

    if (!input.active) {
        return "inactive-session";
    }

    if (input.hasStagedChanges) {
        return "staged-changes";
    }

    if (!input.hasChanges) {
        return "no-changes";
    }

    if (input.lastCheckpointAt !== null) {
        const previous = Date.parse(
            input.lastCheckpointAt
        );

        if (!Number.isFinite(previous)) {
            throw new Error(
                "Invalid checkpoint timestamp"
            );
        }

        if (
            input.nowMs - previous <
            input.minimumIntervalMs
        ) {
            return "rate-limited";
        }
    }

    return "capture";
}
