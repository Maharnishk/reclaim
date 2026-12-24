
import { describe, it, expect } from "vitest";
import { createSession } from "../src/core/session/session.js";

describe("Session Engine", () => {
    it("creates an active session", () => {
        const session = createSession("task-1", "grok-build");

        expect(session.status).toBe("active");
        expect(session.agent).toBe("grok-build");
    });

    it("links the session to its task", () => {
        const session = createSession("task-1", "grok-build");

        expect(session.taskId).toBe("task-1");
    });

    it("does not assign an end time to an active session", () => {
        const session = createSession("task-1", "grok-build");

        expect(session.endedAt).toBeUndefined();
    });
});
