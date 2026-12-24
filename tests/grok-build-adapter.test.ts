
import { describe, it, expect } from "vitest";

import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    GrokBuildAdapter
} from "../src/adapters/grok-build/adapter.js";

import { normalizeAgentEvent } from
    "../src/core/agent/adapter.js";

const workspace = join(
    tmpdir(), "reclaim-grok-project"
);

const adapter = new GrokBuildAdapter({
    workspacePath: workspace,
    title: "Implement feature",
    description: "Build a working implementation"
});

const sessionStart = {
    hookEventName: "session_start",
    hook_event_name: "SessionStart",

    sessionId: "grok-session-001",

    cwd: workspace,
    workspaceRoot: workspace,

    permissionMode: "default",

    timestamp: "2026-12-25T00:00:00Z"
};

const sessionEnd = {
    ...sessionStart,

    hookEventName: "session_end",
    hook_event_name: "SessionEnd",

    timestamp: "2026-12-25T00:05:00Z"
};

describe("Grok Build Adapter", () => {

    it("normalizes a session start event", () => {
        const result = normalizeAgentEvent(
            adapter, sessionStart
        );

        expect(result).toMatchObject({
            agent: "grok-build",
            type: "run.started",

            externalSessionId:
                "grok-session-001",

            workspacePath: workspace,
            title: "Implement feature",

            occurredAt:
                "2026-12-25T00:00:00.000Z"
        });

        expect(result?.eventId)
            .toMatch(/^[a-f0-9]{64}$/);
    });

    it("handles session termination conservatively", () => {
        const result = normalizeAgentEvent(
            adapter, sessionEnd
        );

        expect(result).toMatchObject({
            agent: "grok-build",
            type: "run.finished",
            outcome: "interrupted",

            externalSessionId:
                "grok-session-001"
        });
    });

    it("generates deterministic event identifiers", () => {
        const first = adapter.normalize(
            sessionStart
        );

        const second = adapter.normalize(
            sessionStart
        );

        expect(first?.eventId)
            .toBe(second?.eventId);
    });

    it("distinguishes start and end events", () => {
        const first = adapter.normalize(
            sessionStart
        );

        const second = adapter.normalize(
            sessionEnd
        );

        expect(first?.eventId)
            .not.toBe(second?.eventId);
    });

    it("ignores intermediate tool events", () => {
        const result = adapter.normalize({
            ...sessionStart,

            hookEventName: "post_tool_use",
            hook_event_name: "PostToolUse",

            toolName: "search_replace"
        });

        expect(result).toBeNull();
    });

    it("does not treat a completed turn as a completed session", () => {
        const result = adapter.normalize({
            ...sessionStart,

            hookEventName: "stop",
            hook_event_name: "Stop",

            reason: "end_turn"
        });

        expect(result).toBeNull();
    });

    it("ignores subagent events", () => {
        const result = adapter.normalize({
            ...sessionEnd,
            subagentType: "explore"
        });

        expect(result).toBeNull();
    });

    it("rejects unauthorized workspaces", () => {
        expect(() => adapter.normalize({
            ...sessionStart,

            workspaceRoot: join(
                tmpdir(), "different-project"
            )
        })).toThrow(
            "Grok workspace is not authorized"
        );
    });

    it("rejects missing session identifiers", () => {
        expect(() => adapter.normalize({
            ...sessionStart,
            sessionId: ""
        })).toThrow(
            "Invalid Grok session ID"
        );
    });

    it("rejects invalid timestamps", () => {
        expect(() => adapter.normalize({
            ...sessionStart,
            timestamp: "invalid-date"
        })).toThrow(
            "Invalid Grok timestamp"
        );
    });

    it("rejects conflicting event names", () => {
        expect(() => adapter.normalize({
            ...sessionStart,
            hook_event_name: "SessionEnd"
        })).toThrow(
            "Conflicting Grok hook event names"
        );
    });

    it("does not retain sensitive extra payload fields", () => {
        const result = adapter.normalize({
            ...sessionStart,
            prompt: "PRIVATE_TEST_VALUE",
            toolInput: {
                password: "PRIVATE_TEST_VALUE"
            }
        });

        expect(JSON.stringify(result))
            .not.toContain("PRIVATE_TEST_VALUE");
    });
});
