
import type { DatabaseSync } from "node:sqlite";
import { assertCheckpointAvailable } from "./checkpoint-retention.js";
import { isAbsolute, relative } from "node:path";

import { runGit } from "../core/checkpoint/git.js";
import { inspectWorkspace } from "../core/checkpoint/workspace.js";
import { compareCommits } from "../core/checkpoint/comparison.js";

import { CheckpointRepository } from "./repositories/checkpoint-repository.js";
import { SessionRepository } from "./repositories/session-repository.js";
import { TaskRepository } from "./repositories/task-repository.js";

import type {
    RecoveryPreview,
    RecoveryBlocker,
    RecoveryOptions
} from "../types/recovery.js";
import type { WorkspaceState } from "../types/workspace.js";

export class RecoveryService {
    private readonly checkpoints: CheckpointRepository;
    private readonly sessions: SessionRepository;
    private readonly tasks: TaskRepository;

    constructor(private readonly db: DatabaseSync) {
        this.checkpoints = new CheckpointRepository(db);
        this.sessions = new SessionRepository(db);
        this.tasks = new TaskRepository(db);
    }

   preview(
    checkpointId: string,
    options: RecoveryOptions = {},
    prefetchedWorkspace?: WorkspaceState
): RecoveryPreview {
        const checkpoint =
            this.checkpoints.findById(checkpointId);

        if (!checkpoint) {
            throw new Error("Checkpoint not found");
        }

        assertCheckpointAvailable(this.db, checkpointId);

        const session = this.sessions.findById(
            checkpoint.sessionId
        );

        if (!session) {
            throw new Error("Session not found");
        }

        const task = this.tasks.findById(session.taskId);

        if (!task) {
            throw new Error("Task not found");
        }

        if (!isAbsolute(task.workspacePath)) {
            throw new Error("Invalid workspace path");
        }

        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(checkpoint.id)) {
            throw new Error("Invalid checkpoint ID");
        }

        const workspace = prefetchedWorkspace &&
            relative(prefetchedWorkspace.root, task.workspacePath) === ""
            ? prefetchedWorkspace
            : inspectWorkspace(task.workspacePath);

        const ref =
            `refs/reclaim/checkpoints/${checkpoint.id}`;

        let resolvedCommit: string;

        try {
            resolvedCommit = runGit(workspace.root, [
                "rev-parse",
                "--verify",
                `${ref}^{commit}`
            ]).trim();
        } catch {
            throw new Error(
                "Checkpoint reference is unavailable"
            );
        }

        if (resolvedCommit !== checkpoint.snapshotCommit) {
            throw new Error(
                "Checkpoint reference integrity check failed"
            );
        }

        const blockers: RecoveryBlocker[] = [];

        
const allowDirtyWorkspace =
    options.allowDirtyWorkspace === true;

// Only permit ordinary unstaged modifications,
// deletions, type changes and untracked files.
const ordinaryChanges =
    workspace.changes.length > 0 &&
    workspace.changes.every(change =>
        change.untracked ||
        (
            change.indexStatus === " " &&
            ["M", "D", "T"].includes(
                change.worktreeStatus
            )
        )
    );

            if (
                !workspace.isClean &&
                (!allowDirtyWorkspace || !ordinaryChanges)
            )               {
                blockers.push("WORKSPACE_DIRTY");
                 }

        if (workspace.headCommit !== checkpoint.baseCommit) {
            blockers.push("BASE_COMMIT_CHANGED");
        }

        if (workspace.branch === null) {
            blockers.push("DETACHED_HEAD");
        }

        if (
            task.status !== "failed" &&
            task.status !== "interrupted"
        ) {
            blockers.push("TASK_NOT_ELIGIBLE");
        }

        const comparison = compareCommits(
            workspace.root,
            workspace.headCommit,
            checkpoint.snapshotCommit
        );

       return {
    checkpoint,
    workspace,
    comparison,
    eligible: blockers.length === 0,
    blockers,
    allowDirtyWorkspace,
    requiresApproval: true,
    generatedAt: new Date().toISOString()
};
    }
}
