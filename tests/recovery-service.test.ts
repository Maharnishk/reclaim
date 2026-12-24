
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    readFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecoveryService } from "../src/storage/recovery-service.js";

import type { Checkpoint } from "../src/types/checkpoint.js";

describe("Recovery Preview Engine", () => {
    let directory: string;
    let db: DatabaseSync;
    let state: StateService;
    let recovery: RecoveryService;
    let checkpoint: Checkpoint;
    let sessionId: string;
    let attemptId: string;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-recovery-")
        );

        runGit(directory, ["init", "-b", "main"]);

        runGit(directory, [
            "config", "core.autocrlf", "false"
        ]);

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
        recovery = new RecoveryService(db);

        const run = state.startRun(
            "Test task",
            "Modify test file",
            directory,
            "grok-build"
        );

        sessionId = run.session.id;
        attemptId = run.attempt.id;

        writeFileSync(
            join(directory, "test.txt"),
            "Improved content\nNew line\n"
        );

        checkpoint = new CheckpointService(db).capture(
            sessionId,
            attemptId,
            "Working implementation"
        );

        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );
    });

    afterEach(() => {
        db.close();

        rmSync(directory, {
            recursive: true,
            force: true
        });
    });

    function failRun() {
        state.failRun(
            sessionId,
            attemptId,
            "Simulated agent failure"
        );
    }

    it("generates a valid recovery preview", () => {
        failRun();

        const preview = recovery.preview(checkpoint.id);

        expect(preview.eligible).toBe(true);
        expect(preview.blockers).toEqual([]);
        expect(preview.requiresApproval).toBe(true);
        expect(preview.comparison.filesChanged).toBe(1);
        expect(preview.comparison.totalAdditions).toBe(2);
        expect(preview.comparison.totalDeletions).toBe(1);
    });

    it("blocks recovery for a dirty workspace", () => {
        failRun();

        writeFileSync(
            join(directory, "test.txt"),
            "Developer changes\n"
        );

        const preview = recovery.preview(checkpoint.id);

        expect(preview.eligible).toBe(false);
        expect(preview.blockers)
            .toContain("WORKSPACE_DIRTY");
    });

    it("blocks recovery when HEAD has changed", () => {
        failRun();

        writeFileSync(
            join(directory, "test.txt"),
            "New committed content\n"
        );

        runGit(directory, ["add", "test.txt"]);

        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Advance HEAD"
        ]);

        const preview = recovery.preview(checkpoint.id);

        expect(preview.eligible).toBe(false);
        expect(preview.blockers)
            .toContain("BASE_COMMIT_CHANGED");
    });

    it("blocks recovery while a task is running", () => {
        const preview = recovery.preview(checkpoint.id);

        expect(preview.eligible).toBe(false);
        expect(preview.blockers)
            .toContain("TASK_NOT_ELIGIBLE");
    });

    it("rejects nonexistent checkpoints", () => {
        expect(() =>
            recovery.preview("nonexistent")
        ).toThrow("Checkpoint not found");
    });

    it("rejects mismatched checkpoint references", () => {
        failRun();

        runGit(directory, [
            "update-ref",
            `refs/reclaim/checkpoints/${checkpoint.id}`,
            checkpoint.baseCommit
        ]);

        expect(() =>
            recovery.preview(checkpoint.id)
        ).toThrow(
            "Checkpoint reference integrity check failed"
        );
    });

    it("does not modify workspace contents or index", () => {
        failRun();

        const filePath = join(directory, "test.txt");
        const indexPath = join(directory, ".git", "index");

        const beforeFile = readFileSync(filePath);
        const beforeIndex = readFileSync(indexPath);

        const beforeHead = runGit(directory, [
            "rev-parse", "HEAD"
        ]);

        recovery.preview(checkpoint.id);

        expect(readFileSync(filePath))
            .toEqual(beforeFile);

        expect(readFileSync(indexPath))
            .toEqual(beforeIndex);

        expect(runGit(directory, [
            "rev-parse", "HEAD"
        ])).toBe(beforeHead);
    });
});
