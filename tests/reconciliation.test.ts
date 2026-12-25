import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";
import { workspaceLockPath } from "../src/core/security/workspace-lock.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { ReconciliationService } from "../src/storage/reconciliation-service.js";
import { createProgram } from "../src/cli/program.js";

describe("Read-only reconciliation inspection", () => {
    let root: string;
    let db: DatabaseSync;
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-reconcile-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(root, ".gitignore"), ".reclaim/\n");
        writeFileSync(join(root, "feature.txt"), "original\n");
        runGit(root, ["add", ".gitignore", "feature.txt"]);
        runGit(root, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture"]);
        db = openDatabase(":memory:");
    });
    afterEach(() => {
        try { db?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
    });
    function inspect() { return new ReconciliationService(db).inspect(root); }
    function capture() {
        const state = new StateService(db);
        const run = state.startRun("Fixture", "Update fixture", root, "test-agent");
        writeFileSync(join(root, "feature.txt"), "updated\n");
        const checkpoint = new CheckpointService(db).capture(run.session.id, run.attempt.id, "Fixture");
        state.interruptRun(run.session.id, run.attempt.id);
        return checkpoint;
    }
    it("reports a consistent captured checkpoint", () => {
        capture();
        const report = inspect();
        expect(report.requiresReview).toBe(false);
        expect(report.checkpoints.localRecords).toBe(1);
        expect(report.checkpoints.repositoryReferences).toBe(1);
        expect(report.checkpoints.unmatchedReferences).toEqual([]);
    });
    it("reports an existing lock without removing it", () => {
        const path = workspaceLockPath(root);
        mkdirSync(path);
        expect(inspect().lock.status).toBe("present");
        expect(existsSync(path)).toBe(true);
    });
    it("reports an unmatched reference without deleting it", () => {
        const snapshot = createSnapshot(root);
        expect(inspect().checkpoints.unmatchedReferences).toEqual([{ ref: snapshot.ref, commit: snapshot.snapshotCommit }]);
        expect(runGit(root, ["rev-parse", snapshot.ref]).trim()).toBe(snapshot.snapshotCommit);
    });
    it("detects missing and mismatched references", () => {
        const first = capture();
        const second = capture();
        const firstRef = `refs/reclaim/checkpoints/${first.id}`;
        const secondRef = `refs/reclaim/checkpoints/${second.id}`;
        runGit(root, ["update-ref", "-d", firstRef]);
        runGit(root, ["update-ref", secondRef, second.baseCommit]);
        const report = inspect();
        expect(report.checkpoints.missingReferences).toEqual([{ checkpointId: first.id, expectedCommit: first.snapshotCommit }]);
        expect(report.checkpoints.mismatchedReferences).toEqual([{ checkpointId: second.id, expectedCommit: second.snapshotCommit, actualCommit: second.baseCommit }]);
        expect(report.requiresReview).toBe(true);
    });
    it("reports unresolved receipts and active sessions without changing them", () => {
        const run = new StateService(db).startRun("Fixture", "Update fixture", root, "test-agent", "external-1");
        const insert = db.prepare(`INSERT INTO agent_event_receipts (agent,event_id,external_session_id,event_type,payload_hash,status,received_at,updated_at) VALUES ('test-agent',?,'external-1','run.started','fixture',?,'2026-12-25','2026-12-25')`);
        insert.run("one", "processing"); insert.run("two", "uncertain"); insert.run("three", "applied");
        const report = inspect();
        expect(report.unresolvedReceipts.map(row => row.status)).toEqual(["processing", "uncertain"]);
        expect(report.activeSessions[0]).toMatchObject({ sessionId: run.session.id, runningAttempts: 1 });
        expect(inspect().unresolvedReceipts).toEqual(report.unresolvedReceipts);
    });
    it("CLI refuses to create or migrate a database during inspection", async () => {
        const path = join(root, ".reclaim", "reclaim.db");
        const execute = () => createProgram({ cwd: root, writeOut: () => {} }).parseAsync(["inspect-recovery"], { from: "user" });
        await expect(execute()).rejects.toThrow("not initialized");
        expect(existsSync(path)).toBe(false);
        mkdirSync(join(root, ".reclaim"));
        const old = new DatabaseSync(path);
        old.exec("PRAGMA user_version = 1;"); old.close();
        await expect(execute()).rejects.toThrow("requires schema");
        const check = new DatabaseSync(path, { readOnly: true });
        try { expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(1); }
        finally { check.close(); }
    });
});
