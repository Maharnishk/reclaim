import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { runGit } from "../src/core/checkpoint/git.js";
import { workspaceLockPath } from "../src/core/security/workspace-lock.js";
import { openDatabase } from "../src/storage/database.js";

const require = createRequire(import.meta.url);
const tsxCli = require.resolve("tsx/cli");
const runner = join(process.cwd(), "src", "adapters", "grok-build", "hook-runner.ts");

describe("Hook runner security regression", () => {
    let root: string;
    let configPath: string;
    let databasePath: string;

    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-hook-regression-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(root, ".gitignore"), ".reclaim/\n");
        writeFileSync(join(root, "feature.txt"), "original\n");
        runGit(root, ["add", ".gitignore", "feature.txt"]);
        runGit(root, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture"]);
        configPath = join(root, ".reclaim", "grok-config.json");
        databasePath = join(root, ".reclaim", "reclaim.db");
    });

    afterEach(() => {
        if (root) rmSync(root, { recursive: true, force: true });
    });

    function initialize(autoCheckpoint: unknown = false, autoIncludeNewFiles: unknown = []): void {
        mkdirSync(join(root, ".reclaim"));
        writeFileSync(configPath, JSON.stringify({
            workspacePath: root,
            title: "Fixture task",
            description: "Update the fixture",
            autoCheckpoint,
            autoIncludeNewFiles,
            minimumIntervalMs: 0
        }));
        openDatabase(databasePath).close();
    }

    function startEvent() {
        return {
            hookEventName: "session_start",
            hook_event_name: "SessionStart",
            sessionId: "fixture-session",
            workspaceRoot: root,
            timestamp: "2026-12-25T00:00:00.000Z"
        };
    }

    function hook(input: string) {
        const result = spawnSync(process.execPath, [tsxCli, runner, configPath], {
            cwd: root,
            input,
            encoding: "utf8",
            timeout: 30000,
            maxBuffer: 1024 * 1024,
            windowsHide: true
        });
        if (result.error) throw result.error;
        return result;
    }

    function counts() {
        const db = openDatabase(databasePath);
        try {
            return {
                tasks: Number(db.prepare("SELECT COUNT(*) AS count FROM tasks").get()?.count),
                receipts: Number(db.prepare("SELECT COUNT(*) AS count FROM agent_event_receipts").get()?.count),
                checkpoints: Number(db.prepare("SELECT COUNT(*) AS count FROM checkpoints").get()?.count),
                taskStatus: db.prepare("SELECT status FROM tasks").get()?.status
            };
        } finally { db.close(); }
    }

    it("requires prior initialization without creating runtime files", () => {
        const result = hook(JSON.stringify(startEvent()));
        expect(result.status).toBe(1);
        expect(existsSync(join(root, ".reclaim"))).toBe(false);
    }, 40000);

    it("rejects malformed input without recording a task or receipt", () => {
        initialize();
        const result = hook("{");
        expect(result.status).toBe(1);
        expect(counts()).toMatchObject({ tasks: 0, receipts: 0, checkpoints: 0 });
    }, 40000);

    it("requires a boolean automatic checkpoint setting", () => {
        initialize("false");
        const result = hook(JSON.stringify(startEvent()));
        expect(result.status).toBe(1);
        expect(counts()).toMatchObject({ tasks: 0, receipts: 0, checkpoints: 0 });
    }, 40000);

    it("deduplicates live-format start events across subprocesses without echoing extra fields", () => {
        initialize();
        const marker = "RECLAIM_FIXTURE_EXTRA_FIELD";
        const input = JSON.stringify({ ...startEvent(), prompt: marker });
        const first = hook(input);
        const second = hook(input);
        expect(first.status).toBe(0);
        expect(second.status).toBe(0);
        expect(JSON.parse(first.stdout)).toMatchObject({ status: "processed" });
        expect(JSON.parse(second.stdout)).toMatchObject({ status: "duplicate" });
        expect(first.stdout + first.stderr + second.stdout + second.stderr).not.toContain(marker);
        expect(counts()).toMatchObject({ tasks: 1, receipts: 1, checkpoints: 0, taskStatus: "running" });
    }, 70000);

    it("preserves opt-out while recording session termination", () => {
        initialize();
        expect(hook(JSON.stringify(startEvent())).status).toBe(0);
        writeFileSync(join(root, "feature.txt"), "updated\n");
        const end = hook(JSON.stringify({
            ...startEvent(),
            hookEventName: "session_end",
            hook_event_name: "SessionEnd",
            timestamp: "2026-12-25T00:01:00.000Z"
        }));
        expect(end.status).toBe(0);
        expect(JSON.parse(end.stdout)).toMatchObject({ status: "processed", checkpoint: "disabled" });
        expect(counts()).toMatchObject({ tasks: 1, receipts: 2, checkpoints: 0, taskStatus: "interrupted" });
        expect(runGit(root, ["for-each-ref", "refs/reclaim/checkpoints"]).trim()).toBe("");
    }, 70000);
    it("reports checkpoint failure while persisting session termination", () => {
        initialize(true);
        expect(hook(JSON.stringify(startEvent())).status).toBe(0);
        writeFileSync(join(root, "feature.txt"), "updated\n");
        const lock = workspaceLockPath(root);
        mkdirSync(lock);
        const result = hook(JSON.stringify({
            ...startEvent(), hookEventName: "session_end", hook_event_name: "SessionEnd",
            timestamp: "2026-12-25T00:01:00.000Z"
        }));
        expect(result.status).toBe(1);
        expect(JSON.parse(result.stdout)).toMatchObject({ status: "processed", checkpoint: "failed" });
        expect(result.stderr).toContain("requires review");
        expect(counts()).toMatchObject({ tasks: 1, receipts: 3, checkpoints: 0, taskStatus: "interrupted" });
        expect(existsSync(lock)).toBe(true);
    }, 70000);

    it("rejects invalid automatic file selections in project configuration", () => {
        initialize(true, ["../outside.ts"]);
        const result = hook(JSON.stringify(startEvent()));
        expect(result.status).toBe(1);
        expect(counts()).toMatchObject({ tasks: 0, receipts: 0, checkpoints: 0 });
    }, 40000);

    it("uses the configured selection for a new-file-only change across subprocesses", () => {
        initialize(true, ["feature.ts"]);
        expect(hook(JSON.stringify(startEvent())).status).toBe(0);
        writeFileSync(join(root, "feature.ts"), "export const feature = 2;\n");
        writeFileSync(join(root, "other.ts"), "export const other = 3;\n");
        const result = hook(JSON.stringify({
            ...startEvent(), hookEventName: "session_end", hook_event_name: "SessionEnd",
            timestamp: "2026-12-25T00:01:00.000Z", autoIncludeNewFiles: ["other.ts"]
        }));
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout)).toMatchObject({ status: "processed", checkpoint: "captured" });
        const db = openDatabase(databasePath);
        try {
            const commit = db.prepare("SELECT snapshot_commit FROM checkpoints").get()?.snapshot_commit;
            if (typeof commit !== "string") throw new Error("Checkpoint missing");
            const paths = runGit(root, ["ls-tree", "-r", "--name-only", "-z", commit]).split("\0");
            expect(paths).toContain("feature.ts"); expect(paths).not.toContain("other.ts");
        } finally { db.close(); }
    }, 70000);

});
