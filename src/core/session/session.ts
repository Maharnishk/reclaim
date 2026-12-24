
import { randomUUID } from "node:crypto";
import type { Session } from "../../types/session.js";

export function createSession(
    taskId: string,
    agent: string
): Session {
    return {
        id: randomUUID(),
        taskId,
        agent,
        status: "active",
        startedAt: new Date().toISOString()
    };
}
