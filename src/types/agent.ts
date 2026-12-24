
export interface AgentEventEnvelope {
    eventId: string;
    agent: string;
    externalSessionId: string;
    occurredAt: string;
}

export interface AgentRunStarted
    extends AgentEventEnvelope {

    type: "run.started";

    workspacePath: string;
    title: string;
    description: string;
}

export interface AgentCheckpointRequested
    extends AgentEventEnvelope {

    type: "checkpoint.requested";

    label: string;
}

export type AgentRunFinished =
    AgentEventEnvelope & {
        type: "run.finished";
    } & (
        | {
            outcome: "failed";
            failureReason: string;
        }
        | {
            outcome:
                | "completed"
                | "interrupted"
                | "cancelled";

            failureReason?: never;
        }
    );

export type AgentHookEvent =
    | AgentRunStarted
    | AgentCheckpointRequested
    | AgentRunFinished;

export interface AgentAdapter {
    readonly id: string;

    normalize(
        input: unknown
    ): AgentHookEvent | null;
}
