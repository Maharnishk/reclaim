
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

import { RankingService } from
    "../src/storage/ranking-service.js";

import { createValidation } from
    "../src/core/validation/validation.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

describe("Intelligent Checkpoint Ranking", () => {
    let directory: string;
    let db: DatabaseSync;
    let state: StateService;
    let checkpoints: CheckpointService;
    let validations: ValidationRepository;
    let ranking: RankingService;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-ranking-")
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
        validations = new ValidationRepository(db);
        ranking = new RankingService(db);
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
            "Test implementation",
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
            validations.insert(createValidation({
                checkpointId: checkpoint.id,
                kind: "test",
                status: passedTests === 10
                    ? "passed"
                    : "failed",
                passedTests,
                totalTests: 10,
                durationMs: 100,
                summary: `${passedTests}/10 tests passed`
            }));
        }

        return checkpoint;
    }

    function failRun(
        run: ReturnType<StateService["startRun"]>
    ) {
        state.failRun(
            run.session.id,
            run.attempt.id,
            "Simulated failure"
        );

        // Reset only the temporary test fixture.
        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );
    }

    it("ranks stronger evidence above newer checkpoints", () => {
        const run = startRun();

        const good = capture(run, "Working version", 10);
        const bad = capture(run, "Broken version", 4);

        failRun(run);

        const report = ranking.rankTask(run.task.id);

        expect(report.totalCheckpoints).toBe(2);

        expect(
            report.candidates.map(c => c.checkpoint.id)
        ).toEqual([good.id, bad.id]);

        expect(report.candidates[0]?.rank).toBe(1);
        expect(report.candidates[0]?.score.totalScore)
            .toBe(50);
    });

    it("does not recommend checkpoints without evidence", () => {
        const run = startRun();

        capture(run, "Unvalidated implementation");

        failRun(run);

        const report = ranking.rankTask(run.task.id);

        expect(report.recommendableCheckpoints).toBe(0);

        expect(report.candidates[0]?.recommendable)
            .toBe(false);

        expect(report.candidates[0]?.preview?.eligible)
            .toBe(true);
    });

    it("blocks recommendations for dirty workspaces", () => {
        const run = startRun();

        capture(run, "Working implementation", 10);

        failRun(run);

        writeFileSync(
            join(directory, "test.txt"),
            "Developer changes\n"
        );

        const report = ranking.rankTask(run.task.id);

        expect(report.recommendableCheckpoints).toBe(0);

        expect(
            report.candidates[0]?.preview?.blockers
        ).toContain("WORKSPACE_DIRTY");
    });

    it("ranks unavailable checkpoints below valid candidates", () => {
        const run = startRun();

        const unavailable = capture(
            run, "Unavailable checkpoint", 10
        );

        const valid = capture(
            run, "Available checkpoint", 8
        );

        failRun(run);

        runGit(directory, [
            "update-ref",
            "-d",
            `refs/reclaim/checkpoints/${unavailable.id}`
        ]);

        const report = ranking.rankTask(run.task.id);

        expect(
            report.candidates[0]?.checkpoint.id
        ).toBe(valid.id);

        expect(
            report.candidates[1]?.checkpoint.id
        ).toBe(unavailable.id);

        expect(report.candidates[1]?.preview)
            .toBeNull();

        expect(report.candidates[1]?.recommendable)
            .toBe(false);
    });

    it("uses recency when validation scores are equal", () => {
        const run = startRun();

        const older = capture(run, "Older version", 10);
        const newer = capture(run, "Newer version", 10);

        failRun(run);

        // Fixed timestamps make the test deterministic.
        const update = db.prepare(`
            UPDATE checkpoints
            SET created_at = ?
            WHERE id = ?
        `);

        update.run(
            "2026-01-01T00:00:00.000Z",
            older.id
        );

        update.run(
            "2026-01-02T00:00:00.000Z",
            newer.id
        );

        const report = ranking.rankTask(run.task.id);

        expect(
            report.candidates[0]?.checkpoint.id
        ).toBe(newer.id);
    });

    it("ranks checkpoints across multiple sessions", () => {
        const first = startRun();

        const good = capture(
            first, "First session implementation", 10
        );

        failRun(first);

        const second = state.retryRun(
            first.task.id,
            "grok-build"
        );

        capture(second, "Second session implementation", 3);

        failRun(second);

        const report = ranking.rankTask(first.task.id);

        expect(report.totalCheckpoints).toBe(2);

        expect(
            report.candidates[0]?.checkpoint.id
        ).toBe(good.id);
    });

    it("rejects nonexistent tasks", () => {
        expect(() =>
            ranking.rankTask("nonexistent-task")
        ).toThrow("Task not found");
    });
});
