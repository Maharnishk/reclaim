import { describe, it, expect } from "vitest";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecoveryService } from "../src/storage/recovery-service.js";

function withFixture(test: (directory: string, checkpointId: string, recovery: RecoveryService) => void) {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-dirty-policy-")));
    let db: ReturnType<typeof openDatabase> | undefined;
    try {
        runGit(directory, ["init", "-b", "main"]);
        runGit(directory, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(directory, "test.txt"), "Original content\n");
        runGit(directory, ["add", "test.txt"]);
        runGit(directory, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Initial fixture"]);
        db = openDatabase(":memory:");
        const state = new StateService(db);
        const run = state.startRun("Test feature", "Test isolated recovery", directory, "test-agent");
        writeFileSync(join(directory, "test.txt"), "Checkpoint content\n");
        const checkpoint = new CheckpointService(db).capture(run.session.id, run.attempt.id, "Working snapshot");
        state.failRun(run.session.id, run.attempt.id, "Fixture failure");
        test(directory, checkpoint.id, new RecoveryService(db));
    } finally {
        try { db?.close(); } finally { rmSync(directory, { recursive: true, force: true }); }
    }
}

describe("Opt-in dirty workspace recovery", () => {
    it("allows ordinary dirty workspaces only with explicit opt-in", () => {
        withFixture((directory, checkpointId, recovery) => {
            const path = join(directory, "test.txt");
            writeFileSync(path, "Unsaved developer progress\n");
            expect(recovery.preview(checkpointId).eligible).toBe(false);
            const preview = recovery.preview(checkpointId, { allowDirtyWorkspace: true });
            expect(preview.eligible).toBe(true);
            expect(preview.allowDirtyWorkspace).toBe(true);
            expect(readFileSync(path, "utf8")).toBe("Unsaved developer progress\n");
        });
    });
    it("still blocks staged changes", () => {
        withFixture((directory, checkpointId, recovery) => {
            writeFileSync(join(directory, "test.txt"), "Staged developer progress\n");
            runGit(directory, ["add", "test.txt"]);
            const preview = recovery.preview(checkpointId, { allowDirtyWorkspace: true });
            expect(preview.eligible).toBe(false);
            expect(preview.blockers).toContain("WORKSPACE_DIRTY");
        });
    });
});
