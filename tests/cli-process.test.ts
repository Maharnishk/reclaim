
import { describe, it, expect } from "vitest";

import {
    mkdtempSync,
    mkdirSync,
    readFileSync,
    writeFileSync,
    realpathSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";

import { runGit } from
    "../src/core/checkpoint/git.js";

import { openDatabase } from
    "../src/storage/database.js";

import { createValidation } from
    "../src/core/validation/validation.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

const require = createRequire(import.meta.url);

const tsxCli = require.resolve("tsx/cli");

const projectRoot = process.cwd();

const cliPath = join(
    projectRoot, "src", "cli", "index.ts"
);

const hookPath = join(
    projectRoot,
    "src",
    "adapters",
    "grok-build",
    "hook-runner.ts"
);

function execute(
    args: string[],
    cwd: string,
    input?: string
): string {
    const result = spawnSync(
        process.execPath,
        args,
        {
            cwd,
            input,
            encoding: "utf8",
            timeout: 30000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true
        }
    );

    if (result.error) {
        throw result.error;
    }

    if (result.status !== 0) {
        throw new Error(
            `Process failed (${result.status}):\n` +
            result.stderr +
            "\n" +
            result.stdout
        );
    }

    return result.stdout.trim();
}

describe("RECLAIM Executable Integration", () => {

    it("recovers a simulated agent session through real CLI processes", () => {

        const directory = realpathSync(
            mkdtempSync(
                join(tmpdir(), "reclaim-process-")
            )
        );

        const repository = join(
            directory, "repository"
        );

        let recoveredPath: string | undefined;

        try {
            mkdirSync(repository);

            // STEP 1: Initialize disposable repository.

            runGit(repository, [
                "init", "-b", "main"
            ]);

            runGit(repository, [
                "config", "core.autocrlf", "false"
            ]);

            const featurePath = join(
                repository, "feature.cjs"
            );

            const originalContent =
                "module.exports = () => 1;\n";

            const improvedContent =
                "module.exports = () => 2;\n";

            writeFileSync(
                join(repository, ".gitignore"),
                ".reclaim/\n"
            );

            writeFileSync(
                featurePath,
                originalContent
            );

            writeFileSync(
                join(repository, "feature.test.cjs"),
                [
                    'const test = require("node:test");',
                    'const assert = require("node:assert/strict");',
                    'const feature = require("./feature.cjs");',
                    '',
                    'test("feature returns 2", () => {',
                    '    assert.equal(feature(), 2);',
                    '});',
                    ''
                ].join("\n")
            );

            runGit(repository, ["add", "."]);

            runGit(repository, [
                "-c", "user.name=RECLAIM Test",
                "-c", "user.email=test@example.com",
                "-c", "commit.gpgsign=false",
                "commit", "-m", "Initial fixture"
            ]);

            const originalHead = runGit(
                repository,
                ["rev-parse", "HEAD"]
            ).trim();

            // Helper for actual CLI execution.

            function cli(args: string[]) {
                return execute(
                    [tsxCli, cliPath, ...args],
                    repository
                );
            }

            // STEP 2: Initialize RECLAIM.

            const initialization = JSON.parse(cli([
                "init",
                "--title", "Improve feature",
                "--description", "Make feature return 2"
            ]));

            expect(initialization.status)
                .toBe("initialized");

            const configPath = join(
                repository,
                ".reclaim",
                "grok-config.json"
            );

            const databasePath = join(
                repository,
                ".reclaim",
                "reclaim.db"
            );

            const config = JSON.parse(
                readFileSync(configPath, "utf8")
            );

            // Enable capture only for our test fixture.

            config.autoCheckpoint = true;
            config.minimumIntervalMs = 0;

            writeFileSync(
                configPath,
                JSON.stringify(config, null, 2)
            );

            // STEP 3: Simulate an agent session start.

            const externalSessionId = randomUUID();

            const sessionStart = {
                hookEventName: "session_start",
                hook_event_name: "SessionStart",
                sessionId: externalSessionId,
                workspaceRoot: repository,
                timestamp: new Date().toISOString()
            };

            function hook(payload: unknown) {
                return JSON.parse(execute(
                    [tsxCli, hookPath, configPath],
                    repository,
                    JSON.stringify(payload)
                ));
            }

            expect(
                hook(sessionStart).status
            ).toBe("processed");

            // STEP 4: Simulate useful agent progress.

            writeFileSync(
                featurePath,
                improvedContent
            );

            // STEP 5: Execute a real validation test.

            const validationStart =
                performance.now();

            execute(
                ["--test", "feature.test.cjs"],
                repository
            );

            const durationMs = Math.round(
                performance.now() - validationStart
            );

            // STEP 6: End the simulated session.

            const sessionEnd = {
                ...sessionStart,
                hookEventName: "session_end",
                hook_event_name: "SessionEnd",
                timestamp: new Date().toISOString()
            };

            const ended = hook(sessionEnd);

            expect(ended).toMatchObject({
                status: "processed",
                checkpoint: "captured"
            });

            // Verify repeated deliveries are harmless.

            expect(
                hook(sessionEnd).status
            ).toBe("duplicate");

            // STEP 7: Retrieve actual task identifiers.

            const tasks = JSON.parse(
                cli(["tasks"])
            );

            expect(tasks).toHaveLength(1);

            const task = tasks[0];

            expect(task.status)
                .toBe("interrupted");

            const checkpoints = JSON.parse(
                cli(["checkpoints", task.id])
            );

            expect(checkpoints).toHaveLength(1);

            const checkpoint = checkpoints[0];

            // Verify the captured implementation.

            expect(runGit(repository, [
                "show",
                `${checkpoint.snapshotCommit}:feature.cjs`
            ]).trim()).toBe(
                improvedContent.trim()
            );

            // STEP 8: Record the validation evidence.
            // Direct repository access is temporary,
            // until we implement the validation CLI.

            const db = openDatabase(databasePath);

            try {
                new ValidationRepository(db).insert(
                    createValidation({
                        checkpointId: checkpoint.id,
                        kind: "test",
                        status: "passed",
                        passedTests: 1,
                        totalTests: 1,
                        durationMs,
                        summary:
                            "Node.js fixture test passed"
                    })
                );
            } finally {
                db.close();
            }

            // Current policy blocks dirty workspaces.

            const blocked = JSON.parse(
                cli(["recommend", task.id])
            );

            expect(blocked.status)
                .toBe("blocked");

            // STEP 9: Restore the original content.
            // ONLY the disposable test fixture is changed.
            // Never do this to actual developer work.

            writeFileSync(
                featurePath,
                originalContent
            );

            const recommendation = JSON.parse(
                cli(["recommend", task.id])
            );

            expect(recommendation.status)
                .toBe("recommended");

            expect(
                recommendation.selectedCheckpoint
                    .checkpoint.id
            ).toBe(checkpoint.id);

            // STEP 10: Recover through the actual CLI.

            const restoration = JSON.parse(cli([
                "recover",
                task.id,
                "--checkpoint", checkpoint.id,
                "--output", directory,
                "--approve"
            ]));

            recoveredPath =
                restoration.recoveryWorkspace;

            expect(typeof recoveredPath)
                .toBe("string");

            if (!recoveredPath) {
                throw new Error(
                    "Recovery workspace missing"
                );
            }

            expect(readFileSync(
                join(recoveredPath, "feature.cjs"),
                "utf8"
            )).toBe(improvedContent);

            // STEP 11: Generate recovery context.

            const restorationPath = join(
                repository,
                ".reclaim",
                "restoration.json"
            );

            writeFileSync(
                restorationPath,
                JSON.stringify(restoration, null, 2)
            );

            const context = cli([
                "context",
                task.id,
                "--restoration", restorationPath,
                "--approve"
            ]);

            expect(context).toContain(
                "RECLAIM RECOVERY CONTEXT"
            );

            expect(context).toContain(
                checkpoint.id
            );

            // STEP 12: Validate recovered implementation.

            execute(
                ["--test", "feature.test.cjs"],
                recoveredPath
            );

            // Original repository remains unchanged.

            expect(readFileSync(
                featurePath, "utf8"
            )).toBe(originalContent);

            expect(runGit(repository, [
                "rev-parse", "HEAD"
            ]).trim()).toBe(originalHead);

            expect(runGit(repository, [
                "status", "--porcelain"
            ]).trim()).toBe("");

        } finally {
            try {
                if (recoveredPath) {
                    runGit(repository, [
                        "worktree",
                        "remove",
                        recoveredPath
                    ]);
                }
            } finally {
                rmSync(directory, {
                    recursive: true,
                    force: true
                });
            }
        }

    }, 120000);
});
