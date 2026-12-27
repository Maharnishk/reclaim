
import type { DatabaseSync } from "node:sqlite";
import { withWorkspaceLock } from "../core/security/workspace-lock.js";
import { assertGitEnvironment } from "../core/security/git-environment.js";

import {
    mkdtempSync,
    mkdirSync,
    realpathSync
} from "node:fs";

import { tmpdir } from "node:os";

import {
    join,
    relative,
    isAbsolute,
    sep
} from "node:path";

import { runGit } from "../core/checkpoint/git.js";
import { RecoveryService } from "./recovery-service.js";
import { RecommendationService } from "./recommendation-service.js";
import { resolveRecoveryPolicy } from "../core/recovery/policy.js";
import type { RecoveryPolicy, RecoveryPreview } from "../types/recovery.js";

export interface RestorationResult {
    policy?: RecoveryPolicy;
    checkpointId: string;
    snapshotCommit: string;
    originalWorkspace: string;
    recoveryWorkspace: string;
    restoredAt: string;
}

export class RestorationService {
    private readonly recovery: RecoveryService;

    constructor(private readonly db: DatabaseSync) {
        this.recovery = new RecoveryService(db);
    }

    restore(
        approvedPreview: RecoveryPreview,
        approved: boolean,
        outputParent: string = tmpdir(),
        selection?: { taskId: string; policy: RecoveryPolicy }
    ): RestorationResult {
        if (approved !== true) {
            throw new Error("Developer approval required");
        }

        if (!approvedPreview.eligible) {
            throw new Error("Preview is not eligible");
        }

        assertGitEnvironment();

        return withWorkspaceLock(approvedPreview.workspace.root, () => {
            const policy = selection === undefined ? undefined : resolveRecoveryPolicy(selection.policy);
            if (selection !== undefined && policy !== undefined) {
                const recommendation = new RecommendationService(this.db).recommend(selection.taskId, {
                    policy, allowDirtyWorkspace: approvedPreview.allowDirtyWorkspace === true
                });
                if (recommendation.status !== "recommended" ||
                    recommendation.selectedCheckpoint?.checkpoint.id !== approvedPreview.checkpoint.id ||
                    recommendation.selectedCheckpoint.checkpoint.snapshotCommit !== approvedPreview.checkpoint.snapshotCommit) {
                    throw new Error("Recovery recommendation changed under the selected policy");
                }
            }
            // Revalidate the previously approved preview.
            const current = this.recovery.preview(
                approvedPreview.checkpoint.id,
                {
                    allowDirtyWorkspace:
                        approvedPreview.allowDirtyWorkspace === true
                }
            );

            if (!current.eligible) {
                throw new Error(
                    `Recovery blocked: ${current.blockers.join(", ")}`
                );
            }

            if (
                current.checkpoint.snapshotCommit !==
                    approvedPreview.checkpoint.snapshotCommit ||
                current.workspace.headCommit !==
                    approvedPreview.workspace.headCommit ||
                current.workspace.root !==
                    approvedPreview.workspace.root ||
                current.workspace.branch !==
                    approvedPreview.workspace.branch
            ) {
                throw new Error("Recovery preview is stale");
            }

            const root = realpathSync(current.workspace.root);
            const parent = realpathSync(outputParent);

            // Recovery must happen outside the original workspace.
            const relativePath = relative(root, parent);

            if (
                relativePath === "" ||
                (
                    !isAbsolute(relativePath) &&
                    relativePath !== ".." &&
                    !relativePath.startsWith(`..${sep}`)
                )
            ) {
                throw new Error(
                    "Recovery destination must be outside the original workspace"
                );
            }

            const directory = mkdtempSync(
                join(parent, "reclaim-recovery-")
            );

            const recoveryWorkspace = join(
                directory, "workspace"
            );

            const hooksPath = join(directory, "hooks");
            mkdirSync(hooksPath);

            try {
                runGit(root, [
                    "-c", `core.hooksPath=${hooksPath}`,
                    "worktree",
                    "add",
                    "--detach",
                    recoveryWorkspace,
                    current.checkpoint.snapshotCommit
                ]);

                const restoredCommit = runGit(
                    recoveryWorkspace,
                    ["rev-parse", "--verify", "HEAD"]
                ).trim();

                if (
                    restoredCommit !==
                    current.checkpoint.snapshotCommit
                ) {
                    throw new Error(
                        "Restored commit verification failed"
                    );
                }

                return {
                    ...(policy === undefined ? {} : { policy }),
                    checkpointId: current.checkpoint.id,
                    snapshotCommit: restoredCommit,
                    originalWorkspace: root,
                    recoveryWorkspace,
                    restoredAt: new Date().toISOString()
                };
            } catch (error) {
                throw new Error(
                    `Restoration failed. Inspect recovery directory: ${directory}`,
                    { cause: error }
                );
            }
        });
    }
}
