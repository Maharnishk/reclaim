
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDatabase } from "../src/storage/database.js";
import { createTask } from "../src/core/session/task.js";
import { TaskRepository } from "../src/storage/repositories/task-repository.js";

describe("Task Repository", () => {
    it("stores and retrieves a task", () => {
        const db = openDatabase(":memory:");

        try {
            const repository = new TaskRepository(db);
            const task = createTask("Test", "Test task", ".");

            repository.insert(task);

            expect(repository.findById(task.id))
                .toEqual(task);
        } finally {
            db.close();
        }
    });

    it("returns undefined for missing tasks", () => {
        const db = openDatabase(":memory:");

        try {
            const repository = new TaskRepository(db);

            expect(repository.findById("missing"))
                .toBeUndefined();
        } finally {
            db.close();
        }
    });

    it("retrieves all stored tasks", () => {
        const db = openDatabase(":memory:");

        try {
            const repository = new TaskRepository(db);

            repository.insert(
                createTask("Task 1", "First task", ".")
            );

            repository.insert(
                createTask("Task 2", "Second task", ".")
            );

            expect(repository.findAll()).toHaveLength(2);
        } finally {
            db.close();
        }
    });

    it("preserves data after closing the database", () => {
        const directory = mkdtempSync(
            join(tmpdir(), "reclaim-test-")
        );

        const databasePath = join(directory, "test.db");

        try {
            const task = createTask(
                "Persistent task",
                "Survives database reopening",
                "."
            );

            const firstDb = openDatabase(databasePath);

            try {
                const repository = new TaskRepository(firstDb);
                repository.insert(task);
            } finally {
                firstDb.close();
            }

            const secondDb = openDatabase(databasePath);

            try {
                const repository = new TaskRepository(secondDb);

                expect(repository.findById(task.id))
                    .toEqual(task);
            } finally {
                secondDb.close();
            }
        } finally {
            rmSync(directory, {
                recursive: true,
                force: true
            });
        }
    });
});
