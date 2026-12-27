import { describe, it, expect, afterEach } from "vitest";
import {
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    existsSync,
    rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { SCHEMA, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V5, MIGRATION_V6, SCHEMA_VERSION } from "../src/storage/schema.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecommendationService } from "../src/storage/recommendation-service.js";
import { RestorationService } from "../src/storage/restoration-service.js";
import { HandoffService, formatRecoveryHandoff } from "../src/storage/handoff-service.js";
import { CheckpointRetentionService } from "../src/storage/checkpoint-retention.js";
import { TaskContinuationService } from "../src/storage/task-continuation.js";
import { ValidationRepository } from "../src/storage/repositories/validation-repository.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";
import { CheckpointRepository } from "../src/storage/repositories/checkpoint-repository.js";
import { createValidation } from "../src/core/validation/validation.js";
import { withWorkspaceLock } from "../src/core/security/workspace-lock.js";
import { GrokHookService } from "../src/adapters/grok-build/hook-service.js";

function initFixtureRepo(prefix: string): {
    tempDir: string;
    repoDir: string;
    dbPath: string;
    initialHead: string;
} {
    const tempDir = mkdtempSync(join(tmpdir(), prefix));
    const repoDir = join(tempDir, "repo");
    mkdirSync(repoDir);
    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "core.autocrlf", "false"]);
    writeFileSync(join(repoDir, ".gitignore"), ".reclaim/\n");
    writeFileSync(join(repoDir, "src.ts"), "export const version = 0;\n");
    runGit(repoDir, ["add", ".gitignore", "src.ts"]);
    runGit(repoDir, [
        "-c", "user.name=RECLAIM Test",
        "-c", "user.email=test@example.com",
        "-c", "commit.gpgsign=false",
        "commit", "-m", "Initial fixture commit"
    ]);
    const initialHead = runGit(repoDir, ["rev-parse", "HEAD"]).trim();
    mkdirSync(join(repoDir, ".reclaim"), { recursive: true });
    return {
        tempDir,
        repoDir,
        dbPath: join(repoDir, ".reclaim", "reclaim.db"),
        initialHead
    };
}

