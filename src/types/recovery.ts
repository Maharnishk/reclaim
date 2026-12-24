
import type { Checkpoint } from "./checkpoint.js";
import type { WorkspaceState } from "./workspace.js";
import type { CheckpointComparison } from "./comparison.js";

export type RecoveryBlocker =
    | "WORKSPACE_DIRTY"
    | "BASE_COMMIT_CHANGED"
    | "DETACHED_HEAD"
    | "TASK_NOT_ELIGIBLE";

export interface RecoveryPreview {
    checkpoint: Checkpoint;
    workspace: WorkspaceState;
    comparison: CheckpointComparison;
    eligible: boolean;
    blockers: RecoveryBlocker[];
    requiresApproval: true;
    generatedAt: string;
    allowDirtyWorkspace: boolean;
}
export interface RecoveryOptions {
    allowDirtyWorkspace?: boolean;
}