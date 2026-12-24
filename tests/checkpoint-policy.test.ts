
import { describe, it, expect } from "vitest";

import {
    evaluateCheckpointPolicy,
    type CheckpointPolicyInput
} from "../src/core/agent/checkpoint-policy.js";

const defaults: CheckpointPolicyInput = {
    enabled: true,
    active: true,
    hasChanges: true,
    hasStagedChanges: false,
    lastCheckpointAt: null,

    nowMs: Date.parse(
        "2026-12-25T00:02:00.000Z"
    ),

    minimumIntervalMs: 60000
};

describe("Automatic Checkpoint Policy", () => {
    it("allows an eligible checkpoint", () => {
        expect(
            evaluateCheckpointPolicy(defaults)
        ).toBe("capture");
    });

    it("requires explicit opt-in", () => {
        expect(evaluateCheckpointPolicy({
            ...defaults,
            enabled: false
        })).toBe("disabled");
    });

    it("rejects inactive sessions", () => {
        expect(evaluateCheckpointPolicy({
            ...defaults,
            active: false
        })).toBe("inactive-session");
    });

    it("skips unchanged implementations", () => {
        expect(evaluateCheckpointPolicy({
            ...defaults,
            hasChanges: false
        })).toBe("no-changes");
    });

    it("skips staged changes", () => {
        expect(evaluateCheckpointPolicy({
            ...defaults,
            hasStagedChanges: true
        })).toBe("staged-changes");
    });

    it("limits checkpoint frequency", () => {
        expect(evaluateCheckpointPolicy({
            ...defaults,

            lastCheckpointAt:
                "2026-12-25T00:01:40.000Z"
        })).toBe("rate-limited");
    });

    it("allows checkpoints after the minimum interval", () => {
        expect(evaluateCheckpointPolicy({
            ...defaults,

            lastCheckpointAt:
                "2026-12-25T00:00:00.000Z"
        })).toBe("capture");
    });

    it("rejects invalid policy configuration", () => {
        expect(() => evaluateCheckpointPolicy({
            ...defaults,
            minimumIntervalMs: -1
        })).toThrow(
            "Invalid checkpoint policy configuration"
        );
    });
});
