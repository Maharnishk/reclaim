
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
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

import { GrokHookService } from
    "../src/adapters/grok-build/hook-service.js";

describe("Grok Automatic Checkpoint Integration", () => {
    let directory: string;
    let db: DatabaseSync;

    beforeEach(() => {
        directory = realpathSync(
            mkdtempSync(
                join(tmpdir(), "reclaim-grok-hook-")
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

    function createService(
        autoCheckpoint = false
    ) {
        return new GrokHookService(db, {
            workspacePath: directory,
            title: "Implement feature",
            description: "Build a working implementation",
            autoCheckpoint,
            minimumIntervalMs: 0
        });
    }

    function startEvent() {
        return {
            hookEventName: "session_start",
            hook_event_name: "SessionStart",
            sessionId: "grok-session-001",
            workspaceRoot: directory,
            timestamp: "2026-12-25T00:00:00Z"
        };
    }

    function endEvent() {
        return {
            ...startEvent(),
            hookEventName: "session_end",
            hook_event_name: "SessionEnd",
            timestamp: "2026-12-25T00:05:00Z"
        };
    }

    function modifyFile() {
        writeFileSync(
            join(directory, "feature.txt"),
            "Improved implementation\n"
        );
    }

    function checkpointCount() {
        return Number(
            db.prepare(`
                SELECT COUNT(*) AS count
                FROM checkpoints
            `).get()?.count
        );
    }

    it("captures progress before session termination", () => {
        const service = createService(true);

        service.process(startEvent());

        modifyFile();

        const result = service.process(endEvent());

        expect(result).toMatchObject({
            status: "handled",
            checkpoint: "captured"
        });

        expect(checkpointCount()).toBe(1);

        const task = db.prepare(`
            SELECT status FROM tasks
        `).get();

        expect(task?.status).toBe("interrupted");
    });

    it("does not capture without developer opt-in", () => {
        const service = createService(false);

        service.process(startEvent());
        modifyFile();

        expect(
            service.process(endEvent())
        ).toMatchObject({
            checkpoint: "disabled"
        });

        expect(checkpointCount()).toBe(0);
    });

    it("skips unchanged workspaces", () => {
        const service = createService(true);

        service.process(startEvent());

        expect(
            service.process(endEvent())
        ).toMatchObject({
            checkpoint: "no-changes"
        });

        expect(checkpointCount()).toBe(0);
    });

    it("does not duplicate automatic checkpoints", () => {
        const service = createService(true);

        service.process(startEvent());
        modifyFile();

        service.process(endEvent());

        const repeated = service.process(endEvent());

        expect(repeated).toMatchObject({
            ingestion: {
                status: "duplicate"
            }
        });

        expect(checkpointCount()).toBe(1);
    });

    it("does not checkpoint staged changes", () => {
        const service = createService(true);

        service.process(startEvent());

        modifyFile();

        runGit(directory, [
            "add", "feature.txt"
        ]);

        expect(
            service.process(endEvent())
        ).toMatchObject({
            checkpoint: "staged-changes"
        });

        expect(checkpointCount()).toBe(0);
    });

    it("ignores unsupported intermediate hooks", () => {
        const service = createService(true);

        const result = service.process({
            ...startEvent(),
            hookEventName: "post_tool_use",
            hook_event_name: "PostToolUse"
        });

        expect(result.status).toBe("ignored");
        expect(checkpointCount()).toBe(0);
    });
});
