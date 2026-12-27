import type { ValidationResult } from "../../types/validation.js";
import type { CheckpointScore } from "../../types/scoring.js";
import type { CheckpointEvidenceAssessment } from "../../types/evidence.js";
import type { RankedCheckpoint } from "../../types/ranking.js";
import type { RecoveryPolicy } from "../../types/recovery.js";
import type {
    CandidateComparisonEntry,
    EvidenceConfidence,
    EvidenceConfidenceLevel,
    EvidenceSignals,
    RecommendationExplanation,
    RecoveryRecommendation
} from "../../types/recommendation.js";

function rankingTier(candidate: RankedCheckpoint): number {
    if (candidate.recommendable) return 2;
    if (candidate.preview?.eligible) return 1;
    return 0;
}

export function detectEvidenceSignals(
    checkpointCreatedAt: string,
    validations: readonly ValidationResult[],
    score: CheckpointScore,
    evidence: CheckpointEvidenceAssessment
): EvidenceSignals {
    const staleReasons: string[] = [];
    const contradictoryReasons: string[] = [];
    const warnings: string[] = [];

    const checkpointTime = Date.parse(checkpointCreatedAt);
    const byKind = new Map<string, ValidationResult[]>();

    for (const item of validations) {
        const list = byKind.get(item.kind) ?? [];
        list.push(item);
        byKind.set(item.kind, list);

        const recordedTime = Date.parse(item.recordedAt);
        if (
            Number.isFinite(checkpointTime) &&
            Number.isFinite(recordedTime) &&
            recordedTime < checkpointTime
        ) {
            staleReasons.push(
                `Validation '${item.kind}' was recorded before checkpoint creation time (${item.recordedAt} < ${checkpointCreatedAt})`
            );
        }
    }

    for (const [kind, items] of byKind.entries()) {
        if (items.length >= 2) {
            const statuses = new Set(items.map(item => item.status));
            if (statuses.size > 1) {
                const latest = items[items.length - 1]!;
                contradictoryReasons.push(
                    `Historical '${kind}' validations disagree across ${items.length} records; latest reported status is '${latest.status}'`
                );
            }
        }
    }

    const latestTests = score.components.find(c => c.kind === "test");
    const failingNonTest = score.components.filter(
        c => c.kind !== "test" && (c.status === "failed" || c.status === "error")
    );
    if (latestTests?.status === "passed" && failingNonTest.length > 0) {
        const kinds = failingNonTest.map(c => `${c.kind}=${c.status}`).join(", ");
        contradictoryReasons.push(
            `Reported tests passed while other validations did not pass (${kinds})`
        );
    }

    if (evidence.hasInconsistencies) {
        warnings.push("Validation evidence contains internal inconsistencies.");
    }
    if (evidence.hasExecutionErrors) {
        warnings.push("One or more validations reported execution errors.");
    }
    if (staleReasons.length > 0) {
        warnings.push(
            "Some validation timestamps precede checkpoint creation; evidence may be stale or clock-skewed."
        );
    }
    if (contradictoryReasons.length > 0) {
        warnings.push(
            "Conflicting validation signals detected; review all recorded checks before restoring."
        );
    }

    return {
        staleReasons,
        contradictoryReasons,
        warnings
    };
}

export function assessEvidenceConfidence(
    score: CheckpointScore,
    evidence: CheckpointEvidenceAssessment,
    signals?: Pick<EvidenceSignals, "staleReasons" | "contradictoryReasons">
): EvidenceConfidence {
    const hasStale = (signals?.staleReasons.length ?? 0) > 0;
    const hasContradictions = (signals?.contradictoryReasons.length ?? 0) > 0;
    const hasFailed = score.components.some(
        c => c.status === "failed" || c.status === "error"
    );

    let level: EvidenceConfidenceLevel;
    let basis: string;

    if (score.evidenceCoverage === 0 || evidence.completenessScore === 0) {
        level = "none";
        basis = "No usable reported validation evidence is recorded for this checkpoint.";
    } else if (evidence.hasInconsistencies) {
        level = "low";
        basis = "Reported validation evidence contains internal inconsistencies; treat heuristically only.";
    } else if (evidence.hasExecutionErrors || hasFailed || hasContradictions || hasStale) {
        level = "low";
        const factors: string[] = [];
        if (evidence.hasExecutionErrors) factors.push("execution errors");
        if (hasFailed) factors.push("failing checks");
        if (hasContradictions) factors.push("conflicting signals");
        if (hasStale) factors.push("stale timestamps");
        basis = `Reported evidence includes ${factors.join(", ")}; confidence is limited and not independently verified.`;
    } else if (
        score.evidenceCoverage === 100 &&
        evidence.completenessScore === 100 &&
        evidence.assessments.every(a => a.status === "passed" && a.quality === "reported-complete")
    ) {
        level = "reported-strong";
        basis = "All tracked validation kinds (test, typecheck, build, lint) are reported passing and complete, but remain unverified.";
    } else {
        level = "moderate";
        basis = `Reported validation coverage is ${score.evidenceCoverage}/100 with completeness ${evidence.completenessScore}/100; evidence is partial and unverified.`;
    }

    return { level, basis };
}

