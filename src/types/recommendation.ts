import type { RecoveryPolicy } from "./recovery.js";

import type { TaskStatus } from "./task.js";

import type {
    RankedCheckpoint,
    RankingReport
} from "./ranking.js";

import type {
    RecoveryContext
} from "./context.js";

import type {
    FailureReport
} from "./failure-history.js";

export type RecommendationStatus =
    | "recommended"
    | "manual-review"
    | "blocked"
    | "no-checkpoints"
    | "task-not-eligible";

export type EvidenceConfidenceLevel =
    | "none"
    | "low"
    | "moderate"
    | "reported-strong";

export interface EvidenceConfidence {
    level: EvidenceConfidenceLevel;
    basis: string;
}

export interface EvidenceSignals {
    staleReasons: string[];
    contradictoryReasons: string[];
    warnings: string[];
}

export interface CandidateComparisonEntry {
    rank: number;
    checkpointId: string;
    label: string;
    createdAt: string;
    score: number;
    completenessScore: number;
    evidenceCoverage: number;
    recommendable: boolean;
    eligible: boolean;
    decision: "selected" | "alternative" | "rejected";
    rejectionReasons: string[];
    comparisonVsSelected?: string;
}

export interface RecommendationExplanation {
    confidence: EvidenceConfidence;
    observedFacts: string[];
    inferredConclusions: string[];
    comparisons: CandidateComparisonEntry[];
}

export interface RecoveryRecommendation {
    policy: RecoveryPolicy;
    schemaVersion: 1;
    taskId: string;
    taskStatus: TaskStatus;
    status: RecommendationStatus;

    selectedCheckpoint: RankedCheckpoint | null;

    ranking: RankingReport | null;
    failureReport: FailureReport;
    context: RecoveryContext | null;

    reasons: string[];
    warnings: string[];
    explanation?: RecommendationExplanation;

    requiresApproval: true;
    generatedAt: string;
}
