
import { randomUUID } from "node:crypto";
import type { Checkpoint } from "../../types/checkpoint.js";

export function createCheckpoint(
    input: Omit<Checkpoint, "id" | "createdAt">,
    id: string = randomUUID()
): Checkpoint {
    const validHash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

    if (!validHash.test(input.baseCommit)) {
        throw new Error("Invalid base commit hash");
    }

    if (!validHash.test(input.snapshotCommit)) {
        throw new Error("Invalid snapshot commit hash");
    }

    if (
        input.baseCommit.length !==
        input.snapshotCommit.length
    ) {
        throw new Error("Inconsistent Git hash formats");
    }

    if (!input.label.trim()) {
        throw new Error("Checkpoint label is required");
    }

    return {
    ...input,
    id,
    createdAt: new Date().toISOString()
    };
}
