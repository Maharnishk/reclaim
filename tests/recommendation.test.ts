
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

import { runGit } from
    "../src/core/checkpoint/git.js";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

import { CheckpointService } from
    "../src/storage/checkpoint-service.js";

import { RecommendationService } from
    "../src/storage/recommendation-service.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

import { createValidation } from
    "../src/core/validation/validation.js";

describe("Unified Recovery Recommendation Engine", () => {
    let directory: string;
    let db: DatabaseSync;
    let state: StateService;
    let checkpoints: CheckpointService;
    let recommendation: RecommendationService;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-recommendation-")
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
        checkpoints = new CheckpointService(db);

        recommendation =
            new RecommendationService(db);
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
            "Implement feature",
            "Build working implementation",
            directory,
            "grok-build"
        );
    }

    function capture(
        run: ReturnType<StateService["startRun"]>,
        label: string,
        passedTests?: number
    ) {
        writeFileSync(
            join(directory, "test.txt"),
            `${label}\n`
        );

        const checkpoint = checkpoints.capture(
            run.session.id,
            run.attempt.id,
            label
        );

        if (passedTests !== undefined) {
            new ValidationRepository(db).insert(
                createValidation({
                    checkpointId: checkpoint.id,
                    kind: "test",

                    status: passedTests === 10
                        ? "passed"
                        : "failed",

                    passedTests,
                    totalTests: 10,
                    durationMs: 100,

                    summary:
                        `${passedTests}/10 tests passed`
                })
            );
        }

        return checkpoint;
    }

    function failRun(
        run: ReturnType<StateService["startRun"]>
    ) {
        state.failRun(
            run.session.id,
            run.attempt.id,
            "Compilation failed"
        );

        // Reset only the temporary test fixture.
        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );
    }

    it("recommends the strongest eligible checkpoint", () => {
        const run = startRun();

        const good = capture(
            run, "Working implementation", 10
        );

        capture(
            run, "Broken implementation", 4
        );

        failRun(run);

        const result = recommendation.recommend(
            run.task.id
        );

        expect(result.status).toBe("recommended");

        expect(
            result.selectedCheckpoint?.checkpoint.id
        ).toBe(good.id);

        expect(result.context?.checkpoint.id)
            .toBe(good.id);

        expect(result.context?.score.totalScore)
            .toBe(50);

        expect(result.requiresApproval).toBe(true);
    });

    it("requires manual review for missing evidence", () => {
        const run = startRun();

        capture(run, "Unvalidated implementation");

        failRun(run);

        const result = recommendation.recommend(
            run.task.id
        );

        expect(result.status).toBe("manual-review");

        expect(result.selectedCheckpoint).toBeNull();
        expect(result.context).toBeNull();
    });

    it("blocks recovery for dirty workspaces", () => {
        const run = startRun();

        capture(run, "Working implementation", 10);

        failRun(run);

        writeFileSync(
            join(directory, "test.txt"),
            "New developer changes\n"
        );

        const result = recommendation.recommend(
            run.task.id
        );

        expect(result.status).toBe("blocked");
        expect(result.selectedCheckpoint).toBeNull();

        expect(
            result.ranking?.candidates[0]
                ?.preview?.blockers
        ).toContain("WORKSPACE_DIRTY");
    });

    it("handles tasks without checkpoints", () => {
        const run = startRun();

        failRun(run);

        const result = recommendation.recommend(
            run.task.id
        );

        expect(result.status).toBe("no-checkpoints");
        expect(result.context).toBeNull();
    });

    it("rejects recovery recommendations for active tasks", () => {
        const run = startRun();

        const result = recommendation.recommend(
            run.task.id
        );

        expect(result.status)
            .toBe("task-not-eligible");

        expect(result.selectedCheckpoint).toBeNull();
        expect(result.ranking).toBeNull();
    });

    it("includes repeated failure warnings", () => {
        const first = startRun();

        capture(first, "Useful implementation", 10);

        failRun(first);

        const retry = state.retryRun(
            first.task.id,
            "grok-build"
        );

        failRun(retry);

        const result = recommendation.recommend(
            first.task.id
        );

        expect(result.status).toBe("recommended");

        expect(
            result.failureReport.repeatedFailures
        ).toHaveLength(1);

        expect(
            result.failureReport.repeatedFailures[0]
                ?.occurrenceCount
        ).toBe(2);

        expect(
            result.warnings.some(
                warning =>
                    warning.includes("Repeated failure")
            )
        ).toBe(true);
    });
});
