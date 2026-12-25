
import type { AgentRunFinished } from "./agent.js";

interface LifecycleIdentifiers {
    eventId: string;
    taskId: string;
    sessionId: string;
    attemptId: string;
}

export type AgentLifecycleResult =
    LifecycleIdentifiers & (
        | {
            status: "started";
        }
        | {
            status: "checkpoint-created";
            checkpointId: string;
        }
        | {
            status: "finished";
            outcome: AgentRunFinished["outcome"];
        }
    );

export interface LifecycleOptions {
    approveCheckpoint?: boolean;
    // Internal hook-runner observation, never read from raw agent input.
    automaticCheckpointFailed?: boolean;
}
