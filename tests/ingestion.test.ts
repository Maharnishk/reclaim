
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    mkdirSync,
    realpathSync,
    writeFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { runGit } from
    "../src/core/checkpoint/git.js";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

import { IngestionService } from
    "../src/storage/ingestion-service.js";

import { CheckpointRepository } from
    "../src/storage/repositories/checkpoint-repository.js";

describe("Persistent Agent Event Ingestion", () => {
    let directory: string;
    let repository: string;
    let databasePath: string;
    let db: DatabaseSync;
    let ingestion: IngestionService;

    const envelope = {
        agent: "test-agent",
        externalSessionId: "session-1",
        occurredAt: "2026-12-25T00:00:00.000Z"
    };

    beforeEach(() => {
        directory = realpathSync(
            mkdtempSync(
                join(tmpdir(), "reclaim-ingestion-")
            )
        );

        repository = join(directory, "repository");
        databasePath = join(directory, "reclaim.db");

        mkdirSync(repository);

        runGit(repository, ["init", "-b", "main"]);

        runGit(repository, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(repository, "feature.txt"),
            "Original content\n"
        );

        runGit(repository, ["add", "feature.txt"]);

        runGit(repository, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);

        db = openDatabase(databasePath);

        ingestion = new IngestionService(
            db, "test-agent", repository
        );
    });

    afterEach(() => {
    try {
        db?.close();
    } finally {
        rmSync(directory, {
            recursive: true,
            force: true
        });
    }
});
    function startEvent() {
        return {
            ...envelope,
            eventId: "start-1",
            type: "run.started",
            workspacePath: repository,
            title: "Implement feature",
            description: "Build working implementation"
        };
    }

    function checkpointEvent() {
        return {
            ...envelope,
            eventId: "checkpoint-1",
            type: "checkpoint.requested",
            label: "Working implementation"
        };
    }

    function start() {
        const result = ingestion.ingest(startEvent());

        if (result.status !== "processed") {
            throw new Error("Expected processed event");
        }

        return result.result;
    }

    function receiptCount() {
        return Number(
            db.prepare(`
                SELECT COUNT(*) AS count
                FROM agent_event_receipts
            `).get()?.count
        );
    }

    it("persists duplicate detection across database restarts", () => {
        start();

        db.close();

        db = openDatabase(databasePath);

        ingestion = new IngestionService(
            db, "test-agent", repository
        );

        expect(
            ingestion.ingest(startEvent()).status
        ).toBe("duplicate");

        expect(receiptCount()).toBe(1);

        expect(Number(
            db.prepare(`
                SELECT COUNT(*) AS count
                FROM tasks
            `).get()?.count
        )).toBe(1);
    });

    it("rejects conflicting payloads for an existing ID", () => {
        start();

        expect(() =>
            ingestion.ingest({
                ...startEvent(),
                title: "Different task"
            })
        ).toThrow(
            "Conflicting payload for existing event ID"
        );
    });

    it("prevents duplicate checkpoint creation", () => {
        const run = start();

        writeFileSync(
            join(repository, "feature.txt"),
            "Improved implementation\n"
        );

        const options = {
            approveCheckpoint: true
        };

        const first = ingestion.ingest(
            checkpointEvent(), options
        );

        const second = ingestion.ingest(
            checkpointEvent(), options
        );

        expect(first.status).toBe("processed");
        expect(second.status).toBe("duplicate");

        expect(
            new CheckpointRepository(db)
                .findByAttempt(run.attemptId)
        ).toHaveLength(1);
    });

    it("does not consume unapproved checkpoint requests", () => {
        start();

        expect(() =>
            ingestion.ingest(checkpointEvent())
        ).toThrow(
            "Checkpoint requires developer approval"
        );

        expect(receiptCount()).toBe(1);

        const result = ingestion.ingest(
            checkpointEvent(),
            { approveCheckpoint: true }
        );

        expect(result.status).toBe("processed");
        expect(receiptCount()).toBe(2);
    });

    it("records failed processing as uncertain", () => {
        const event = {
            ...envelope,
            eventId: "finish-1",
            type: "run.finished",
            outcome: "completed"
        };

        expect(() =>
            ingestion.ingest(event)
        ).toThrow("External session not found");

        const receipt = db.prepare(`
            SELECT status
            FROM agent_event_receipts
            WHERE event_id = ?
        `).get("finish-1");

        expect(receipt?.status).toBe("uncertain");

        expect(
            ingestion.ingest(event)
        ).toEqual({
            status: "needs-review",
            eventId: "finish-1",
            receiptStatus: "uncertain"
        });
    });

    it("does not replay unresolved processing receipts", () => {
        start();

        // Simulate an unresolved receipt in this test.
        db.prepare(`
            UPDATE agent_event_receipts
            SET status = 'processing'
            WHERE event_id = ?
        `).run("start-1");

        expect(
            ingestion.ingest(startEvent())
        ).toEqual({
            status: "needs-review",
            eventId: "start-1",
            receiptStatus: "processing"
        });
    });

    it("enforces unique external session identities", () => {
        start();

        const state = new StateService(db);

        expect(() =>
            state.startRun(
                "Duplicate task",
                "Duplicate execution",
                repository,
                "test-agent",
                "session-1"
            )
        ).toThrow();

        // The failed transaction must not leave a task.
        expect(Number(
            db.prepare(`
                SELECT COUNT(*) AS count
                FROM tasks
            `).get()?.count
        )).toBe(1);
    });

    it("rejects unexpected agents before creating receipts", () => {
        expect(() =>
            ingestion.ingest({
                ...startEvent(),
                agent: "unexpected-agent"
            })
        ).toThrow("Agent is not authorized");

        expect(receiptCount()).toBe(0);
    });
});
