import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runGit } from "../src/core/checkpoint/git.js";
import { withWorkspaceLock, workspaceLockPath } from "../src/core/security/workspace-lock.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecoveryService } from "../src/storage/recovery-service.js";
import { RestorationService } from "../src/storage/restoration-service.js";

function initialize(root: string): void {
    mkdirSync(root);
    runGit(root, ["init", "-b", "main"]);
    runGit(root, ["config", "core.autocrlf", "false"]);
    writeFileSync(join(root, "feature.txt"), "original\n");
    runGit(root, ["add", "feature.txt"]);
    runGit(root, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture"]);
}

describe("Cooperative workspace lock", () => {
    let directory: string;
    let repository: string;
    beforeEach(() => {
        directory = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-lock-")));
        repository = join(directory, "repository");
        initialize(repository);
    });
    afterEach(() => {
        rmSync(directory, { recursive: true, force: true });
    });

    it("acquires and releases without changing worktree status", () => {
        const path = workspaceLockPath(repository);
        expect(withWorkspaceLock(repository, () => {
            expect(existsSync(path)).toBe(true);
            expect(runGit(repository, ["status", "--porcelain"]).trim()).toBe("");
            return 7;
        })).toBe(7);
        expect(existsSync(path)).toBe(false);
    });

    it("rejects overlap and releases after an operation throws", () => {
        expect(() => withWorkspaceLock(repository, () => {
            expect(() => withWorkspaceLock(repository, () => {})).toThrow("repository is busy");
            throw new Error("fixture failure");
        })).toThrow("fixture failure");
        expect(existsSync(workspaceLockPath(repository))).toBe(false);
        expect(withWorkspaceLock(repository, () => true)).toBe(true);
    });

    it("preserves an unresolved lock left by another process", () => {
        const path = workspaceLockPath(repository);
        const child = spawnSync(process.execPath, ["-e", "require('node:fs').mkdirSync(process.argv[1])", path], { timeout: 10000, encoding: "utf8" });
        expect(child.status).toBe(0);
        expect(() => withWorkspaceLock(repository, () => {})).toThrow("repository is busy");
        expect(existsSync(path)).toBe(true);
    });

    it("shares a lock across linked worktrees", () => {
        const linked = join(directory, "linked");
        runGit(repository, ["worktree", "add", "--detach", linked]);
        expect(workspaceLockPath(linked)).toBe(workspaceLockPath(repository));
        withWorkspaceLock(repository, () => {
            expect(() => withWorkspaceLock(linked, () => {})).toThrow("repository is busy");
        });
        expect(withWorkspaceLock(linked, () => true)).toBe(true);
    });

    it("allows operations in independent repositories", () => {
        const other = join(directory, "other");
        initialize(other);
        expect(withWorkspaceLock(repository, () => withWorkspaceLock(other, () => true))).toBe(true);
    });

    it("blocks checkpoint capture while the lock is held", () => {
        const db = openDatabase(":memory:");
        try {
            const run = new StateService(db).startRun("Fixture", "Update fixture", repository, "test-agent");
            const service = new CheckpointService(db);
            writeFileSync(join(repository, "feature.txt"), "updated\n");
            withWorkspaceLock(repository, () => {
                expect(() => service.capture(run.session.id, run.attempt.id, "Fixture")).toThrow("repository is busy");
            });
            expect(runGit(repository, ["for-each-ref", "refs/reclaim/checkpoints"]).trim()).toBe("");
            expect(Number(db.prepare("SELECT COUNT(*) AS count FROM checkpoints").get()?.count)).toBe(0);
            expect(service.capture(run.session.id, run.attempt.id, "Fixture").id).toBeTruthy();
            expect(existsSync(workspaceLockPath(repository))).toBe(false);
        } finally {
            db.close();
        }
    });

    it("blocks restoration while the lock is held and permits a later retry", () => {
        const db = openDatabase(":memory:");
        try {
            const state = new StateService(db);
            const run = state.startRun("Fixture", "Update fixture", repository, "test-agent");
            writeFileSync(join(repository, "feature.txt"), "updated\n");
            const checkpoint = new CheckpointService(db).capture(run.session.id, run.attempt.id, "Fixture");
            writeFileSync(join(repository, "feature.txt"), "original\n");
            state.failRun(run.session.id, run.attempt.id, "Fixture failure");
            const preview = new RecoveryService(db).preview(checkpoint.id);
            const service = new RestorationService(db);
            const before = runGit(repository, ["worktree", "list", "--porcelain"]);
            withWorkspaceLock(repository, () => {
                expect(() => service.restore(preview, true, directory)).toThrow("repository is busy");
            });
            expect(runGit(repository, ["worktree", "list", "--porcelain"])).toBe(before);
            const result = service.restore(preview, true, directory);
            expect(result.snapshotCommit).toBe(checkpoint.snapshotCommit);
            expect(existsSync(workspaceLockPath(repository))).toBe(false);
            runGit(repository, ["worktree", "remove", result.recoveryWorkspace]);
        } finally {
            db.close();
        }
    });
});
