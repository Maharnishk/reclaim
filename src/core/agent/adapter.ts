
import { isAbsolute } from "node:path";

import type {
    AgentAdapter,
    AgentHookEvent,
    AgentEventEnvelope
} from "../../types/agent.js";

function requiredText(
    value: unknown,
    field: string,
    maxLength: number
): string {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > maxLength
    ) {
        throw new Error(`Invalid ${field}`);
    }

    return value;
}

export function parseAgentEvent(
    input: unknown
): AgentHookEvent {
    if (
        typeof input !== "object" ||
        input === null ||
        Array.isArray(input)
    ) {
        throw new Error("Invalid agent event");
    }

    const data = input as Record<string, unknown>;

    const occurredAt = requiredText(
        data.occurredAt, "occurredAt", 30
    );

    const timestamp = new Date(occurredAt);

    if (
        !Number.isFinite(timestamp.getTime()) ||
        timestamp.toISOString() !== occurredAt
    ) {
        throw new Error("Invalid occurredAt");
    }

    const envelope: AgentEventEnvelope = {
        eventId: requiredText(
            data.eventId, "eventId", 200
        ),

        agent: requiredText(
            data.agent, "agent", 100
        ),

        externalSessionId: requiredText(
            data.externalSessionId,
            "externalSessionId",
            200
        ),

        occurredAt
    };

    switch (data.type) {

        case "run.started": {
            const workspacePath = requiredText(
                data.workspacePath,
                "workspacePath",
                4096
            );

            if (
                !isAbsolute(workspacePath) ||
                workspacePath.includes("\0")
            ) {
                throw new Error(
                    "Workspace path must be absolute and valid"
                );
            }

            return {
                ...envelope,
                type: "run.started",
                workspacePath,

                title: requiredText(
                    data.title, "title", 200
                ),

                description: requiredText(
                    data.description,
                    "description",
                    16000
                )
            };
        }

        case "checkpoint.requested": {
            return {
                ...envelope,
                type: "checkpoint.requested",

                label: requiredText(
                    data.label, "label", 200
                )
            };
        }

        case "run.finished": {
            if (data.outcome === "failed") {
                return {
                    ...envelope,
                    type: "run.finished",
                    outcome: "failed",

                    failureReason: requiredText(
                        data.failureReason,
                        "failureReason",
                        16000
                    )
                };
            }

            if (
                data.outcome === "completed" ||
                data.outcome === "interrupted" ||
                data.outcome === "cancelled"
            ) {
                if (data.failureReason !== undefined) {
                    throw new Error(
                        "Unexpected failure reason"
                    );
                }

                return {
                    ...envelope,
                    type: "run.finished",
                    outcome: data.outcome
                };
            }

            throw new Error("Invalid run outcome");
        }

        default:
            throw new Error(
                "Unsupported agent event type"
            );
    }
}

export function normalizeAgentEvent(
    adapter: AgentAdapter,
    input: unknown
): AgentHookEvent | null {
    const adapterId = requiredText(
        adapter.id, "adapter ID", 100
    );

    const normalized = adapter.normalize(input);

    if (normalized === null) {
        return null;
    }

    const event = parseAgentEvent(normalized);

    if (event.agent !== adapterId) {
        throw new Error("Agent identifier mismatch");
    }

    return event;
}
