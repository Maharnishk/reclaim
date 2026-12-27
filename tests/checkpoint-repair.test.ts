import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";
import { workspaceLockPath } from "../src/core/security/workspace-lock.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { CheckpointRepairService } from "../src/storage/checkpoint-repair.js";
import { ReconciliationService } from "../src/storage/reconciliation-service.js";
import { createProgram } from "../src/cli/program.js";

function fixture(root: string) {
    runGit(root, ["init", "-b", "main"]);
    runGit(root, ["config", "core.autocrlf", "false"]);
    writeFileSync(join(root, ".gitignore"), ".reclaim/\n");
    writeFileSync(join(root, "feature.txt"), "original\n");
    runGit(root, ["add", ".gitignore", "feature.txt"]);
    runGit(root, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture"]);
}

describe("Checkpoint reference reconciliation", () => {
    let directory: string;
    let root: string;
    let db: DatabaseSync;
    let repair: CheckpointRepairService;
    beforeEach(() => {
        directory = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-ref-repair-")));
        root = join(directory, "repo");
        mkdirSync(root);
        fixture(root);
        db = openDatabase(":memory:");
        repair = new CheckpointRepairService(db);
    });
    afterEach(() => {
        try { db?.close(); } finally { rmSync(directory, { recursive: true, force: true }); }
    });
    function capture(database = db) {
        const state = new StateService(database);
        const run = state.startRun("Fixture", "Update fixture", root, "test-agent");
        writeFileSync(join(root, "feature.txt"), "updated\n");
        const checkpoint = new CheckpointService(database).capture(run.session.id, run.attempt.id, "Fixture");
        state.interruptRun(run.session.id, run.attempt.id);
        const ref = `refs/reclaim/checkpoints/${checkpoint.id}`;
        return { checkpoint, ref, options: { checkpointId: checkpoint.id, expectedCommit: checkpoint.snapshotCommit, approved: true, offline: true } };
    }
    it("recreates only a missing ref and preserves original worktree and metadata", () => {
        const { checkpoint, ref, options } = capture();
        runGit(root, ["update-ref", "-d", ref]);
        const before = db.prepare("SELECT * FROM checkpoints").all();
        const index = readFileSync(join(root, ".git", "index"));
        const head = runGit(root, ["rev-parse", "HEAD"]).trim();
        const result = repair.repairMissingReference(root, options);
        expect(result.status).toBe("reference-repaired");
        expect(runGit(root, ["rev-parse", ref]).trim()).toBe(checkpoint.snapshotCommit);
        expect(db.prepare("SELECT * FROM checkpoints").all()).toEqual(before);
        expect(readFileSync(join(root, "feature.txt"), "utf8")).toBe("updated\n");
        expect(readFileSync(join(root, ".git", "index"))).toEqual(index);
        expect(runGit(root, ["rev-parse", "HEAD"]).trim()).toBe(head);
        expect(new ReconciliationService(db).inspect(root).checkpoints.missingReferences).toEqual([]);
    });
    it("requires approval and offline confirmation", () => {
        const { ref, options } = capture();
        runGit(root, ["update-ref", "-d", ref]);
        expect(() => repair.repairMissingReference(root, { ...options, approved: false })).toThrow("approval");
        expect(() => repair.repairMissingReference(root, { ...options, offline: false })).toThrow("offline");
    });
    it("rejects stale expected hashes", () => {
        const { ref, options, checkpoint } = capture();
        runGit(root, ["update-ref", "-d", ref]);
        expect(() => repair.repairMissingReference(root, { ...options, expectedCommit: checkpoint.baseCommit })).toThrow("expected commit");
    });
    it("refuses existing correct or mismatched references", () => {
        const { ref, options, checkpoint } = capture();
        expect(() => repair.repairMissingReference(root, options)).toThrow("already exists");
        runGit(root, ["update-ref", ref, checkpoint.baseCommit]);
        expect(() => repair.repairMissingReference(root, options)).toThrow("already exists");
        expect(runGit(root, ["rev-parse", ref]).trim()).toBe(checkpoint.baseCommit);
    });
    it("refuses dangling symbolic references", () => {
        const { ref, options } = capture();
        runGit(root, ["update-ref", "-d", ref]);
        const target = "refs/heads/reclaim-nonexistent";
        runGit(root, ["symbolic-ref", ref, target]);
        expect(() => repair.repairMissingReference(root, options)).toThrow("symbolic");
        expect(runGit(root, ["symbolic-ref", ref]).trim()).toBe(target);
    });
    it("refuses unavailable commit objects and mismatched base commits", () => {
        const { ref, options, checkpoint } = capture();
        runGit(root, ["update-ref", "-d", ref]);
        db.prepare("UPDATE checkpoints SET base_commit = ? WHERE id = ?").run(checkpoint.snapshotCommit, checkpoint.id);
        expect(() => repair.repairMissingReference(root, options)).toThrow("parent");
        const missing = "f".repeat(checkpoint.snapshotCommit.length);
        db.prepare("UPDATE checkpoints SET snapshot_commit = ? WHERE id = ?").run(missing, checkpoint.id);
        expect(() => repair.repairMissingReference(root, { ...options, expectedCommit: missing })).toThrow();
    });
    it("rejects another workspace and existing cooperative locks", () => {
        const { ref, options } = capture();
        runGit(root, ["update-ref", "-d", ref]);
        const other = join(directory, "other");
        mkdirSync(other); fixture(other);
        expect(() => repair.repairMissingReference(other, options)).toThrow("another workspace");
        mkdirSync(workspaceLockPath(root));
        expect(() => repair.repairMissingReference(root, options)).toThrow("busy");
    });
    it("preserves unmatched snapshots without creating metadata", () => {
        const snapshot = createSnapshot(root);
        const result = repair.inspectUnmatched(root, snapshot.id, snapshot.snapshotCommit);
        expect(result).toMatchObject({ ownership: "unknown", preserved: true, baseCommit: snapshot.baseCommit });
        expect(db.prepare("SELECT COUNT(*) AS count FROM checkpoints").get()?.count).toBe(0);
        expect(runGit(root, ["rev-parse", snapshot.ref]).trim()).toBe(snapshot.snapshotCommit);
        expect(() => repair.repairMissingReference(root, { checkpointId: snapshot.id, expectedCommit: snapshot.snapshotCommit, approved: true, offline: true })).toThrow("metadata not found");
    });
    it("repairs through the CLI using a disk database", async () => {
        const disk = openDatabase(join(root, ".reclaim", "reclaim.db"));
        let data: ReturnType<typeof capture>;
        try { data = capture(disk); } finally { disk.close(); }
        runGit(root, ["update-ref", "-d", data.ref]);
        let output = "";
        await createProgram({ cwd: root, writeOut: value => { output += value; } }).parseAsync([
            "repair-checkpoint-ref", data.checkpoint.id, "--commit", data.checkpoint.snapshotCommit, "--confirm-offline", "--approve"
        ], { from: "user" });
        expect(JSON.parse(output).status).toBe("reference-repaired");
    });
});
