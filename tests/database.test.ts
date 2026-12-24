
import { describe, it, expect } from "vitest";
import { openDatabase } from "../src/storage/database.js";

describe("Database Engine", () => {
    it("creates all required tables", () => {
        const db = openDatabase(":memory:");

        try {
            const tables = db.prepare(`
                SELECT name FROM sqlite_master
                WHERE type = 'table'
            `).all().map(row => row.name);

            expect(tables).toEqual(
                expect.arrayContaining([
                    "tasks",
                    "sessions",
                    "attempts",
                    "events",
                    "checkpoints"
                ])
            );
        } finally {
            db.close();
        }
    });

    it("initializes the schema version", () => {
        const db = openDatabase(":memory:");

        try {
            const result = db.prepare(
                "PRAGMA user_version"
            ).get();

            expect(result?.user_version).toBe(2);
        } finally {
            db.close();
        }
    });

    it("enforces foreign key constraints", () => {
        const db = openDatabase(":memory:");

        try {
            expect(() => db.prepare(`
                INSERT INTO sessions (
                    id, task_id, agent,
                    status, started_at
                ) VALUES (?, ?, ?, ?, ?)
            `).run(
                "session-1",
                "nonexistent-task",
                "grok-build",
                "active",
                new Date().toISOString()
            )).toThrow(/FOREIGN KEY/i);
        } finally {
            db.close();
        }
    });
});