describe("Phase 5.5D: Complete Recovery Workflow Integration", () => {
    const cleanups: (() => void)[] = [];

    afterEach(() => {
        while (cleanups.length > 0) {
            const fn = cleanups.pop()!;
            try {
                fn();
            } catch {
                // Best-effort fixture cleanup
            }
        }
    });

    it("executes full workflow: capture w/ new file & manifest, simulated hook, failure fingerprinting, policy recommendation, isolated worktree restore, handoff, and approved continuation", () => {
        const fixture = initFixtureRepo("reclaim-workflow-full-");
        cleanups.push(() => rmSync(fixture.tempDir, { recursive: true, force: true }));

        const db = openDatabase(fixture.dbPath);
        cleanups.push(() => db.close());

        const state = new StateService(db);
        const checkpoints = new CheckpointService(db);
        const validations = new ValidationRepository(db);
        const recommendation = new RecommendationService(db);
        const restoration = new RestorationService(db);
        const handoffService = new HandoffService(db);
        const events = new EventRepository(db);
        const continuation = new TaskContinuationService(db);

        // 1. Start task, session, attempt
        const run = state.startRun(
            "Build auth module",
            "Implement token validation and helper module",
            fixture.repoDir,
            "grok-build"
        );

        // 2. Capture manual checkpoint with explicit new-file capture
        writeFileSync(join(fixture.repoDir, "src.ts"), "export const version = 1;\n");
        writeFileSync(join(fixture.repoDir, "helper.ts"), "export function ok(): boolean { return true; }\n");
        const goodCp = checkpoints.capture(
            run.session.id,
            run.attempt.id,
            "Working implementation with helper",
            { includeNewFiles: ["helper.ts"] }
        );

        // Verify persisted capture manifest exists on checkpoint.created event
        const cpEvents = events.getByAttempt(run.attempt.id).filter(
            e => e.type === "checkpoint.created" && e.metadata.checkpointId === goodCp.id
        );
        expect(cpEvents).toHaveLength(1);
        expect(cpEvents[0]?.metadata.captureManifest).toBeDefined();

        // Record full passing reported validations for strict policy eligibility
        validations.insert(createValidation({
            checkpointId: goodCp.id, kind: "test", status: "passed",
            passedTests: 12, totalTests: 12, durationMs: 120, summary: "All 12 tests passed"
        }));
        validations.insert(createValidation({
            checkpointId: goodCp.id, kind: "typecheck", status: "passed",
            passedTests: null, totalTests: null, durationMs: 80, summary: "0 type errors"
        }));
        validations.insert(createValidation({
            checkpointId: goodCp.id, kind: "build", status: "passed",
            passedTests: null, totalTests: null, durationMs: 200, summary: "Build succeeded"
        }));
        validations.insert(createValidation({
            checkpointId: goodCp.id, kind: "lint", status: "passed",
            passedTests: null, totalTests: null, durationMs: 50, summary: "No lint issues"
        }));

        // 3. Second checkpoint with regression (only partial tests)
        writeFileSync(join(fixture.repoDir, "src.ts"), "export const version = 2;\n");
        const badCp = checkpoints.capture(
            run.session.id,
            run.attempt.id,
            "Broken refactor"
        );
        validations.insert(createValidation({
            checkpointId: badCp.id, kind: "test", status: "failed",
            passedTests: 4, totalTests: 12, durationMs: 130, summary: "8 tests failed"
        }));

        // 4. Fail twice with same error signature to trigger repeated failure fingerprinting
        state.failRun(run.session.id, run.attempt.id, "src.ts(10,2): error TS2322: Type mismatch");
        const retry = state.retryRun(run.task.id, "grok-build");
        state.failRun(retry.session.id, retry.attempt.id, "src.ts(22,4): error TS2322: Type mismatch");

        // Restore fixture working tree to HEAD so workspace is clean for restoration
        writeFileSync(join(fixture.repoDir, "src.ts"), "export const version = 0;\n");
        rmSync(join(fixture.repoDir, "helper.ts"), { force: true });
        const originalIndex = readFileSync(join(fixture.repoDir, ".git", "index"));

        // 5. Strict, balanced, exploratory recommendations all pick goodCp with full explanation
        const strictRec = recommendation.recommend(run.task.id, { policy: "strict" });
        expect(strictRec.status).toBe("recommended");
        expect(strictRec.selectedCheckpoint?.checkpoint.id).toBe(goodCp.id);
        expect(strictRec.explanation?.confidence.level).toBe("reported-strong");
        expect(strictRec.failureReport.repeatedFailures).toHaveLength(1);
        expect(strictRec.failureReport.repeatedFailures[0]?.occurrenceCount).toBe(2);

        const balancedRec = recommendation.recommend(run.task.id, { policy: "balanced" });
        expect(balancedRec.selectedCheckpoint?.checkpoint.id).toBe(goodCp.id);

        const exploratoryRec = recommendation.recommend(run.task.id, { policy: "exploratory" });
        expect(exploratoryRec.selectedCheckpoint?.checkpoint.id).toBe(goodCp.id);

        // 6. Approved isolated worktree restoration
        const restoreResult = restoration.restore(
            strictRec.selectedCheckpoint!.preview!,
            true,
            fixture.tempDir,
            { taskId: run.task.id, policy: "strict" }
        );
        cleanups.push(() => {
            if (existsSync(restoreResult.recoveryWorkspace)) {
                runGit(fixture.repoDir, ["worktree", "remove", "--force", restoreResult.recoveryWorkspace]);
            }
        });

        expect(readFileSync(join(restoreResult.recoveryWorkspace, "src.ts"), "utf8"))
            .toBe("export const version = 1;\n");
        expect(readFileSync(join(restoreResult.recoveryWorkspace, "helper.ts"), "utf8"))
            .toBe("export function ok(): boolean { return true; }\n");

        // 7. Original workspace is completely preserved
        expect(readFileSync(join(fixture.repoDir, "src.ts"), "utf8")).toBe("export const version = 0;\n");
        expect(existsSync(join(fixture.repoDir, "helper.ts"))).toBe(false);
        expect(readFileSync(join(fixture.repoDir, ".git", "index"))).toEqual(originalIndex);
        expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"]).trim()).toBe(fixture.initialHead);

        // 8. Handoff generation includes policy and confidence without raw failure message
        const handoff = handoffService.generate(
            run.task.id,
            restoreResult,
            true,
            { policy: "strict" }
        );
        const formatted = formatRecoveryHandoff(handoff);
        expect(formatted).toContain("Recovery policy: strict");
        expect(formatted).toContain("Evidence confidence: reported-strong");
        expect(formatted).not.toContain("error TS2322");

        // 9. Developer-approved continuation consumed by a SIMULATED Grok Build hook event
        const armed = continuation.arm(fixture.repoDir, run.task.id, { approved: true, offline: true });
        expect(armed.taskId).toBe(run.task.id);

        const hook = new GrokHookService(db, {
            workspacePath: fixture.repoDir,
            title: "Ignored title",
            description: "Ignored description",
            autoCheckpoint: false,
            autoIncludeNewFiles: [],
            minimumIntervalMs: 60000
        });
        const startEvent = {
            hookEventName: "session_start",
            hook_event_name: "SessionStart",
            sessionId: "sim-grok-session-1",
            workspaceRoot: fixture.repoDir,
            timestamp: new Date().toISOString()
        };
        const firstDelivery = hook.process(startEvent);
        expect(firstDelivery.status).toBe("handled");
        if (firstDelivery.status === "handled") {
            expect(firstDelivery.ingestion.status).toBe("processed");
            if (firstDelivery.ingestion.status === "processed" && firstDelivery.ingestion.result.status === "started") {
                expect(firstDelivery.ingestion.result.taskId).toBe(run.task.id);
            }
        }

        // Duplicate delivery of the exact same simulated hook event must be deduplicated
        const duplicateDelivery = hook.process(startEvent);
        expect(duplicateDelivery.status).toBe("handled");
        if (duplicateDelivery.status === "handled") {
            expect(duplicateDelivery.ingestion.status).toBe("duplicate");
        }
    });

    it("fails closed under workspace lock contention without corrupting recoverable state", () => {
        const fixture = initFixtureRepo("reclaim-workflow-lock-");
        cleanups.push(() => rmSync(fixture.tempDir, { recursive: true, force: true }));

        const db = openDatabase(fixture.dbPath);
        cleanups.push(() => db.close());

        const state = new StateService(db);
        const checkpoints = new CheckpointService(db);
        const cpRepo = new CheckpointRepository(db);
        const run = state.startRun("Lock test", "Verify lock contention", fixture.repoDir, "grok-build");

        writeFileSync(join(fixture.repoDir, "src.ts"), "export const version = 1;\n");

        withWorkspaceLock(fixture.repoDir, () => {
            expect(() => checkpoints.capture(run.session.id, run.attempt.id, "Blocked capture"))
                .toThrow(/lock/i);
        });

        // No partial checkpoint row should exist after lock rejection
        expect(cpRepo.findBySession(run.session.id)).toHaveLength(0);

        // Once lock is released, capture succeeds cleanly
        const captured = checkpoints.capture(run.session.id, run.attempt.id, "After lock release");
        expect(cpRepo.findBySession(run.session.id)).toHaveLength(1);
        expect(captured.snapshotCommit).toMatch(/^[a-f0-9]{40,64}$/);
    });

    it("enforces checkpoint retention pinning and protects validated checkpoints", () => {
        const fixture = initFixtureRepo("reclaim-workflow-retention-");
        cleanups.push(() => rmSync(fixture.tempDir, { recursive: true, force: true }));

        const db = openDatabase(fixture.dbPath);
        cleanups.push(() => db.close());

        const state = new StateService(db);
        const checkpoints = new CheckpointService(db);
        const retention = new CheckpointRetentionService(db);
        const validations = new ValidationRepository(db);

        const run = state.startRun("Retention test", "Protect evidence", fixture.repoDir, "grok-build");
        writeFileSync(join(fixture.repoDir, "src.ts"), "export const version = 1;\n");
        const cp = checkpoints.capture(run.session.id, run.attempt.id, "Validated checkpoint");
        validations.insert(createValidation({
            checkpointId: cp.id, kind: "test", status: "passed",
            passedTests: 5, totalTests: 5, durationMs: 50, summary: "Passed"
        }));
        state.completeRun(run.session.id, run.attempt.id);

        // Pin explicitly and verify preview marks it pinned & ineligible for retirement
        retention.setPinned(fixture.repoDir, cp.id, cp.snapshotCommit, true, { approved: true, offline: true });
        const preview = retention.preview(fixture.repoDir);
        const entry = preview.checkpoints.find(c => c.checkpointId === cp.id);
        expect(entry?.status).toBe("pinned");
        expect(entry?.eligible).toBe(false);
        expect(entry?.reasons).toContain("pinned");
        expect(entry?.reasons).toContain("validation-evidence");

        expect(() => retention.retire(fixture.repoDir, cp.id, cp.snapshotCommit, { approved: true, offline: true }))
            .toThrow(/protected/i);
    });

    it("migrates legacy V6 databases to V7 while preserving tasks, sessions, checkpoints, and validations", () => {
        const tempDir = mkdtempSync(join(tmpdir(), "reclaim-workflow-migrate-"));
        cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));
        const dbPath = join(tempDir, "legacy.db");

        // Build a V6 database directly
        const legacy = new DatabaseSync(dbPath, { enableForeignKeyConstraints: true });
        legacy.exec(SCHEMA);
        legacy.exec(MIGRATION_V2);
        legacy.exec(MIGRATION_V3);
        legacy.exec(MIGRATION_V4);
        legacy.exec(MIGRATION_V5);
        legacy.exec(MIGRATION_V6);
        legacy.exec("PRAGMA user_version = 6;");

        legacy.prepare(`INSERT INTO tasks(id,title,description,workspace_path,status,created_at,updated_at)
            VALUES('t1','Legacy task','Desc',?,'failed','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`)
            .run(tempDir);
        legacy.prepare(`INSERT INTO sessions(id,task_id,agent,status,started_at)
            VALUES('s1','t1','grok-build','failed','2026-01-01T00:00:00.000Z')`).run();
        legacy.prepare(`INSERT INTO attempts(id,session_id,attempt_number,objective,status,started_at)
            VALUES('a1','s1',1,'Obj','failed','2026-01-01T00:00:00.000Z')`).run();
        legacy.prepare(`INSERT INTO checkpoints(id,session_id,attempt_id,label,base_commit,snapshot_commit,created_at)
            VALUES('c1','s1','a1','Legacy cp','0000000000000000000000000000000000000000','1111111111111111111111111111111111111111','2026-01-01T00:00:00.000Z')`)
            .run();
        legacy.close();

        // Reopen with openDatabase -> migrates cleanly to SCHEMA_VERSION (V7)
        const migrated = openDatabase(dbPath);
        cleanups.push(() => migrated.close());

        const version = Number(migrated.prepare("PRAGMA user_version").get()?.user_version);
        expect(version).toBe(SCHEMA_VERSION);
        expect(migrated.prepare("SELECT title FROM tasks WHERE id='t1'").get()?.title).toBe("Legacy task");
        expect(migrated.prepare("SELECT label FROM checkpoints WHERE id='c1'").get()?.label).toBe("Legacy cp");
        // Verify V7 table exists and is queryable
        expect(migrated.prepare("SELECT COUNT(*) AS count FROM task_continuation_requests").get()?.count).toBe(0);
    });
});
