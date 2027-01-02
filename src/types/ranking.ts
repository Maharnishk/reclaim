import type { RecoveryPolicy } from "./recovery.js";

import type { Checkpoint } from "./checkpoint.js";
import type { CheckpointScore } from "./scoring.js";

import type {
    CheckpointEvidenceAssessment
} from "./evidence.js";

import type {
    RecoveryPreview
} from "./recovery.js";

import type {
    EvidenceSignals
} from "./recommendation.js";

export interface RankedCheckpoint {
    rank: number;
    checkpoint: Checkpoint;
    score: CheckpointScore;
    evidence: CheckpointEvidenceAssessment;
    preview: RecoveryPreview | null;
    recommendable: boolean;
    reasons: string[];
    rejectionReasons?: string[];
    evidenceSignals?: EvidenceSignals;
}

export interface RankingReport {
    policy: RecoveryPolicy;
    taskId: string;
    totalCheckpoints: number;
    recommendableCheckpoints: number;
    candidates: RankedCheckpoint[];
    generatedAt: string;
}