export function buildRejectionReasons(
    candidate: RankedCheckpoint,
    policy: RecoveryPolicy
): string[] {
    if (candidate.recommendable) return [];
    const reasons: string[] = [];
    for (const reason of candidate.reasons) {
        if (
            reason.startsWith("Checkpoint retention status:") ||
            reason === "Recovery preview unavailable" ||
            reason.startsWith("Recovery blocked:") ||
            reason.startsWith("Policy rejects ") ||
            reason.startsWith("Strict policy requires ") ||
            reason.startsWith("Balanced policy requires ") ||
            reason === "Inconsistent validation evidence"
        ) {
            reasons.push(reason);
        }
    }
    if (reasons.length === 0) {
        reasons.push(`Candidate did not meet the ${policy} recovery policy or eligibility requirements`);
    }
    return reasons;
}

export function explainTieBreak(
    higher: RankedCheckpoint,
    lower: RankedCheckpoint
): string {
    const tierDiff = rankingTier(higher) - rankingTier(lower);
    if (tierDiff > 0) {
        if (higher.recommendable) {
            return "Higher rank: recommendable under policy and eligible for recovery";
        }
        return "Higher rank: passed workspace eligibility checks while lower candidate is blocked or unavailable";
    }
    if (higher.score.totalScore !== lower.score.totalScore) {
        return `Higher rank: heuristic validation score (${higher.score.totalScore} vs ${lower.score.totalScore})`;
    }
    if (higher.evidence.completenessScore !== lower.evidence.completenessScore) {
        return `Higher rank: evidence completeness (${higher.evidence.completenessScore} vs ${lower.evidence.completenessScore})`;
    }
    const dateDiff = higher.checkpoint.createdAt.localeCompare(lower.checkpoint.createdAt);
    if (dateDiff !== 0) {
        return `Tie-break: more recent checkpoint timestamp (${higher.checkpoint.createdAt} vs ${lower.checkpoint.createdAt})`;
    }
    return `Deterministic tie-break: lexicographical checkpoint ID (${higher.checkpoint.id} vs ${lower.checkpoint.id})`;
}

