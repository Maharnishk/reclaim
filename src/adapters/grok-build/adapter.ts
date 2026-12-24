
import { createHash } from "node:crypto";

import {
    isAbsolute,
    relative,
    resolve
} from "node:path";

import { parseAgentEvent } from
    "../../core/agent/adapter.js";

import type {
    AgentAdapter,
    AgentHookEvent
} from "../../types/agent.js";

export interface GrokBuildAdapterOptions {
    workspacePath: string;
    title: string;
    description: string;
}

function requiredText(
    value: unknown,
    field: string,
    maxLength: number
): string {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > maxLength ||
        value.includes("\0")
    ) {
        throw new Error(`Invalid Grok ${field}`);
    }

    return value;
}

export class GrokBuildAdapter implements AgentAdapter {
    readonly id = "grok-build";

    private readonly workspacePath: string;
    private readonly title: string;
    private readonly description: string;

    constructor(options: GrokBuildAdapterOptions) {
        if (!isAbsolute(options.workspacePath)) {
            throw new Error(
                "Approved workspace must be absolute"
            );
        }

        this.workspacePath = resolve(
            options.workspacePath
        );

        this.title = requiredText(
            options.title, "task title", 200
        );

        this.description = requiredText(
            options.description,
            "task description",
            16000
        );
    }

    normalize(input: unknown): AgentHookEvent | null {
        if (
            typeof input !== "object" ||
            input === null ||
            Array.isArray(input)
        ) {
            throw new Error("Invalid Grok hook payload");
        }

        const data = input as Record<string, unknown>;

        // Ignore events originating from subagents.
        if (
            data.subagentType !== undefined &&
            data.subagentType !== null
        ) {
            return null;
        }

        const hook = requiredText(
            data.hookEventName,
            "hook event name",
            100
        );

        // Only session lifecycle events are supported.
        if (
            hook !== "session_start" &&
            hook !== "session_end"
        ) {
            return null;
        }

        const expectedAlias =
            hook === "session_start"
                ? "SessionStart"
                : "SessionEnd";

        if (
            data.hook_event_name !== undefined &&
            data.hook_event_name !== expectedAlias
        ) {
            throw new Error(
                "Conflicting Grok hook event names"
            );
        }

        const externalSessionId = requiredText(
            data.sessionId,
            "session ID",
            200
        );

        const workspaceRoot = requiredText(
            data.workspaceRoot,
            "workspace root",
            4096
        );

        if (
            !isAbsolute(workspaceRoot) ||
            relative(
                this.workspacePath,
                workspaceRoot
            ) !== ""
        ) {
            throw new Error(
                "Grok workspace is not authorized"
            );
        }

        const timestamp = requiredText(
            data.timestamp,
            "timestamp",
            40
        );

        const date = new Date(timestamp);

        if (
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) ||
            !Number.isFinite(date.getTime())
        ) {
            throw new Error("Invalid Grok timestamp");
        }

        const occurredAt = date.toISOString();

        // Derive an ID because the documented common
        // hook envelope does not provide an event ID.
        const eventId = createHash("sha256")
            .update("reclaim-grok-hook:v1\0")
            .update(JSON.stringify([
                externalSessionId,
                hook,
                occurredAt
            ]))
            .digest("hex");

        const envelope = {
            agent: this.id,
            eventId,
            externalSessionId,
            occurredAt
        };

        if (hook === "session_start") {
            return parseAgentEvent({
                ...envelope,

                type: "run.started",

                workspacePath:
                    this.workspacePath,

                title: this.title,
                description: this.description
            });
        }

        // Session termination does not establish
        // successful task completion.
        return parseAgentEvent({
            ...envelope,
            type: "run.finished",
            outcome: "interrupted"
        });
    }
}
