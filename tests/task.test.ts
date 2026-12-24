
import { describe, it, expect } from "vitest";
import { createTask } from "../src/core/session/task.js";

describe("Task Engine", () => {
    it("creates a task with pending status", () => {
        const task = createTask("Test", "Description", ".");

        expect(task.status).toBe("pending");
        expect(task.title).toBe("Test");
    });

    it("generates unique task IDs", () => {
        const first = createTask("First", "Test", ".");
        const second = createTask("Second", "Test", ".");

        expect(first.id).not.toBe(second.id);
    });

    it("initializes timestamps correctly", () => {
        const task = createTask("Test", "Description", ".");

        expect(task.createdAt).toBe(task.updatedAt);
        expect(Number.isNaN(Date.parse(task.createdAt))).toBe(false);
    });
});
