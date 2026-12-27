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

    requiresApproval: true;
    generatedAt: string;
}
