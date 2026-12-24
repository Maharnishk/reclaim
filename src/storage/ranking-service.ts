
import type { DatabaseSync } from "node:sqlite";

import { scoreCheckpoint } from
    "../core/recovery/scoring.js";

import { assessCheckpointEvidence } from
    "../core/recovery/evidence.js";

import { TaskRepository } from
    "./repositories/task-repository.js";

import { SessionRepository } from
    "./repositories/session-repository.js";

import { CheckpointRepository } from
    "./repositories/checkpoint-repository.js";

import { ValidationRepository } from
    "./repositories/validation-repository.js";

import { RecoveryService } from
    "./recovery-service.js";

import type { RecoveryPreview } from
    "../types/recovery.js";

import type {
    RankedCheckpoint,
    RankingReport
} from "../types/ranking.js";

function rankingTier(
    candidate: RankedCheckpoint
): number {
    if (candidate.recommendable) {
        return 2;
    }

    if (candidate.preview?.eligible) {
        return 1;
    }

    return 0;
}

export class RankingService {
    private readonly tasks: TaskRepository;
    private readonly sessions: SessionRepository;
    private readonly checkpoints: CheckpointRepository;
    private readonly validations: ValidationRepository;
    private readonly recovery: RecoveryService;

    constructor(db: DatabaseSync) {
        this.tasks = new TaskRepository(db);
        this.sessions = new SessionRepository(db);
        this.checkpoints = new CheckpointRepository(db);
        this.validations = new ValidationRepository(db);
        this.recovery = new RecoveryService(db);
    }

    rankTask(taskId: string): RankingReport {
        const task = this.tasks.findById(taskId);

        if (!task) {
            throw new Error("Task not found");
        }

        const sessions = this.sessions.findByTask(taskId);

        const candidates: RankedCheckpoint[] = [];

        for (const session of sessions) {
            const checkpoints =
                this.checkpoints.findBySession(session.id);

            for (const checkpoint of checkpoints) {
                const validations =
                    this.validations.findByCheckpoint(
                        checkpoint.id
                    );

                const score = scoreCheckpoint(
                    checkpoint.id,
                    validations
                );

                const evidence = assessCheckpointEvidence(
                    checkpoint.id,
                    validations
                );

                const reasons: string[] = [];

                let preview: RecoveryPreview | null = null;

                try {
                    preview = this.recovery.preview(
                        checkpoint.id
                    );
                } catch {
                    reasons.push(
                        "Recovery preview unavailable"
                    );
                }

                if (preview && !preview.eligible) {
                    reasons.push(
                        `Recovery blocked: ${preview.blockers.join(", ")}`
                    );
                }

                if (evidence.hasInconsistencies) {
                    reasons.push(
                        "Inconsistent validation evidence"
                    );
                }

                if (evidence.hasExecutionErrors) {
                    reasons.push(
                        "Some validations could not execute"
                    );
                }

                if (score.evidenceCoverage === 0) {
                    reasons.push(
                        "No validation evidence available"
                    );
                }

                if (score.totalScore === 0) {
                    reasons.push(
                        "No positive validation score"
                    );
                }

                const recommendable =
                    preview?.eligible === true &&
                    !evidence.hasInconsistencies &&
                    score.totalScore > 0 &&
                    evidence.completenessScore > 0;

                reasons.push(
                    `Validation score: ${score.totalScore}/100`
                );

                reasons.push(
                    `Evidence completeness: ${evidence.completenessScore}/100`
                );

                reasons.push(
                    "Evidence is reported, not independently verified"
                );

                candidates.push({
                    rank: 0,
                    checkpoint,
                    score,
                    evidence,
                    preview,
                    recommendable,
                    reasons
                });
            }
        }

        candidates.sort((a, b) =>
            rankingTier(b) - rankingTier(a) ||

            b.score.totalScore -
                a.score.totalScore ||

            b.evidence.completenessScore -
                a.evidence.completenessScore ||

            b.checkpoint.createdAt.localeCompare(
                a.checkpoint.createdAt
            ) ||

            a.checkpoint.id.localeCompare(
                b.checkpoint.id
            )
        );

        const ranked = candidates.map(
            (candidate, index) => ({
                ...candidate,
                rank: index + 1
            })
        );

        return {
            taskId,
            totalCheckpoints: ranked.length,

            recommendableCheckpoints: ranked.filter(
                candidate => candidate.recommendable
            ).length,

            candidates: ranked,

            generatedAt: new Date().toISOString()
        };
    }
}
