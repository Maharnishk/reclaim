
import { describe, it, expect } from "vitest";

import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    parseAgentEvent,
    normalizeAgentEvent
} from "../src/core/agent/adapter.js";

import type {
    AgentAdapter,
    AgentRunStarted
} from "../src/types/agent.js";

const envelope = {
    eventId: "event-1",
    agent: "test-agent",
    externalSessionId: "session-1",
    occurredAt: "2026-12-25T00:00:00.000Z"
};

const started: AgentRunStarted = {
    ...envelope,

    type: "run.started",
    workspacePath: join(tmpdir(), "project"),
    title: "Implement feature",
    description: "Build a working feature"
};

describe("Universal Agent Adapter", () => {

    it("accepts a valid run started event", () => {
        expect(parseAgentEvent(started))
            .toEqual(started);
    });

    it("accepts a checkpoint request", () => {
        const event = {
            ...envelope,
            type: "checkpoint.requested",
            label: "Working implementation"
        };

        expect(parseAgentEvent(event))
            .toEqual(event);
    });

    it("accepts a failed execution with a reason", () => {
        const event = {
            ...envelope,
            type: "run.finished",
            outcome: "failed",
            failureReason: "Compilation failed"
        };

        expect(parseAgentEvent(event))
            .toEqual(event);
    });

    it("rejects failed executions without a reason", () => {
        expect(() => parseAgentEvent({
            ...envelope,
            type: "run.finished",
            outcome: "failed"
        })).toThrow("Invalid failureReason");
    });

    it("accepts successful execution outcomes", () => {
        const event = {
            ...envelope,
            type: "run.finished",
            outcome: "completed"
        };

        expect(parseAgentEvent(event))
            .toEqual(event);
    });

    it("rejects invalid workspace paths", () => {
        expect(() => parseAgentEvent({
            ...started,
            workspacePath: "./project"
        })).toThrow(
            "Workspace path must be absolute and valid"
        );
    });

    it("rejects malformed timestamps", () => {
        expect(() => parseAgentEvent({
            ...started,
            occurredAt: "invalid-date"
        })).toThrow("Invalid occurredAt");
    });

    it("rejects unsupported normalized events", () => {
        expect(() => parseAgentEvent({
            ...envelope,
            type: "unknown.event"
        })).toThrow(
            "Unsupported agent event type"
        );
    });

    it("normalizes events through an adapter", () => {
        const adapter: AgentAdapter = {
            id: "test-agent",

            normalize: () => started
        };

        expect(
            normalizeAgentEvent(adapter, {})
        ).toEqual(started);
    });

    it("allows adapters to ignore irrelevant events", () => {
        const adapter: AgentAdapter = {
            id: "test-agent",

            normalize: () => null
        };

        expect(
            normalizeAgentEvent(adapter, {})
        ).toBeNull();
    });

    it("rejects agent identifier mismatches", () => {
        const adapter: AgentAdapter = {
            id: "another-agent",

            normalize: () => started
        };

        expect(() =>
            normalizeAgentEvent(adapter, {})
        ).toThrow("Agent identifier mismatch");
    });

});