export function buildRecommendationExplanation(
    recommendation: RecoveryRecommendation
): RecommendationExplanation {
    const observedFacts: string[] = [
        `Task '${recommendation.taskId}' has recorded status '${recommendation.taskStatus}'.`,
        `Recovery policy applied: '${recommendation.policy}'.`
    ];
    const inferredConclusions: string[] = [];

    const selected = recommendation.selectedCheckpoint;
    const ranking = recommendation.ranking;

    if (recommendation.failureReport.totalFailedAttempts > 0) {
        observedFacts.push(
            `Recorded ${recommendation.failureReport.totalFailedAttempts} failed attempt(s) with ${recommendation.failureReport.repeatedFailures.length} repeated failure signature group(s).`
        );
    }

    if (ranking) {
        observedFacts.push(
            `Evaluated ${ranking.totalCheckpoints} checkpoint(s); ${ranking.recommendableCheckpoints} met policy and eligibility gates.`
        );
    } else {
        observedFacts.push("No checkpoints were ranked for this task.");
    }

    let confidence: EvidenceConfidence;
    if (selected) {
        observedFacts.push(
            `Selected checkpoint '${selected.checkpoint.id}' (created ${selected.checkpoint.createdAt}) has reported validation score ${selected.score.totalScore}/100 and completeness ${selected.evidence.completenessScore}/100.`
        );
        const signals = selected.evidenceSignals;
        if (signals && signals.staleReasons.length > 0) {
            observedFacts.push(...signals.staleReasons);
        }
        if (signals && signals.contradictoryReasons.length > 0) {
            observedFacts.push(...signals.contradictoryReasons);
        }
        confidence = assessEvidenceConfidence(selected.score, selected.evidence, signals);
        inferredConclusions.push(
            "Heuristic ranking selected this checkpoint as the strongest eligible recovery candidate based on reported evidence; this is not a guarantee of correctness."
        );
        if (confidence.level === "none" || confidence.level === "low") {
            inferredConclusions.push(
                "Developer inspection and fresh validation runs are strongly advised before resuming work from this checkpoint."
            );
        }
    } else {
        confidence = {
            level: "none",
            basis: `No checkpoint was selected (recommendation status: '${recommendation.status}').`
        };
        if (recommendation.status === "manual-review") {
            inferredConclusions.push(
                `At least one checkpoint passed workspace eligibility checks, but none satisfied the '${recommendation.policy}' evidence policy.`
            );
        } else if (recommendation.status === "blocked") {
            inferredConclusions.push(
                "Workspace, reference, retention, or state-change blockers prevented recommending any checkpoint."
            );
        } else if (recommendation.status === "no-checkpoints") {
            inferredConclusions.push(
                "No recoverable progress has been captured for this task."
            );
        } else {
            inferredConclusions.push(
                "Recovery recommendations apply only to failed or interrupted tasks."
            );
        }
    }

    const comparisons: CandidateComparisonEntry[] = (ranking?.candidates ?? []).map(candidate => {
        const isSelected = selected?.checkpoint.id === candidate.checkpoint.id;
        const rejectionReasons = candidate.recommendable
            ? []
            : candidate.rejectionReasons ?? buildRejectionReasons(candidate, recommendation.policy);

        const entry: CandidateComparisonEntry = {
            rank: candidate.rank,
            checkpointId: candidate.checkpoint.id,
            label: candidate.checkpoint.label,
            createdAt: candidate.checkpoint.createdAt,
            score: candidate.score.totalScore,
            completenessScore: candidate.evidence.completenessScore,
            evidenceCoverage: candidate.score.evidenceCoverage,
            recommendable: candidate.recommendable,
            eligible: candidate.preview?.eligible === true,
            decision: isSelected ? "selected" : candidate.recommendable ? "alternative" : "rejected",
            rejectionReasons
        };

        if (selected && !isSelected) {
            entry.comparisonVsSelected = explainTieBreak(selected, candidate);
        }

        return entry;
    });

    return {
        confidence,
        observedFacts,
        inferredConclusions,
        comparisons
    };
}

export function formatRecommendationText(
    recommendation: RecoveryRecommendation
): string {
    const lines: string[] = [
        "RECLAIM RECOVERY RECOMMENDATION",
        "================================",
        `Task:     ${recommendation.taskId} (${recommendation.taskStatus})`,
        `Policy:   ${recommendation.policy}`,
        `Status:   ${recommendation.status}`,
        `Approval: Required before restoration`
    ];

    if (recommendation.selectedCheckpoint) {
        const s = recommendation.selectedCheckpoint;
        lines.push(
            "",
            "Selected Checkpoint:",
            `  ID:           ${s.checkpoint.id}`,
            `  Label:        ${s.checkpoint.label}`,
            `  Created:      ${s.checkpoint.createdAt}`,
            `  Score:        ${s.score.totalScore}/100 (heuristic, reported)`,
            `  Completeness: ${s.evidence.completenessScore}/100`,
            `  Coverage:     ${s.score.evidenceCoverage}/100`
        );
    }

    if (recommendation.explanation) {
        const exp = recommendation.explanation;
        lines.push(
            "",
            `Evidence Confidence: ${exp.confidence.level}`,
            `  Basis: ${exp.confidence.basis}`,
            "",
            "Observed Facts:"
        );
        for (const fact of exp.observedFacts) {
            lines.push(`  - ${fact}`);
        }
        lines.push("", "Inferred Conclusions (heuristic):");
        for (const conclusion of exp.inferredConclusions) {
            lines.push(`  - ${conclusion}`);
        }
        if (exp.comparisons.length > 0) {
            lines.push("", "Candidate Comparison:");
            for (const c of exp.comparisons) {
                lines.push(
                    `  #${c.rank} [${c.decision.toUpperCase()}] ${c.checkpointId} "${c.label}" — score=${c.score}/100, completeness=${c.completenessScore}/100`
                );
                if (c.comparisonVsSelected) {
                    lines.push(`      ${c.comparisonVsSelected}`);
                }
                for (const r of c.rejectionReasons) {
                    lines.push(`      Rejected: ${r}`);
                }
            }
        }
    }

    if (recommendation.warnings.length > 0) {
        lines.push("", "Warnings:");
        for (const w of recommendation.warnings) {
            lines.push(`  ! ${w}`);
        }
    }

    return lines.join("\n");
}
