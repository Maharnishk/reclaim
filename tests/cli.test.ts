
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from "vitest";

import {
    mkdtempSync,
    realpathSync,
    writeFileSync,
    readFileSync,
    existsSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProgram } from
    "../src/cli/program.js";

import { runGit } from
    "../src/core/checkpoint/git.js";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

describe("RECLAIM CLI", () => {
    let directory: string;

    beforeEach(() => {
        directory = realpathSync(
            mkdtempSync(
                join(tmpdir(), "reclaim-cli-")
            )
        );

        runGit(directory, [
            "init", "-b", "main"
        ]);

        runGit(directory, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(directory, ".gitignore"),
            ".reclaim/\n"
        );

        writeFileSync(
            join(directory, "feature.txt"),
            "Original content\n"
        );

        runGit(directory, [
            "add", ".gitignore", "feature.txt"
        ]);

        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);
    });

    afterEach(() => {
        rmSync(directory, {
            recursive: true,
            force: true
        });
    });

    async function execute(args: string[]) {
        let output = "";

        const program = createProgram({
            cwd: directory,

            writeOut: value => {
                output += value;
            }
        });

        await program.parseAsync(args, {
            from: "user"
        });

        return output;
    }

    async function initialize() {
        await execute([
            "init",
            "--title", "Implement feature",
            "--description", "Build feature"
        ]);
    }

    function createTask() {
        const db = openDatabase(
            join(
                directory,
                ".reclaim",
                "reclaim.db"
            )
        );

        try {
            const state = new StateService(db);

            const run = state.startRun(
                "Test feature",
                "Implement feature",
                directory,
                "test-agent"
            );

            state.failRun(
                run.session.id,
                run.attempt.id,
                "Compilation failed"
            );

            return run.task.id;

        } finally {
            db.close();
        }
    }

    it("initializes local configuration and database", async () => {
        await initialize();

        expect(existsSync(join(
            directory,
            ".reclaim",
            "reclaim.db"
        ))).toBe(true);

        const config = JSON.parse(
            readFileSync(join(
                directory,
                ".reclaim",
                "grok-config.json"
            ), "utf8")
        );

        expect(config.autoCheckpoint)
            .toBe(false);
    });

    it("does not overwrite existing configuration", async () => {
        await initialize();

        const path = join(
            directory,
            ".reclaim",
            "grok-config.json"
        );

        const original = readFileSync(path);

        await execute([
            "init",
            "--title", "Different title",
            "--description", "Different description"
        ]);

        expect(readFileSync(path))
            .toEqual(original);
    });

    it("rejects initialization without ignored runtime data", async () => {
        writeFileSync(
            join(directory, ".gitignore"),
            ""
        );

        await expect(
            initialize()
        ).rejects.toThrow(
            "Add .reclaim/ to .gitignore"
        );
    });

    it("reports environment diagnostics", async () => {
        const output = JSON.parse(
            await execute(["doctor"])
        );

        expect(output.nodeVersion)
            .toBe(process.version);

        expect(output.initialized)
            .toBe(false);
    });

    it("requires initialization before listing tasks", async () => {
        await expect(
            execute(["tasks"])
        ).rejects.toThrow(
            "RECLAIM is not initialized"
        );
    });

    it("lists stored tasks", async () => {
        await initialize();

        const taskId = createTask();

        const tasks = JSON.parse(
            await execute(["tasks"])
        );

        expect(tasks).toHaveLength(1);

        expect(tasks[0]).toMatchObject({
            id: taskId,
            status: "failed"
        });
    });

    it("reports task statistics", async () => {
        await initialize();
        createTask();

        const result = JSON.parse(
            await execute(["status"])
        );

        expect(result.totalTasks).toBe(1);
        expect(result.failedTasks).toBe(1);
    });

    it("generates a recovery recommendation", async () => {
        await initialize();

        const taskId = createTask();

        const result = JSON.parse(
            await execute([
                "recommend", taskId
            ])
        );

        expect(result.status)
            .toBe("no-checkpoints");
    });

    it("requires explicit restoration approval", async () => {
        await expect(
            execute([
                "recover",
                "task-1",
                "--checkpoint", "checkpoint-1",
                "--output", directory
            ])
        ).rejects.toThrow(
            "Developer approval required"
        );
    });

    it("requires approval for recovery context", async () => {
        await expect(
            execute([
                "context",
                "task-1",
                "--restoration", "result.json"
            ])
        ).rejects.toThrow(
            "Developer approval required"
        );
    });
});
