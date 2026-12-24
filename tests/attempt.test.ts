
import { describe, it, expect } from "vitest";
import { createAttempt } from "../src/core/session/attempt.js";

describe("Attempt Engine", () => {
    it("creates a running attempt", () => {
        const attempt = createAttempt("session-1", 1, "Test");

        expect(attempt.status).toBe("running");
        expect(attempt.attemptNumber).toBe(1);
    });

    it("links an attempt to its session", () => {
        const attempt = createAttempt("session-1", 1, "Test");

        expect(attempt.sessionId).toBe("session-1");
    });

    it("rejects invalid attempt numbers", () => {
        for (const number of [0, -1, 1.5, NaN]) {
            expect(() =>
                createAttempt("session-1", number, "Test")
            ).toThrow("Invalid attempt number");
        }
    });
});
