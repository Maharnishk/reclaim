
import { describe, it, expect } from "vitest";

import {
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecoveryService } from "../src/storage/recovery-service.js";
import { RestorationService } from "../src/storage/restoration-service.js";

import { createValidation } from "../src/core/validation/validation.js";
import { ValidationRepository } from "../src/storage/repositories/validation-repository.js";
import { CheckpointRepository } from "../src/storage/repositories/checkpoint-repository.js";
import { TaskRepository } from "../src/storage/repositories/task-repository.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";

describe("RECLAIM End-to-End Recovery", () => {
    it("recovers useful progress after agent failure and restart", () => {

        const directory = mkdtempSync(
            join(tmpdir(), "reclaim-e2e-")
        );

        const repository = join(directory, "repository");
        const databasePath = join(directory, "reclaim.db");

        let restoredPath: string | undefined;

        try {
            mkdirSync(repository);

            // STEP 1: Initialize a test Git repository.

            runGit(repository, ["init", "-b", "main"]);

            runGit(repository, [
                "config", "core.autocrlf", "false"
            ]);

            const filePath = join(repository, "feature.txt");

            writeFileSync(filePath, "Original content\n");

            runGit(repository, ["add", "feature.txt"]);

            runGit(repository, [
                "-c", "user.name=RECLAIM Test",
                "-c", "user.email=test@example.com",
                "-c", "commit.gpgsign=false",
                "commit", "-m", "Initial commit"
            ]);

            const originalHead = runGit(repository, [
                "rev-parse", "HEAD"
            ]).trim();

            // STEP 2: Start an agent execution.

            const firstDb = openDatabase(databasePath);

            const saved = (() => {
                try {
                    const state = new StateService(firstDb);

                    const checkpoints =
                        new CheckpointService(firstDb);

                    const validations =
                        new ValidationRepository(firstDb);

                    const run = state.startRun(
                        "Implement feature",
                        "Build a working feature",
                        repository,
                        "grok-build"
                    );

                    // STEP 3: Capture useful progress.

                    writeFileSync(
                        filePath,
                        "Working implementation\n"
                    );

                    const goodCheckpoint =
                        checkpoints.capture(
                            run.session.id,
                            run.attempt.id,
                            "Working implementation"
                        );

                    validations.insert(createValidation({
                        checkpointId: goodCheckpoint.id,
                        kind: "test",
                        status: "passed",
                        passedTests: 10,
                        totalTests: 10,
                        durationMs: 150,
                        summary: "All tests passed"
                    }));

                    // STEP 4: Simulate a regression.

                    writeFileSync(
                        filePath,
                        "Broken implementation\n"
                    );

                    const badCheckpoint =
                        checkpoints.capture(
                            run.session.id,
                            run.attempt.id,
                            "Broken implementation"
                        );

                    validations.insert(createValidation({
                        checkpointId: badCheckpoint.id,
                        kind: "test",
                        status: "failed",
                        passedTests: 4,
                        totalTests: 10,
                        durationMs: 170,
                        summary: "Six tests failed"
                    }));

                    // STEP 5: Record agent failure.

                    state.failRun(
                        run.session.id,
                        run.attempt.id,
                        "Implementation introduced regressions"
                    );

                    return {
                        run,
                        goodCheckpoint,
                        badCheckpoint
                    };

                } finally {
                    firstDb.close();
                }
            })();

            // STEP 6: Simulate a clean original workspace.
            // This modifies only the temporary test fixture.

            writeFileSync(filePath, "Original content\n");

            const originalIndex = readFileSync(
                join(repository, ".git", "index")
            );

            // STEP 7: Reopen the persistent database.

            const reopenedDb = openDatabase(databasePath);

            try {
                const tasks = new TaskRepository(reopenedDb);

                const checkpoints =
                    new CheckpointRepository(reopenedDb);

                const validations =
                    new ValidationRepository(reopenedDb);

                const events =
                    new EventRepository(reopenedDb);

                expect(
                    tasks.findById(saved.run.task.id)?.status
                ).toBe("failed");

                expect(
                    checkpoints.findByAttempt(
                        saved.run.attempt.id
                    )
                ).toHaveLength(2);

                expect(
                    validations.findByCheckpoint(
                        saved.goodCheckpoint.id
                    )[0]?.status
                ).toBe("passed");

                expect(
                    validations.findByCheckpoint(
                        saved.badCheckpoint.id
                    )[0]?.status
                ).toBe("failed");

                expect(
                    events.getBySession(
                        saved.run.session.id
                    ).map(event => event.type)
                ).toEqual([
                    "session.started",
                    "attempt.started",
                    "checkpoint.created",
                    "checkpoint.created",
                    "attempt.failed",
                    "session.ended"
                ]);

                // STEP 8: Preview the selected checkpoint.

                const recovery =
                    new RecoveryService(reopenedDb);

                const preview = recovery.preview(
                    saved.goodCheckpoint.id
                );

                expect(preview.eligible).toBe(true);
                expect(preview.requiresApproval).toBe(true);
                expect(preview.blockers).toEqual([]);

                expect(
                    preview.comparison.filesChanged
                ).toBe(1);

                // STEP 9: Approve isolated restoration.

                const restoration =
                    new RestorationService(reopenedDb);

                const result = restoration.restore(
                    preview,
                    true,
                    directory
                );

                restoredPath = result.recoveryWorkspace;

                // STEP 10: Verify recovered progress.

                expect(readFileSync(
                    join(restoredPath, "feature.txt"),
                    "utf8"
                )).toBe("Working implementation\n");

                expect(
                    result.snapshotCommit
                ).toBe(saved.goodCheckpoint.snapshotCommit);

                // STEP 11: Protect the original workspace.

                expect(readFileSync(
                    filePath,
                    "utf8"
                )).toBe("Original content\n");

                expect(readFileSync(
                    join(repository, ".git", "index")
                )).toEqual(originalIndex);

                expect(runGit(repository, [
                    "rev-parse", "HEAD"
                ]).trim()).toBe(originalHead);

                expect(runGit(repository, [
                    "branch", "--show-current"
                ]).trim()).toBe("main");

                expect(runGit(restoredPath, [
                    "rev-parse", "HEAD"
                ]).trim()).toBe(
                    saved.goodCheckpoint.snapshotCommit
                );

            } finally {
                reopenedDb.close();
            }

        } finally {
            try {
                if (restoredPath) {
                    runGit(repository, [
                        "worktree",
                        "remove",
                        restoredPath
                    ]);
                }
            } finally {
                rmSync(directory, {
                    recursive: true,
                    force: true
                });
            }
        }

    }, 30000);
});
