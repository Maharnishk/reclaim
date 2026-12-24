
import { randomUUID } from "node:crypto";
import type { Task } from "../../types/task.js";

export function createTask(
    title: string,
    description: string,
    workspacePath: string
): Task {
    const now = new Date().toISOString();

    return {
        id: randomUUID(),
        title,
        description,
        workspacePath,
        status: "pending",
        createdAt: now,
        updatedAt: now
    };
}
