
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync, readFileSync,
    writeFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { runGit } from
    "../src/core/checkpoint/git.js";

import { openDatabase } from
    "../src/storage/database.js";

import { StateService } from
    "../src/storage/state-service.js";

import { CheckpointService } from
    "../src/storage/checkpoint-service.js";

import { RecommendationService } from
    "../src/storage/recommendation-service.js";

import { ValidationRepository } from
    "../src/storage/repositories/validation-repository.js";

import { createValidation } from
    "../src/core/validation/validation.js";

import { RestorationService } from "../src/storage/restoration-service.js";
import { HandoffService, formatRecoveryHandoff } from "../src/storage/handoff-service.js";
import { evaluateRecoveryPolicy, resolveRecoveryPolicy } from "../src/core/recovery/policy.js";
import { scoreCheckpoint } from "../src/core/recovery/scoring.js";
import { assessCheckpointEvidence } from "../src/core/recovery/evidence.js";
import { createProgram } from "../src/cli/program.js";
import type { RecoveryPolicy } from "../src/types/recovery.js";

const modes = ["strict", "balanced", "exploratory"] as const;
describe("Recovery evidence policies", () => {
    let directory: string;
    let db: DatabaseSync;
    let state: StateService;
    let checkpoints: CheckpointService;
    let recommendation: RecommendationService;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-recommendation-")
        );

        runGit(directory, ["init", "-b", "main"]);

        runGit(directory, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );

        runGit(directory, ["add", "test.txt"]);

        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);

        db = openDatabase(":memory:");

        state = new StateService(db);
        checkpoints = new CheckpointService(db);

        recommendation =
            new RecommendationService(db);
    });

    afterEach(() => {
        db.close();

        rmSync(directory, {
            recursive: true,
            force: true
        });
    });

    function startRun() {
        return state.startRun(
            "Implement feature",
            "Build working implementation",
            directory,
            "grok-build"
        );
    }

    function capture(
        run: ReturnType<StateService["startRun"]>,
        label: string,
        passedTests?: number
    ) {
        writeFileSync(
            join(directory, "test.txt"),
            `${label}\n`
        );

        const checkpoint = checkpoints.capture(
            run.session.id,
            run.attempt.id,
            label
        );

        if (passedTests !== undefined) {
            new ValidationRepository(db).insert(
                createValidation({
                    checkpointId: checkpoint.id,
                    kind: "test",

                    status: passedTests === 10
                        ? "passed"
                        : "failed",

                    passedTests,
                    totalTests: 10,
                    durationMs: 100,

                    summary:
                        `${passedTests}/10 tests passed`
                })
            );
        }

        return checkpoint;
    }

    function failRun(
        run: ReturnType<StateService["startRun"]>
    ) {
        state.failRun(
            run.session.id,
            run.attempt.id,
            "Compilation failed"
        );

        // Reset only the temporary test fixture.
        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );
    }

    it("preserves the balanced default and rejects partially passing tests in strict mode", () => {
        const run = startRun();
        const partial = capture(run, "Partial implementation", 6);
        failRun(run);
        const result = recommendation.recommend(run.task.id);
        expect(result.policy).toBe("balanced");
        expect(result.selectedCheckpoint?.checkpoint.id).toBe(partial.id);
        expect(recommendation.recommend(run.task.id, {policy: "strict"}).status).toBe("manual-review");
        expect(recommendation.recommend(run.task.id, {policy: "exploratory"}).status).toBe("recommended");
    });
    it("strict requires complete passing tests and no unsuccessful recorded checks", () => {
        const run = startRun();
        const good = capture(run, "Passing tests", 10);
        const bad = capture(run, "Passing tests and failing build", 10);
        new ValidationRepository(db).insert(createValidation({checkpointId: bad.id, kind: "build", status: "failed", passedTests: null, totalTests: null, durationMs: 10, summary: "Build failed"}));
        failRun(run);
        const result = recommendation.recommend(run.task.id, {policy: "strict"});
        expect(result.selectedCheckpoint?.checkpoint.id).toBe(good.id);
        expect(result.ranking?.candidates.find(c => c.checkpoint.id === bad.id)?.recommendable).toBe(false);
    });
    it("strict rejects missing test counts even when other validation passes", () => {
        const run = startRun();
        const cp = capture(run, "Incomplete validation");
        const repository = new ValidationRepository(db);
        for (const kind of ["test", "build"] as const) repository.insert(createValidation({checkpointId: cp.id, kind, status: "passed", passedTests: null, totalTests: null, durationMs: 10, summary: "Reported pass"}));
        failRun(run);
        expect(recommendation.recommend(run.task.id, {policy: "strict"}).status).toBe("manual-review");
        expect(recommendation.recommend(run.task.id).status).toBe("recommended");
    });
    it("exploratory explicitly warns about zero evidence", () => {
        const run = startRun();
        const cp = capture(run, "Unvalidated implementation");
        failRun(run);
        expect(recommendation.recommend(run.task.id).status).toBe("manual-review");
        const result = recommendation.recommend(run.task.id, {policy: "exploratory"});
        expect(result.selectedCheckpoint?.checkpoint.id).toBe(cp.id);
        expect(result.warnings).toContain("The selected checkpoint has no reported validation evidence.");
        expect(result.requiresApproval).toBe(true);
    });
    it("all policies reject inconsistent evidence and invalid mode values", () => {
        const cp = "checkpoint";
        const evidence = [{...createValidation({checkpointId: cp, kind: "test", status: "passed", passedTests: 2, totalTests: 2, durationMs: 10, summary: "Reported pass"}), passedTests: 1}];
        for (const policy of modes) expect(evaluateRecoveryPolicy(policy, scoreCheckpoint(cp, evidence), assessCheckpointEvidence(cp, evidence)).accepted).toBe(false);
        expect(() => resolveRecoveryPolicy("unknown")).toThrow("Invalid recovery policy");
        expect(() => recommendation.recommend("unknown", {policy: "unknown" as RecoveryPolicy})).toThrow("Invalid recovery policy");
    });
    it("exploratory cannot bypass workspace or checkpoint integrity and retention gates", () => {
        const run = startRun();
        const cp = capture(run, "Unvalidated implementation");
        failRun(run);
        writeFileSync(join(directory, "test.txt"), "Developer changes");
        expect(recommendation.recommend(run.task.id, {policy: "exploratory"}).status).toBe("blocked");
        writeFileSync(join(directory, "test.txt"), "Original content\n");
        db.prepare("INSERT INTO checkpoint_retention VALUES (?, 'retired', ?, ?)").run(cp.id, cp.snapshotCommit, new Date().toISOString());
        expect(recommendation.recommend(run.task.id, {policy: "exploratory"}).status).toBe("blocked");
        db.prepare("DELETE FROM checkpoint_retention WHERE checkpoint_id=?").run(cp.id);
        runGit(directory, ["update-ref", "-d", `refs/reclaim/checkpoints/${cp.id}`]);
        expect(recommendation.recommend(run.task.id, {policy: "exploratory"}).status).toBe("blocked");
    });
    it("rechecks policy during restoration and rejects handoff policy changes", () => {
        const run = startRun();
        const cp = capture(run, "Unvalidated implementation");
        failRun(run);
        const selected = recommendation.recommend(run.task.id, {policy: "exploratory"}).selectedCheckpoint;
        if (!selected?.preview) throw new Error("Expected preview");
        const restoration = new RestorationService(db);
        const parent = mkdtempSync(join(tmpdir(), "reclaim-policy-output-"));
        try {
            expect(() => restoration.restore(selected.preview!, true, parent, {taskId: run.task.id, policy: "strict"})).toThrow("Recovery recommendation changed");
            const restored = restoration.restore(selected.preview, true, parent, {taskId: run.task.id, policy: "exploratory"});
            expect(restored.policy).toBe("exploratory");
            expect(readFileSync(join(restored.recoveryWorkspace, "test.txt"), "utf8")).toBe("Unvalidated implementation\n");
            const handoff = new HandoffService(db);
            expect(() => handoff.generate(run.task.id, restored, true)).toThrow("policy does not match");
            const result = handoff.generate(run.task.id, restored, true, {policy: "exploratory"});
            expect(result.checkpointId).toBe(cp.id);
            expect(result.policy).toBe("exploratory");
            expect(formatRecoveryHandoff(result)).toContain("Recovery policy: exploratory");
            runGit(directory, ["worktree", "remove", restored.recoveryWorkspace]);
        } finally { rmSync(parent, {recursive: true, force: true}); }
    });
    it("CLI accepts explicit policy and rejects invalid values", () => {
        writeFileSync(join(directory, ".gitignore"), ".reclaim/\n");
        runGit(directory, ["add", ".gitignore"]);
        runGit(directory, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Ignore runtime"]);
        let text = "";
        const cli = (args: string[]) => { text = ""; createProgram({cwd: directory, writeOut: value => {text += value;}}).parse(args, {from: "user"}); return text; };
        cli(["init", "--title", "Policy test", "--description", "Policy test"]);
        const diskDb = openDatabase(join(directory, ".reclaim", "reclaim.db"));
        let id: string;
        let cpId: string;
        try {
            const diskState = new StateService(diskDb);
            const run = diskState.startRun("Policy", "Test", directory, "grok-build"); id = run.task.id;
            writeFileSync(join(directory, "test.txt"), "Checkpoint\n");
            cpId = new CheckpointService(diskDb).capture(run.session.id, run.attempt.id, "Candidate").id;
            diskState.failRun(run.session.id, run.attempt.id, "Interrupted test");
        } finally { diskDb.close(); }
        writeFileSync(join(directory, "test.txt"), "Original content\n");
        expect(JSON.parse(cli(["recommend", id, "--policy", "strict"])).status).toBe("manual-review");
        expect(JSON.parse(cli(["recommend", id, "--policy", "exploratory"])).selectedCheckpoint.checkpoint.id).toBe(cpId);
        expect(() => cli(["recommend", id, "--policy", "unknown"])).toThrow("Invalid recovery policy");
        const parent = mkdtempSync(join(tmpdir(), "reclaim-policy-cli-"));
        try {
            const args = ["recover", id, "--checkpoint", cpId, "--output", parent, "--approve"];
            expect(() => cli([...args, "--policy", "strict"])).toThrow("No eligible recovery recommendation");
            const restored = JSON.parse(cli([...args, "--policy", "exploratory"]));
            expect(restored.policy).toBe("exploratory");
            const record = join(directory, ".reclaim", "restoration.json");
            writeFileSync(record, JSON.stringify(restored));
            const contextArgs = ["context", id, "--restoration", record, "--approve"];
            expect(() => cli(contextArgs)).toThrow("policy does not match");
            expect(cli([...contextArgs, "--policy", "exploratory"])).toContain("Recovery policy: exploratory");
            runGit(directory, ["worktree", "remove", restored.recoveryWorkspace]);
        } finally { rmSync(parent, {recursive: true, force: true}); }
    });
});
