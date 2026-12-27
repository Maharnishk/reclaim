import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";
import { MAX_NEW_FILE_BYTES } from "../src/core/checkpoint/new-files.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";
import { createProgram } from "../src/cli/program.js";

describe("Explicit new-file checkpoint capture", () => {
    let root: string;
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-new-files-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(root, ".gitignore"), ".reclaim/\nignored/\n");
        writeFileSync(join(root, "main.ts"), "export const value = 1;\n");
        runGit(root, ["add", "."]);
        runGit(root, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Initial"]);
        mkdirSync(join(root, "src"));
        writeFileSync(join(root, "src", "feature.ts"), "export const feature = 2;\n");
        writeFileSync(join(root, "other.ts"), "export const other = 3;\n");
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    function files(commit: string) {
        return runGit(root, ["ls-tree", "-r", "--name-only", "-z", commit]).split("\0");
    }
    it("preserves tracked-only capture by default", () => {
        const snapshot = createSnapshot(root);
        expect(snapshot.includedNewFiles).toEqual([]);
        expect(files(snapshot.snapshotCommit)).not.toContain("src/feature.ts");
    });
    it("captures exactly selected new source files while preserving the real index and HEAD", () => {
        const index = readFileSync(join(root, ".git", "index"));
        const head = runGit(root, ["rev-parse", "HEAD"]);
        const snapshot = createSnapshot(root, { includeNewFiles: ["src/feature.ts"] });
        expect(files(snapshot.snapshotCommit)).toContain("src/feature.ts");
        expect(files(snapshot.snapshotCommit)).not.toContain("other.ts");
        expect(runGit(root, ["show", `${snapshot.snapshotCommit}:src/feature.ts`])).toBe("export const feature = 2;\n");
        expect(readFileSync(join(root, ".git", "index"))).toEqual(index);
        expect(runGit(root, ["rev-parse", "HEAD"])).toBe(head);
    });
    it("rejects ignored files", () => {
        mkdirSync(join(root, "ignored"));
        writeFileSync(join(root, "ignored", "feature.ts"), "test");
        expect(() => createSnapshot(root, { includeNewFiles: ["ignored/feature.ts"] })).toThrow("untracked and not ignored");
    });
    it("rejects staged additions and already tracked files", () => {
        runGit(root, ["add", "other.ts"]);
        for (const path of ["other.ts", "main.ts"]) {
            expect(() => createSnapshot(root, { includeNewFiles: [path] })).toThrow("untracked and not ignored");
        }
    });
    it("rejects hidden, sensitive-looking, non-source and unsafe paths", () => {
        for (const path of [".env", "api-key.ts", "../outside.ts", "src/*.ts", "node_modules/lib.js", "private.pem", "src\\feature.ts"]) {
            expect(() => createSnapshot(root, { includeNewFiles: [path] })).toThrow("source-file policy");
        }
    });
    it("rejects duplicate selections and oversized new files without publishing a ref", () => {
        expect(() => createSnapshot(root, { includeNewFiles: ["other.ts", "other.ts"] })).toThrow("Duplicate");
        writeFileSync(join(root, "other.ts"), Buffer.alloc(MAX_NEW_FILE_BYTES + 1));
        expect(() => createSnapshot(root, { includeNewFiles: ["other.ts"] })).toThrow("size limit");
        expect(runGit(root, ["for-each-ref", "refs/reclaim/checkpoints"]).trim()).toBe("");
    });
    it("persists explicitly selected paths in the checkpoint event", () => {
        const db = openDatabase(":memory:");
        try {
            const run = new StateService(db).startRun("Test", "Capture source", root, "test-agent");
            const checkpoint = new CheckpointService(db).capture(run.session.id, run.attempt.id, "Selected files", { includeNewFiles: ["src/feature.ts"] });
            expect(files(checkpoint.snapshotCommit)).toContain("src/feature.ts");
            expect(new EventRepository(db).getByAttempt(run.attempt.id).at(-1)?.metadata.includedNewFiles).toEqual(["src/feature.ts"]);
        } finally { db.close(); }
    });
    it("requires CLI approval and accepts explicitly selected files for an active task", async () => {
        let output = "";
        const execute = async (args: string[]) => {
            output = "";
            await createProgram({ cwd: root, writeOut: value => { output += value; } }).parseAsync(args, { from: "user" });
            return output;
        };
        await execute(["init", "--title", "Test", "--description", "Capture source"]);
        const db = openDatabase(join(root, ".reclaim", "reclaim.db"));
        let args: string[];
        try {
            const run = new StateService(db).startRun("Test", "Capture source", root, "test-agent");
            args = ["capture-checkpoint", run.task.id, "--session", run.session.id, "--attempt", run.attempt.id, "--label", "Selected files", "--include-new", "src/feature.ts"];
        } finally { db.close(); }
        await expect(execute(args)).rejects.toThrow("Developer approval required");
        const checkpoint = JSON.parse(await execute([...args, "--approve"]));
        expect(files(checkpoint.snapshotCommit)).toContain("src/feature.ts");
        expect(files(checkpoint.snapshotCommit)).not.toContain("other.ts");
    });
});
