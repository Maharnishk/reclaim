
import type { Checkpoint } from "./checkpoint.js";
import type { CheckpointScore } from "./scoring.js";

import type {
    CheckpointEvidenceAssessment
} from "./evidence.js";

import type {
    RecoveryPreview
} from "./recovery.js";

export interface RankedCheckpoint {
    rank: number;
    checkpoint: Checkpoint;
    score: CheckpointScore;
    evidence: CheckpointEvidenceAssessment;
    preview: RecoveryPreview | null;
    recommendable: boolean;
    reasons: string[];
}

export interface RankingReport {
    taskId: string;
    totalCheckpoints: number;
    recommendableCheckpoints: number;
    candidates: RankedCheckpoint[];
    generatedAt: string;
}
