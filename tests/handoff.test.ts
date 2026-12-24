
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from "vitest";

import {
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    realpathSync,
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

import { CheckpointService } from
    "../src/storage/checkpoint-service.js";

import { RecoveryService } from
    "../src/storage/recovery-service.js";

import {
    RestorationService,
    type RestorationResult
} from "../src/storage/restoration-service.js";

import {
    HandoffService,
    formatRecoveryHandoff
} from "../src/storage/handoff-service.js";

import { createValidation } from
    "../src/core/validation/validation.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

describe("Recovery Context Handoff", () => {

    let directory: string;
    let repository: string;
    let db: DatabaseSync;

    let taskId: string;
    let baseCommit: string;

    let restoration: RestorationResult | undefined;
    let handoff: HandoffService;

    beforeEach(() => {
        restoration = undefined;

        directory = realpathSync(
            mkdtempSync(
                join(tmpdir(), "reclaim-handoff-")
            )
        );

        repository = join(directory, "repository");

        mkdirSync(repository);

        runGit(repository, ["init", "-b", "main"]);

        runGit(repository, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(repository, "feature.txt"),
            "Original content\n"
        );

        runGit(repository, [
            "add", "feature.txt"
        ]);

        runGit(repository, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);

        baseCommit = runGit(repository, [
            "rev-parse", "HEAD"
        ]).trim();

        db = openDatabase(":memory:");

        const state = new StateService(db);

        const run = state.startRun(
            "Implement feature",
            "Build a working implementation",
            repository,
            "grok-build"
        );

        taskId = run.task.id;

        writeFileSync(
            join(repository, "feature.txt"),
            "Recovered implementation\n"
        );

        const checkpoint =
            new CheckpointService(db).capture(
                run.session.id,
                run.attempt.id,
                "Working implementation"
            );

        new ValidationRepository(db).insert(
            createValidation({
                checkpointId: checkpoint.id,
                kind: "test",
                status: "passed",
                passedTests: 10,
                totalTests: 10,
                durationMs: 100,
                summary: "All tests passed"
            })
        );

        state.failRun(
            run.session.id,
            run.attempt.id,
            "Compilation failed: PRIVATE_TEST_VALUE"
        );

        // Reset only the temporary test fixture.
        writeFileSync(
            join(repository, "feature.txt"),
            "Original content\n"
        );

        const preview =
            new RecoveryService(db).preview(
                checkpoint.id
            );

        restoration =
            new RestorationService(db).restore(
                preview,
                true,
                directory
            );

        handoff = new HandoffService(db);
    }, 30000);

    afterEach(() => {
        try {
            if (restoration) {
                // Remove only our disposable test worktree.
                runGit(repository, [
                    "worktree",
                    "remove",
                    "--force",
                    restoration.recoveryWorkspace
                ]);
            }
        } finally {
            try {
                db?.close();
            } finally {
                rmSync(directory, {
                    recursive: true,
                    force: true
                });
            }
        }
    });

    function restored(): RestorationResult {
        if (!restoration) {
            throw new Error(
                "Test restoration unavailable"
            );
        }

        return restoration;
    }

    it("generates a verified recovery handoff", () => {
        const result = handoff.generate(
            taskId, restored(), true
        );

        expect(result.schemaVersion).toBe(1);
        expect(result.taskId).toBe(taskId);

        expect(result.checkpointId)
            .toBe(restored().checkpointId);

        expect(result.snapshotCommit)
            .toBe(restored().snapshotCommit);

        expect(result.context.score.totalScore)
            .toBe(50);

        expect(result.requiresReview).toBe(true);

        expect(readFileSync(
            join(repository, "feature.txt"),
            "utf8"
        )).toBe("Original content\n");

        expect(readFileSync(
            join(
                restored().recoveryWorkspace,
                "feature.txt"
            ),
            "utf8"
        )).toBe("Recovered implementation\n");
    });

    it("requires developer approval", () => {
        expect(() =>
            handoff.generate(
                taskId, restored(), false
            )
        ).toThrow(
            "Developer approval required"
        );
    });

    it("rejects mismatched checkpoint identities", () => {
        expect(() =>
            handoff.generate(
                taskId,
                {
                    ...restored(),
                    checkpointId: "different-checkpoint"
                },
                true
            )
        ).toThrow(
            "Restoration does not match recommended checkpoint"
        );
    });

    it("rejects modified recovery workspaces", () => {
        writeFileSync(
            join(
                restored().recoveryWorkspace,
                "feature.txt"
            ),
            "Unexpected changes\n"
        );

        expect(() =>
            handoff.generate(
                taskId, restored(), true
            )
        ).toThrow(
            "Recovery workspace contains uncommitted changes"
        );
    });

    it("rejects a changed recovery commit", () => {
        runGit(
            restored().recoveryWorkspace,
            ["checkout", "--detach", baseCommit]
        );

        expect(() =>
            handoff.generate(
                taskId, restored(), true
            )
        ).toThrow(
            "Recovery workspace commit mismatch"
        );
    });

    it("rejects the original workspace as a recovery destination", () => {
        expect(() =>
            handoff.generate(
                taskId,
                {
                    ...restored(),
                    recoveryWorkspace: repository
                },
                true
            )
        ).toThrow(
            "Recovery workspace must be separate"
        );
    });

    it("rejects recovery when the current recommendation becomes blocked", () => {
        writeFileSync(
            join(repository, "feature.txt"),
            "New developer changes\n"
        );

        expect(() =>
            handoff.generate(
                taskId, restored(), true
            )
        ).toThrow(
            "No eligible recovery recommendation"
        );
    });

    it("formats context without exposing raw failure messages", () => {
        const result = handoff.generate(
            taskId, restored(), true
        );

        const output =
            formatRecoveryHandoff(result);

        expect(output).toContain(
            "RECLAIM RECOVERY CONTEXT"
        );

        expect(output).toContain(
            "Working implementation"
        );

        expect(output).toContain(
            "not independently verified"
        );

        expect(output).not.toContain(
            "PRIVATE_TEST_VALUE"
        );

        expect(output).not.toContain(
            JSON.stringify(
                result.recoveryWorkspace
            )
        );
    });
});
