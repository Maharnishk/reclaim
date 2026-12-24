
import { randomUUID } from "node:crypto";
import type { Attempt } from "../../types/attempt.js";

export function createAttempt(
    sessionId: string,
    attemptNumber: number,
    objective: string
): Attempt {
    if (!Number.isInteger(attemptNumber) || attemptNumber < 1) {
        throw new Error("Invalid attempt number");
    }

    return {
        id: randomUUID(),
        sessionId,
        attemptNumber,
        objective,
        status: "running",
        startedAt: new Date().toISOString()
    };
}
