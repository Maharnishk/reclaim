
import { describe, it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCheckpoint } from "../src/core/checkpoint/checkpoint.js";
import { openDatabase } from "../src/storage/database.js";
import { SCHEMA } from "../src/storage/schema.js";
import { StateService } from "../src/storage/state-service.js";
import { TaskRepository } from "../src/storage/repositories/task-repository.js";

const input = {
    sessionId: "session-1",
    attemptId: "attempt-1",
    label: "Theme implementation",
    baseCommit: "a".repeat(40),
    snapshotCommit: "b".repeat(40)
};

describe("Checkpoint Engine", () => {
    it("creates valid checkpoint metadata", () => {
        const checkpoint = createCheckpoint(input);

        expect(checkpoint.id).toBeDefined();
        expect(checkpoint.baseCommit).toBe(input.baseCommit);
        expect(checkpoint.snapshotCommit)
            .toBe(input.snapshotCommit);
    });

    it("rejects invalid commit hashes", () => {
        expect(() =>
            createCheckpoint({
                ...input,
                snapshotCommit: "invalid"
            })
        ).toThrow("Invalid snapshot commit hash");
    });

    it("preserves existing data during migration", () => {
        const directory = mkdtempSync(
            join(tmpdir(), "reclaim-migration-")
        );

        const path = join(directory, "test.db");

        try {
            const oldDb = new DatabaseSync(path);

            const task = (() => {
                try {
                    oldDb.exec(SCHEMA);
                    oldDb.exec("PRAGMA user_version = 1;");

                    const service = new StateService(oldDb);

                    return service.startRun(
                        "Existing task",
                        "Preserve this history",
                        ".",
                        "grok-build"
                    ).task;
                } finally {
                    oldDb.close();
                }
            })();

            const db = openDatabase(path);

            try {
                expect(
                    db.prepare("PRAGMA user_version")
                        .get()?.user_version
                ).toBe(3);

                expect(
                    new TaskRepository(db).findById(task.id)
                ).toEqual(task);

                expect(
                    db.prepare(`
                        SELECT name FROM sqlite_master
                        WHERE name = 'checkpoints'
                    `).get()?.name
                ).toBe("checkpoints");

                expect(
                    db.prepare(`
                        SELECT name FROM sqlite_master
                        WHERE name = 'validations'
                    `).get()?.name
                ).toBe("validations");
            } finally {
                db.close();
            }

            const reopened = openDatabase(path);
            reopened.close();

        } finally {
            rmSync(directory, {
                recursive: true,
                force: true
            });
        }
    });

    it("rejects inconsistent checkpoint relationships", () => {
        const db = openDatabase(":memory:");

        try {
            const service = new StateService(db);

            const first = service.startRun(
                "First", "Test", ".", "grok-build"
            );

            const second = service.startRun(
                "Second", "Test", ".", "grok-build"
            );

            const checkpoint = createCheckpoint({
                ...input,
                sessionId: first.session.id,
                attemptId: second.attempt.id
            });

            expect(() => db.prepare(`
                INSERT INTO checkpoints (
                    id, session_id, attempt_id,
                    label, base_commit,
                    snapshot_commit, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
                checkpoint.id,
                checkpoint.sessionId,
                checkpoint.attemptId,
                checkpoint.label,
                checkpoint.baseCommit,
                checkpoint.snapshotCommit,
                checkpoint.createdAt
            )).toThrow(/FOREIGN KEY/i);
        } finally {
            db.close();
        }
    });
});
