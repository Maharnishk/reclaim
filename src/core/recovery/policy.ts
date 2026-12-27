import type { RecoveryPolicy } from "../../types/recovery.js";
import type { CheckpointScore } from "../../types/scoring.js";
import type { CheckpointEvidenceAssessment } from "../../types/evidence.js";

export function resolveRecoveryPolicy(value: unknown = "balanced"): RecoveryPolicy {
    if (value === "strict" || value === "balanced" || value === "exploratory") return value;
    throw new Error("Invalid recovery policy: expected strict, balanced or exploratory");
}

// Evidence policy only. Repository and lifecycle eligibility are independent gates.
export function evaluateRecoveryPolicy(
    policy: RecoveryPolicy,
    score: CheckpointScore,
    evidence: CheckpointEvidenceAssessment
): { accepted: boolean; reasons: string[] } {
    policy = resolveRecoveryPolicy(policy);
    const reasons: string[] = [];
    if (evidence.hasInconsistencies) reasons.push("Policy rejects inconsistent validation evidence");
    if (policy === "strict") {
        const tests = evidence.assessments.find(item => item.kind === "test");
        if (tests?.status !== "passed" || tests.quality !== "reported-complete") {
            reasons.push("Strict policy requires passing tests with complete reported counts");
        }
        if (evidence.assessments.some(item => item.status !== "missing" &&
            (item.status !== "passed" || item.quality !== "reported-complete"))) {
            reasons.push("Strict policy requires every recorded validation to be passing and complete");
        }
    } else if (policy === "balanced") {
        if (score.totalScore <= 0 || evidence.completenessScore <= 0) {
            reasons.push("Balanced policy requires positive validation evidence");
        }
    }
    return { accepted: reasons.length === 0, reasons };
}
