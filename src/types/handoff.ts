import type { RecoveryPolicy } from "./recovery.js";

import type { RecoveryContext } from "./context.js";

export interface RecoveryHandoff {
    policy: RecoveryPolicy;
    schemaVersion: 1;

    taskId: string;
    checkpointId: string;
    snapshotCommit: string;

    recoveryWorkspace: string;

    context: RecoveryContext;

    requiresReview: true;
    generatedAt: string;
}
