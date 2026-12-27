
import { resolveRecoveryPolicy } from "../core/recovery/policy.js";
import { buildRecommendationExplanation } from "../core/recovery/recommendation-explain.js";
import type { DatabaseSync } from "node:sqlite";

import { TaskRepository } from
    "./repositories/task-repository.js";

import { RankingService } from
    "./ranking-service.js";

import { FailureService } from
    "./failure-service.js";

import { ContextService } from
    "./context-service.js";

import type {
    RecoveryRecommendation
} from "../types/recommendation.js";

import type { RecoveryOptions } from
    "../types/recovery.js";

export class RecommendationService {
    private readonly tasks: TaskRepository;
    private readonly ranking: RankingService;
    private readonly failures: FailureService;
    private readonly context: ContextService;

    constructor(db: DatabaseSync) {
        this.tasks = new TaskRepository(db);
        this.ranking = new RankingService(db);
        this.failures = new FailureService(db);
        this.context = new ContextService(db);
    }

    recommend(
    taskId: string,
    options: RecoveryOptions = {}
): RecoveryRecommendation {
        const policy = resolveRecoveryPolicy(options.policy);
        const task = this.tasks.findById(taskId);

        if (!task) {
            throw new Error("Task not found");
        }

        const failureReport =
            this.failures.analyzeTask(taskId);

        const result: RecoveryRecommendation = {
            schemaVersion: 1,
            policy,
            taskId,
            taskStatus: task.status,
            status: "blocked",

            selectedCheckpoint: null,
            ranking: null,
            failureReport,
            context: null,

            reasons: [],

            warnings: [
                "Validation evidence is reported, not independently verified.",
                "Recovery requires explicit developer approval.",
                "Workspace eligibility must be rechecked before restoration.",
                "Newly created files may be absent from snapshots."
            ],

            requiresApproval: true,
            generatedAt: new Date().toISOString()
        };

        if (policy === "exploratory") {
            result.warnings.push("Exploratory policy permits unvalidated or unsuccessful work; do not treat selection as evidence of correctness.");
        }
        if (failureReport.repeatedFailures.length > 0) {
            result.warnings.push(
                "Repeated failure signatures detected. Review previous attempts before retrying."
            );
        }

        if (failureReport.skippedFailures > 0) {
            result.warnings.push(
                "Some failures lack usable diagnostic information."
            );
        }

        // Only unsuccessful or interrupted tasks qualify.
        if (
            task.status !== "failed" &&
            task.status !== "interrupted"
        ) {
            result.status = "task-not-eligible";

            result.reasons.push(
                `Task status '${task.status}' is not eligible for recovery`
            );

            result.explanation = buildRecommendationExplanation(result);
            return result;
        }

        const ranking = this.ranking.rankTask(
    taskId,
    options
);

        result.ranking = ranking;

        // No previously captured progress.
        if (ranking.totalCheckpoints === 0) {
            result.status = "no-checkpoints";

            result.reasons.push(
                "No checkpoints are available for this task"
            );

            result.explanation = buildRecommendationExplanation(result);
            return result;
        }

        // Select the highest-ranked recommendable candidate.
        const selected = ranking.candidates.find(
            candidate => candidate.recommendable
        );

        if (!selected) {
            const hasEligibleCandidate =
                ranking.candidates.some(
                    candidate =>
                        candidate.preview?.eligible === true
                );

            if (hasEligibleCandidate) {
                result.status = "manual-review";

                result.reasons.push(
                    `Recovery candidates exist, but none meets the ${policy} evidence policy`
                );
            } else {
                result.status = "blocked";

                result.reasons.push(
                    "No checkpoint passed recovery eligibility checks"
                );
            }

            result.explanation = buildRecommendationExplanation(result);
            return result;
        }

        // Generate handoff context only for the selected candidate.
        const context = this.context.generate(
            taskId,
            selected.checkpoint.id
        );

        // Detect relevant changes during analysis.
        if (
            context.task.status !== task.status ||
            JSON.stringify(context.score) !==
                JSON.stringify(selected.score) ||
            JSON.stringify(context.evidence) !==
                JSON.stringify(selected.evidence)
        ) {
            result.status = "blocked";

            result.reasons.push(
                "Task state or validation evidence changed during analysis"
            );

            result.explanation = buildRecommendationExplanation(result);
            return result;
        }

        result.status = "recommended";
        result.selectedCheckpoint = selected;
        result.context = context;

        result.reasons.push(
            "Selected the highest-ranked eligible checkpoint"
        );

        result.reasons.push(
            ...selected.reasons
        );

        const hasFailedValidation =
            selected.score.components.some(
                component =>
                    component.status === "failed" ||
                    component.status === "error"
            );

        if (hasFailedValidation) {
            result.warnings.push(
                "The selected checkpoint has unsuccessful validations. Further development may be required."
            );
        }

        if (selected.score.evidenceCoverage === 0) {
            result.warnings.push("The selected checkpoint has no reported validation evidence.");
        }
        if (selected.score.evidenceCoverage < 100) {
            result.warnings.push(
                "The selected checkpoint has incomplete validation coverage."
            );
        }

        if (selected.evidenceSignals) {
            for (const warning of selected.evidenceSignals.warnings) {
                if (!result.warnings.includes(warning)) {
                    result.warnings.push(warning);
                }
            }
        }

        result.explanation = buildRecommendationExplanation(result);
        return result;
    }
}
