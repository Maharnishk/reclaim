
import type {
    ValidationKind,
    ValidationStatus
} from "./validation.js";

export type EvidenceQuality =
    | "reported-complete"
    | "reported-incomplete"
    | "inconsistent"
    | "execution-error"
    | "missing";

export interface EvidenceAssessment {
    kind: ValidationKind;
    quality: EvidenceQuality;
    status: ValidationStatus | "missing";
    reason: string;
}

export interface CheckpointEvidenceAssessment {
    checkpointId: string;
    completenessScore: number;
    hasInconsistencies: boolean;
    hasExecutionErrors: boolean;
    independentlyVerified: false;
    assessments: EvidenceAssessment[];
}
