
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";

import { CheckpointRepository } from "../src/storage/repositories/checkpoint-repository.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";

describe("Checkpoint Service", () => {
    let directory: string;
    let db: DatabaseSync;
    let state: StateService;
    let service: CheckpointService;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-checkpoint-")
        );

        runGit(directory, ["init", "-b", "main"]);

        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );

        runGit(directory, ["add", "test.txt"]);

        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);

        db = openDatabase(":memory:");
        state = new StateService(db);
        service = new CheckpointService(db);
    });

    afterEach(() => {
        db.close();

        rmSync(directory, {
            recursive: true,
            force: true
        });
    });

    function startRun() {
        return state.startRun(
            "Test task",
            "Modify test file",
            directory,
            "grok-build"
        );
    }

    it("captures and persists a checkpoint", () => {
        const run = startRun();

        writeFileSync(
            join(directory, "test.txt"),
            "Updated content\n"
        );

        const checkpoint = service.capture(
            run.session.id,
            run.attempt.id,
            "Working implementation"
        );

        const repository = new CheckpointRepository(db);

        expect(repository.findById(checkpoint.id))
            .toEqual(checkpoint);

        expect(repository.findByAttempt(run.attempt.id))
            .toEqual([checkpoint]);

        const ref = `refs/reclaim/checkpoints/${checkpoint.id}`;

        expect(runGit(directory, [
            "rev-parse", ref
        ]).trim()).toBe(checkpoint.snapshotCommit);

        expect(runGit(directory, [
            "show",
            `${checkpoint.snapshotCommit}:test.txt`
        ]).trim()).toBe("Updated content");

        const events = new EventRepository(db)
            .getByAttempt(run.attempt.id);

        expect(events.at(-1)?.type)
            .toBe("checkpoint.created");

        expect(events.at(-1)?.metadata.checkpointId)
            .toBe(checkpoint.id);
    });

    it("rejects mismatched execution identifiers", () => {
        const first = startRun();
        const second = startRun();

        expect(() => service.capture(
            first.session.id,
            second.attempt.id,
            "Invalid checkpoint"
        )).toThrow("Attempt does not belong to session");

        expect(runGit(directory, [
            "for-each-ref", "refs/reclaim/checkpoints"
        ]).trim()).toBe("");
    });

    it("rejects checkpoints for terminated attempts", () => {
        const run = startRun();

        state.failRun(
            run.session.id,
            run.attempt.id,
            "Compilation failed"
        );

        expect(() => service.capture(
            run.session.id,
            run.attempt.id,
            "Late checkpoint"
        )).toThrow("Checkpoint requires an active execution");
    });

    it("rolls back metadata when event recording fails", () => {
        const run = startRun();

        db.exec(`
            CREATE TRIGGER reject_checkpoint_event
            BEFORE INSERT ON events
            WHEN NEW.type = 'checkpoint.created'
            BEGIN
                SELECT RAISE(ABORT, 'Simulated failure');
            END;
        `);

        expect(() => service.capture(
            run.session.id,
            run.attempt.id,
            "Test checkpoint"
        )).toThrow("Checkpoint persistence failed");

        expect(
            new CheckpointRepository(db)
                .findByAttempt(run.attempt.id)
        ).toHaveLength(0);

        expect(new EventRepository(db).count()).toBe(2);

        // Preserve Git progress despite database failure.
        expect(runGit(directory, [
            "for-each-ref",
            "refs/reclaim/checkpoints"
        ]).trim()).not.toBe("");
    });
});
