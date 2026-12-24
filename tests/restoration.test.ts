
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    mkdirSync,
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
import { RestorationService } from "../src/storage/restoration-service.js";

import type { RecoveryPreview } from "../src/types/recovery.js";

describe("Checkpoint Restoration Engine", () => {
    let directory: string;
    let repository: string;
    let db: DatabaseSync;
    let restoration: RestorationService;
    let preview: RecoveryPreview;
    let restoredPath: string | undefined;

    beforeEach(() => {
        restoredPath = undefined;

        directory = mkdtempSync(
            join(tmpdir(), "reclaim-restore-test-")
        );

        repository = join(directory, "repository");
        mkdirSync(repository);

        runGit(repository, ["init", "-b", "main"]);

        runGit(repository, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(repository, "test.txt"),
            "Original content\n"
        );

        runGit(repository, ["add", "test.txt"]);

        runGit(repository, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);

        db = openDatabase(":memory:");

        const state = new StateService(db);

        const run = state.startRun(
            "Test task",
            "Modify test file",
            repository,
            "grok-build"
        );

        writeFileSync(
            join(repository, "test.txt"),
            "Recovered content\n"
        );

        const checkpoint = new CheckpointService(db)
            .capture(
                run.session.id,
                run.attempt.id,
                "Working implementation"
            );

        // Simulate returning to the original state.
        writeFileSync(
            join(repository, "test.txt"),
            "Original content\n"
        );

        state.failRun(
            run.session.id,
            run.attempt.id,
            "Simulated failure"
        );

        preview = new RecoveryService(db)
            .preview(checkpoint.id);

        restoration = new RestorationService(db);
    });

    afterEach(() => {
        try {
            if (restoredPath) {
                runGit(repository, [
                    "worktree",
                    "remove",
                    restoredPath
                ]);
            }
        } finally {
            db.close();

            rmSync(directory, {
                recursive: true,
                force: true
            });
        }
    });

    it("restores a checkpoint without changing original files", () => {
        const indexPath = join(
            repository, ".git", "index"
        );

        const originalIndex = readFileSync(indexPath);

        const originalHead = runGit(repository, [
            "rev-parse", "HEAD"
        ]);

        const result = restoration.restore(
            preview, true, directory
        );

        restoredPath = result.recoveryWorkspace;

        expect(readFileSync(
            join(restoredPath, "test.txt"), "utf8"
        )).toBe("Recovered content\n");

        expect(readFileSync(
            join(repository, "test.txt"), "utf8"
        )).toBe("Original content\n");

        expect(readFileSync(indexPath))
            .toEqual(originalIndex);

        expect(runGit(repository, [
            "rev-parse", "HEAD"
        ])).toBe(originalHead);

        expect(runGit(repository, [
            "branch", "--show-current"
        ]).trim()).toBe("main");

        expect(runGit(restoredPath, [
            "rev-parse", "HEAD"
        ]).trim()).toBe(
            preview.checkpoint.snapshotCommit
        );

        expect(runGit(restoredPath, [
            "branch", "--show-current"
        ]).trim()).toBe("");
    });

    it("rejects restoration without approval", () => {
        expect(() =>
            restoration.restore(
                preview, false, directory
            )
        ).toThrow("Developer approval required");
    });

    it("rejects restoration after workspace changes", () => {
        writeFileSync(
            join(repository, "test.txt"),
            "New developer changes\n"
        );

        expect(() =>
            restoration.restore(
                preview, true, directory
            )
        ).toThrow("WORKSPACE_DIRTY");
    });

    it("rejects a stale recovery preview", () => {
        runGit(repository, [
            "checkout", "-b", "different-branch"
        ]);

        expect(() =>
            restoration.restore(
                preview, true, directory
            )
        ).toThrow("Recovery preview is stale");
    });

    it("rejects destinations inside the original workspace", () => {
        expect(() =>
            restoration.restore(
                preview, true, repository
            )
        ).toThrow(
            "Recovery destination must be outside the original workspace"
        );
    });
});
