import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { runGit } from "../src/core/checkpoint/git.js";

const require = createRequire(import.meta.url);
const tsxCli = require.resolve("tsx/cli");
const projectRoot = process.cwd();
const cliPath = join(projectRoot, "src", "cli", "index.ts");
const hookPath = join(projectRoot, "src", "adapters", "grok-build", "hook-runner.ts");

function execute(args: string[], cwd: string, input?: string): string {
    const result = spawnSync(process.execPath, args, {
        cwd, input, encoding: "utf8", timeout: 30000,
        maxBuffer: 4 * 1024 * 1024, windowsHide: true
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(`Process failed (${result.status}):\n${result.stderr}\n${result.stdout}`);
    }
    return result.stdout.trim();
}

describe("RECLAIM Executable Integration", () => {
    it("recovers a simulated session while preserving developer changes", () => {
        const directory = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-process-")));
        const repository = join(directory, "repository");
        let recoveredPath: string | undefined;
        try {
            mkdirSync(repository);
            runGit(repository, ["init", "-b", "main"]);
            runGit(repository, ["config", "core.autocrlf", "false"]);
            const featurePath = join(repository, "feature.cjs");
            const originalContent = "module.exports = () => 1;\n";
            const improvedContent = "module.exports = () => 2;\n";
            writeFileSync(join(repository, ".gitignore"), ".reclaim/\n");
            writeFileSync(featurePath, originalContent);
            writeFileSync(join(repository, "feature.test.cjs"), [
                'const test = require("node:test");',
                'const assert = require("node:assert/strict");',
                'const feature = require("./feature.cjs");',
                'test("feature returns 2", () => {',
                '    assert.equal(feature(), 2);',
                '});', ''
            ].join("\n"));
            runGit(repository, ["add", "."]);
            runGit(repository, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Initial fixture"]);
            const originalHead = runGit(repository, ["rev-parse", "HEAD"]).trim();
            function cli(args: string[]) { return execute([tsxCli, cliPath, ...args], repository); }
            const initialization = JSON.parse(cli(["init", "--title", "Improve feature", "--description", "Make feature return 2"]));
            expect(initialization.status).toBe("initialized");
            const configPath = join(repository, ".reclaim", "grok-config.json");
            const config = JSON.parse(readFileSync(configPath, "utf8"));
            config.autoCheckpoint = true;
            config.minimumIntervalMs = 0;
            writeFileSync(configPath, JSON.stringify(config, null, 2));
            const sessionStart = {
                hookEventName: "session_start", hook_event_name: "SessionStart",
                sessionId: randomUUID(), workspaceRoot: repository,
                timestamp: new Date().toISOString()
            };
            function hook(payload: unknown) { return JSON.parse(execute([tsxCli, hookPath, configPath], repository, JSON.stringify(payload))); }
            expect(hook(sessionStart).status).toBe("processed");
            writeFileSync(featurePath, improvedContent);
            const validationStart = performance.now();
            execute(["--test", "feature.test.cjs"], repository);
            const durationMs = Math.round(performance.now() - validationStart);
            const sessionEnd = { ...sessionStart, hookEventName: "session_end", hook_event_name: "SessionEnd", timestamp: new Date().toISOString() };
            expect(hook(sessionEnd)).toMatchObject({ status: "processed", checkpoint: "captured" });
            expect(hook(sessionEnd).status).toBe("duplicate");
            const tasks = JSON.parse(cli(["tasks"]));
            expect(tasks).toHaveLength(1);
            const task = tasks[0];
            expect(task.status).toBe("interrupted");
            const checkpoints = JSON.parse(cli(["checkpoints", task.id]));
            expect(checkpoints).toHaveLength(1);
            const checkpoint = checkpoints[0];
            expect(runGit(repository, ["show", `${checkpoint.snapshotCommit}:feature.cjs`]).trim()).toBe(improvedContent.trim());
            const validation = JSON.parse(cli([
                "record-validation", task.id, "--checkpoint", checkpoint.id,
                "--kind", "test", "--status", "passed", "--passed-tests", "1", "--total-tests", "1",
                "--duration-ms", String(durationMs), "--summary", "Node.js fixture test passed"
            ]));
            expect(validation).toMatchObject({ status: "passed", source: "reported", checkpointId: checkpoint.id });
            expect(JSON.parse(cli(["recommend", task.id])).status).toBe("blocked");

            // Newer developer work must survive isolated recovery.
            const developerContent = "module.exports = () => 3;\n";
            writeFileSync(featurePath, developerContent);
            const developerNote = join(repository, "developer-note.txt");
            writeFileSync(developerNote, "Preserve this untracked file\n");
            const originalStatus = runGit(repository, ["status", "--porcelain"]);
            const originalIndex = readFileSync(join(repository, ".git", "index"));
            const recommendation = JSON.parse(cli(["recommend", task.id, "--allow-dirty"]));
            expect(recommendation.status).toBe("recommended");
            expect(recommendation.selectedCheckpoint.checkpoint.id).toBe(checkpoint.id);
            const restoration = JSON.parse(cli([
                "recover", task.id, "--checkpoint", checkpoint.id,
                "--output", directory, "--allow-dirty", "--approve"
            ]));
            recoveredPath = restoration.recoveryWorkspace;
            if (!recoveredPath) throw new Error("Recovery workspace missing");
            expect(readFileSync(join(recoveredPath, "feature.cjs"), "utf8")).toBe(improvedContent);
            const restorationPath = join(repository, ".reclaim", "restoration.json");
            writeFileSync(restorationPath, JSON.stringify(restoration, null, 2));
            const context = cli(["context", task.id, "--restoration", restorationPath, "--allow-dirty", "--approve"]);
            expect(context).toContain("RECLAIM RECOVERY CONTEXT");
            expect(context).toContain(checkpoint.id);
            execute(["--test", "feature.test.cjs"], recoveredPath);
            expect(readFileSync(featurePath, "utf8")).toBe(developerContent);
            expect(readFileSync(developerNote, "utf8")).toBe("Preserve this untracked file\n");
            expect(readFileSync(join(repository, ".git", "index"))).toEqual(originalIndex);
            expect(runGit(repository, ["rev-parse", "HEAD"]).trim()).toBe(originalHead);
            expect(runGit(repository, ["status", "--porcelain"])).toBe(originalStatus);
        } finally {
            try {
                if (recoveredPath) runGit(repository, ["worktree", "remove", recoveredPath]);
            } finally {
                rmSync(directory, { recursive: true, force: true });
            }
        }
    }, 120000);
});
