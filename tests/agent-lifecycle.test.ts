
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    rmSync,
    realpathSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import type { DatabaseSync } from "node:sqlite";

import { runGit } from
    "../src/core/checkpoint/git.js";

import { openDatabase } from
    "../src/storage/database.js";

import { AgentLifecycleService } from
    "../src/storage/agent-lifecycle-service.js";

import { TaskRepository } from
    "../src/storage/repositories/task-repository.js";

import { SessionRepository } from
    "../src/storage/repositories/session-repository.js";

import { AttemptRepository } from
    "../src/storage/repositories/attempt-repository.js";

import { CheckpointRepository } from
    "../src/storage/repositories/checkpoint-repository.js";

describe("Agent Lifecycle Integration", () => {
    let directory: string;
    let db: DatabaseSync;
    let lifecycle: AgentLifecycleService;

    const envelope = {
        agent: "test-agent",
        externalSessionId: "external-session-1",
        occurredAt: "2026-12-25T00:00:00.000Z"
    };

    beforeEach(() => {
        directory = realpathSync(
            mkdtempSync(
                join(tmpdir(), "reclaim-agent-")
            )
        );

        runGit(directory, ["init", "-b", "main"]);

        runGit(directory, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(directory, "feature.txt"),
            "Original content\n"
        );

        runGit(directory, [
            "add", "feature.txt"
        ]);

        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);

        db = openDatabase(":memory:");

        lifecycle = new AgentLifecycleService(
            db,
            "test-agent",
            directory
        );
    });

    afterEach(() => {
        db.close();

        rmSync(directory, {
            recursive: true,
            force: true
        });
    });

    function startEvent() {
        return {
            ...envelope,
            eventId: "start-1",
            type: "run.started",
            workspacePath: directory,
            title: "Implement feature",
            description: "Build working implementation"
        };
    }

    function start() {
        return lifecycle.process(startEvent());
    }

    function checkpointEvent() {
        return {
            ...envelope,
            eventId: "checkpoint-1",
            type: "checkpoint.requested",
            label: "Working implementation"
        };
    }

    function finishEvent(
        outcome: string
    ) {
        return {
            ...envelope,
            eventId: "finish-1",
            type: "run.finished",
            outcome
        };
    }

    it("starts an execution and persists its external session ID", () => {
        const result = start();

        expect(result.status).toBe("started");

        expect(
            new TaskRepository(db)
                .findById(result.taskId)?.status
        ).toBe("running");

        expect(
            new SessionRepository(db)
                .findById(result.sessionId)
                ?.externalSessionId
        ).toBe("external-session-1");

        // A new service instance can resolve
        // the previously stored session.
        const reopenedService =
            new AgentLifecycleService(
                db,
                "test-agent",
                directory
            );

        const finished = reopenedService.process(
            finishEvent("completed")
        );

        expect(finished.status).toBe("finished");

        expect(
            new TaskRepository(db)
                .findById(result.taskId)?.status
        ).toBe("completed");
    });

    it("rejects unauthorized workspaces", () => {
        expect(() =>
            lifecycle.process({
                ...startEvent(),
                workspacePath: dirname(directory)
            })
        ).toThrow("Workspace is not authorized");
    });

    it("rejects unauthorized agent identifiers", () => {
        expect(() =>
            lifecycle.process({
                ...startEvent(),
                agent: "unexpected-agent"
            })
        ).toThrow("Agent is not authorized");
    });

    it("rejects duplicate external sessions", () => {
        start();

        expect(() =>
            lifecycle.process({
                ...startEvent(),
                eventId: "start-2"
            })
        ).toThrow(
            "External session already exists"
        );
    });

    it("rejects events for unknown sessions", () => {
        expect(() =>
            lifecycle.process(
                finishEvent("completed")
            )
        ).toThrow(
            "External session not found"
        );
    });

    it("requires approval before checkpoint capture", () => {
        const run = start();

        expect(() =>
            lifecycle.process(checkpointEvent())
        ).toThrow(
            "Checkpoint requires developer approval"
        );

        expect(
            new CheckpointRepository(db)
                .findByAttempt(run.attemptId)
        ).toHaveLength(0);
    });

    it("captures an approved checkpoint", () => {
        const run = start();

        writeFileSync(
            join(directory, "feature.txt"),
            "Improved implementation\n"
        );

        const result = lifecycle.process(
            checkpointEvent(),
            { approveCheckpoint: true }
        );

        expect(result.status)
            .toBe("checkpoint-created");

        if (result.status !== "checkpoint-created") {
            throw new Error("Expected checkpoint result");
        }

        const checkpoint =
            new CheckpointRepository(db)
                .findById(result.checkpointId);

        expect(checkpoint?.attemptId)
            .toBe(run.attemptId);
    });

    it("records unsuccessful execution outcomes", () => {
        const run = start();

        lifecycle.process({
            ...finishEvent("failed"),
            failureReason: "Compilation failed"
        });

        const attempt = new AttemptRepository(db)
            .findById(run.attemptId);

        expect(attempt?.status).toBe("failed");

        expect(attempt?.failureReason)
            .toBe("Compilation failed");

        expect(
            new TaskRepository(db)
                .findById(run.taskId)?.status
        ).toBe("failed");
    });

    it("rejects checkpoint requests after execution finishes", () => {
        start();

        lifecycle.process(
            finishEvent("completed")
        );

        expect(() =>
            lifecycle.process(
                checkpointEvent(),
                { approveCheckpoint: true }
            )
        ).toThrow(
            "Agent session is not active"
        );
    });

    it.each([
        "interrupted",
        "cancelled"
    ])("records %s execution outcomes", outcome => {
        const run = start();

        lifecycle.process(
            finishEvent(outcome)
        );

        expect(
            new TaskRepository(db)
                .findById(run.taskId)?.status
        ).toBe(outcome);

        expect(
            new AttemptRepository(db)
                .findById(run.attemptId)?.status
        ).toBe(outcome);
    });
});
