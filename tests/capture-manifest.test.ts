import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";
import { createCaptureManifest } from "../src/core/checkpoint/capture-manifest.js";
import { validateNewFileSelection } from "../src/core/checkpoint/new-files.js";
import { openDatabase } from "../src/storage/database.js";
import { GrokHookService } from "../src/adapters/grok-build/hook-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";
import { StateService } from "../src/storage/state-service.js";
import { createProgram } from "../src/cli/program.js";
import type { DatabaseSync } from "node:sqlite";

describe("Automatic new-file coverage and capture manifests", () => {
    let root: string;
    let db: DatabaseSync;
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-capture-manifest-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(root, ".gitignore"), ".reclaim/\nignored/\n");
        writeFileSync(join(root, "main.ts"), "export const value = 1;\n");
        writeFileSync(join(root, "remove.ts"), "export const old = 1;\n");
        runGit(root, ["add", "."]);
        runGit(root, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Initial"]);
        mkdirSync(join(root, ".reclaim"));
        db = openDatabase(join(root, ".reclaim", "reclaim.db"));
    });
    afterEach(() => { try { db?.close(); } finally { rmSync(root, { recursive: true, force: true }); } });

    function startEvent() {
        return { hookEventName: "session_start", hook_event_name: "SessionStart",
            sessionId: "manifest-session", workspaceRoot: root, timestamp: "2026-12-25T00:00:00Z" };
    }
    function endEvent() {
        return { ...startEvent(), hookEventName: "session_end", hook_event_name: "SessionEnd",
            timestamp: "2026-12-25T00:05:00Z" };
    }
    function hook(files: string[] = [], enabled = true) {
        return new GrokHookService(db, { workspacePath: root, title: "Fixture", description: "Capture source",
            autoCheckpoint: enabled, autoIncludeNewFiles: files, minimumIntervalMs: 0 });
    }
    function start(service: GrokHookService) {
        const result = service.process(startEvent());
        if (result.status !== "handled" || result.ingestion.status !== "processed") throw new Error("Missing session");
        return result.ingestion.result;
    }
    function checkpointCount() { return Number(db.prepare("SELECT COUNT(*) AS count FROM checkpoints").get()?.count); }
    function refs() { return runGit(root, ["for-each-ref", "--format=%(refname)", "refs/reclaim/checkpoints"]).trim(); }
    function newFile(name = "feature.ts", value = "export const feature = 2;\n") { writeFileSync(join(root, name), value); }
    function storedManifest(attemptId: string) {
        return new EventRepository(db).getByAttempt(attemptId).find(event => event.type === "checkpoint.created")?.metadata.captureManifest;
    }

    it("describes actual added, modified and deleted paths in a snapshot", () => {
        newFile();
        newFile("main.ts", "export const value = 2;\n");
        rmSync(join(root, "remove.ts"));
        const snapshot = createSnapshot(root, { includeNewFiles: ["feature.ts"] });
        expect(snapshot.manifest).toMatchObject({ schemaVersion: 1, coverage: "tracked-and-selected-new", includedNewFiles: ["feature.ts"],
            totalChangedPaths: 3, omittedChangedPaths: 0, changes: [
                { path: "feature.ts", status: "added" }, { path: "main.ts", status: "modified" }, { path: "remove.ts", status: "deleted" }
            ] });
        expect(snapshot.manifest.tree).toBe(runGit(root, ["rev-parse", `${snapshot.snapshotCommit}^{tree}`]).trim());
    });
    it("captures a new-file-only change, excluding unselected files and preserving HEAD and index", () => {
        const service = hook(["feature.ts"]);
        const run = start(service);
        newFile(); newFile("other.ts");
        const index = readFileSync(join(root, ".git", "index"));
        const head = runGit(root, ["rev-parse", "HEAD"]);
        expect(service.process(endEvent())).toMatchObject({ checkpoint: "captured" });
        expect(checkpointCount()).toBe(1);
        const commit = db.prepare("SELECT snapshot_commit FROM checkpoints").get()?.snapshot_commit as string;
        const paths = runGit(root, ["ls-tree", "-r", "--name-only", "-z", commit]).split("\0");
        expect(paths).toContain("feature.ts"); expect(paths).not.toContain("other.ts");
        expect(storedManifest(run.attemptId)).toMatchObject({ origin: "automatic", includedNewFiles: ["feature.ts"], totalChangedPaths: 1 });
        expect(readFileSync(join(root, ".git", "index"))).toEqual(index);
        expect(runGit(root, ["rev-parse", "HEAD"])).toBe(head);
        expect(service.process(endEvent())).toMatchObject({ ingestion: { status: "duplicate" } });
        expect(checkpointCount()).toBe(1);
    });
    it("does not trust new-file selections from the raw hook payload", () => {
        const service = hook(); start(service); newFile();
        expect(service.process({ ...endEvent(), autoIncludeNewFiles: ["feature.ts"] })).toMatchObject({ checkpoint: "no-changes" });
        expect(checkpointCount()).toBe(0);
    });
    it("skips an identical candidate tree after an explicit checkpoint", () => {
        const service = hook(["feature.ts"]); const run = start(service); newFile();
        new CheckpointService(db).capture(run.sessionId, run.attemptId, "Manual", { includeNewFiles: ["feature.ts"] });
        const before = refs();
        expect(service.process(endEvent())).toMatchObject({ checkpoint: "no-changes" });
        expect(checkpointCount()).toBe(1); expect(refs()).toBe(before);
        expect(db.prepare("SELECT status FROM agent_event_receipts WHERE event_type = 'checkpoint.requested'").get()?.status).toBe("applied");
    });
    it("captures a changed selected file after an explicit checkpoint", () => {
        const service = hook(["feature.ts"]); const run = start(service); newFile();
        new CheckpointService(db).capture(run.sessionId, run.attemptId, "Manual", { includeNewFiles: ["feature.ts"] });
        newFile("feature.ts", "export const feature = 3;\n");
        expect(service.process(endEvent())).toMatchObject({ checkpoint: "captured" });
        expect(checkpointCount()).toBe(2);
    });
    it("keeps the tracked-only default when a previous explicit checkpoint contains new files", () => {
        const service = hook(); const run = start(service); newFile();
        new CheckpointService(db).capture(run.sessionId, run.attemptId, "Manual", { includeNewFiles: ["feature.ts"] });
        expect(service.process(endEvent())).toMatchObject({ checkpoint: "no-changes" });
        expect(checkpointCount()).toBe(1);
    });
    it("fails closed for unavailable selected files but records termination", () => {
        const service = hook(["missing.ts"]); start(service);
        expect(service.process(endEvent())).toMatchObject({ checkpoint: "failed" });
        expect(checkpointCount()).toBe(0); expect(refs()).toBe("");
        expect(db.prepare("SELECT status FROM tasks").get()?.status).toBe("interrupted");
        expect(db.prepare("SELECT type FROM events WHERE type = 'checkpoint.failed'").get()?.type).toBe("checkpoint.failed");
    });
    it("preserves opt-out and rejects invalid configuration names before reading files", () => {
        for (const value of [null, "feature.ts", [".env"], ["feature.ts", "FEATURE.ts"], ["../outside.ts"]]) {
            expect(() => validateNewFileSelection(value)).toThrow();
        }
        const service = hook(["feature.ts"], false); start(service); newFile();
        expect(service.process(endEvent())).toMatchObject({ checkpoint: "disabled" });
        expect(checkpointCount()).toBe(0);
    });
    it("exposes persisted manifests and reports unavailable historical manifests", async () => {
        const run = new StateService(db).startRun("Fixture", "Capture source", root, "test-agent");
        newFile(); const checkpoint = new CheckpointService(db).capture(run.session.id, run.attempt.id, "Manual", { includeNewFiles: ["feature.ts"] });
        async function inspect() {
            let output = "";
            await createProgram({ cwd: root, writeOut: value => { output += value; } }).parseAsync([
                "checkpoint-manifest", run.task.id, "--checkpoint", checkpoint.id
            ], { from: "user" });
            return JSON.parse(output);
        }
        expect(await inspect()).toMatchObject({ status: "recorded", checkpointId: checkpoint.id, manifest: { origin: "manual", includedNewFiles: ["feature.ts"] } });
        // Simulate a pre-manifest checkpoint in this disposable fixture.
        db.exec("UPDATE events SET metadata = json_remove(metadata, '$.captureManifest') WHERE type = 'checkpoint.created'");
        expect(await inspect()).toEqual({ status: "unavailable", checkpointId: checkpoint.id });
    });
    it("bounds the manifest path list and records omitted counts", () => {
        const raw = Array.from({ length: 2050 }, (_, i) => `M\0file${i}.ts\0`).join("");
        const manifest = createCaptureManifest("base", "tree", [], () => raw);
        expect(manifest.totalChangedPaths).toBe(2050);
        expect(manifest.changes).toHaveLength(2048);
        expect(manifest.omittedChangedPaths).toBe(2);
    });
});
