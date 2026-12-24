
import type {
    ValidationKind,
    ValidationStatus
} from "./validation.js";

export interface ScoreComponent {
    kind: ValidationKind;
    weight: number;
    points: number;
    status: ValidationStatus | "missing";
    reason: string;
}

export interface CheckpointScore {
    checkpointId: string;
    totalScore: number;
    evidenceCoverage: number;
    components: ScoreComponent[];
    source: "reported";
}
