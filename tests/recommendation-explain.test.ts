import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecommendationService } from "../src/storage/recommendation-service.js";
import { ValidationRepository } from "../src/storage/repositories/validation-repository.js";
import { createValidation } from "../src/core/validation/validation.js";
import {
    assessEvidenceConfidence,
    detectEvidenceSignals,
    formatRecommendationText
} from "../src/core/recovery/recommendation-explain.js";
import { scoreCheckpoint } from "../src/core/recovery/scoring.js";
import { assessCheckpointEvidence } from "../src/core/recovery/evidence.js";
import { createProgram } from "../src/cli/program.js";
import type { ValidationKind, ValidationStatus } from "../src/types/validation.js";

describe("Phase 5.5C: Evidence-Based Recommendation Explainability", () => {
    let directory: string;
    let db: DatabaseSync;
    let state: StateService;
    let checkpoints: CheckpointService;
    let validations: ValidationRepository;
    let recommendation: RecommendationService;

    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), "reclaim-rec-explain-"));
        runGit(directory, ["init", "-b", "main"]);
        runGit(directory, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(directory, ".gitignore"), ".reclaim/\n");
        writeFileSync(join(directory, "app.ts"), "export const v = 0;\n");
        runGit(directory, ["add", ".gitignore", "app.ts"]);
        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial"
        ]);
        const dbPath = join(directory, ".reclaim", "reclaim.db");
        mkdirSync(join(directory, ".reclaim"), { recursive: true });
        db = openDatabase(dbPath);
        state = new StateService(db);
        checkpoints = new CheckpointService(db);
        validations = new ValidationRepository(db);
        recommendation = new RecommendationService(db);
    });

    afterEach(() => {
        db.close();
        rmSync(directory, { recursive: true, force: true });
    });

    function addValidation(
        checkpointId: string,
        kind: ValidationKind,
        status: ValidationStatus,
        options: { passedTests?: number; totalTests?: number; recordedAt?: string } = {}
    ) {
        const result = createValidation({
            checkpointId,
            kind,
            status,
            passedTests: options.passedTests ?? null,
            totalTests: options.totalTests ?? null,
            durationMs: 100,
            summary: `${kind} ${status}`
        });
        const finalResult = options.recordedAt
            ? { ...result, recordedAt: options.recordedAt }
            : result;
        validations.insert(finalResult);
        return finalResult;
    }

    it("separates observed facts from inferred conclusions and compares candidates with rejection reasons", () => {
        const run = state.startRun("Feature", "Implement feature", directory, "grok-build");

        writeFileSync(join(directory, "app.ts"), "export const v = 1;\n");
        const best = checkpoints.capture(run.session.id, run.attempt.id, "All checks passing");
        addValidation(best.id, "test", "passed", { passedTests: 10, totalTests: 10 });
        addValidation(best.id, "typecheck", "passed");
        addValidation(best.id, "build", "passed");
        addValidation(best.id, "lint", "passed");

        writeFileSync(join(directory, "app.ts"), "export const v = 2;\n");
        const weaker = checkpoints.capture(run.session.id, run.attempt.id, "Partial tests");
        addValidation(weaker.id, "test", "failed", { passedTests: 5, totalTests: 10 });

        writeFileSync(join(directory, "app.ts"), "export const v = 3;\n");
        const unvalidated = checkpoints.capture(run.session.id, run.attempt.id, "No evidence");

        state.failRun(run.session.id, run.attempt.id, "Build broke");
        writeFileSync(join(directory, "app.ts"), "export const v = 0;\n");

        const result = recommendation.recommend(run.task.id, { policy: "balanced" });
        expect(result.status).toBe("recommended");
        expect(result.selectedCheckpoint?.checkpoint.id).toBe(best.id);
        expect(result.explanation).toBeDefined();

        const exp = result.explanation!;
        expect(exp.confidence.level).toBe("reported-strong");
        expect(exp.confidence.basis).not.toMatch(/\d+%/);
        expect(exp.confidence.basis).toContain("unverified");

        expect(exp.observedFacts.some(f => f.includes(best.id))).toBe(true);
        expect(exp.inferredConclusions.some(c => c.includes("not a guarantee"))).toBe(true);

        expect(exp.comparisons).toHaveLength(3);
        const bestEntry = exp.comparisons.find(c => c.checkpointId === best.id);
        const weakerEntry = exp.comparisons.find(c => c.checkpointId === weaker.id);
        const unvalEntry = exp.comparisons.find(c => c.checkpointId === unvalidated.id);

        expect(bestEntry?.decision).toBe("selected");
        expect(weakerEntry?.decision).toBe("alternative");
        expect(weakerEntry?.comparisonVsSelected).toContain("heuristic validation score");
        expect(unvalEntry?.decision).toBe("rejected");
        expect(unvalEntry?.rejectionReasons.some(r => r.includes("Balanced policy"))).toBe(true);
    });

    it("explains deterministic tie-breaks across recency and ID", () => {
        const run = state.startRun("Tie", "Test tie-break", directory, "grok-build");

        writeFileSync(join(directory, "app.ts"), "export const v = 1;\n");
        const first = checkpoints.capture(run.session.id, run.attempt.id, "First");
        addValidation(first.id, "test", "passed", { passedTests: 5, totalTests: 5 });

        writeFileSync(join(directory, "app.ts"), "export const v = 2;\n");
        const second = checkpoints.capture(run.session.id, run.attempt.id, "Second");
        addValidation(second.id, "test", "passed", { passedTests: 5, totalTests: 5 });

        state.failRun(run.session.id, run.attempt.id, "Failed");
        writeFileSync(join(directory, "app.ts"), "export const v = 0;\n");

        const update = db.prepare("UPDATE checkpoints SET created_at = ? WHERE id = ?");
        update.run("2026-01-01T00:00:00.000Z", first.id);
        update.run("2026-01-01T00:00:00.000Z", second.id);

        const result = recommendation.recommend(run.task.id);
        const expectedWinner = first.id.localeCompare(second.id) < 0 ? first.id : second.id;
        const expectedLoser = expectedWinner === first.id ? second.id : first.id;

        expect(result.selectedCheckpoint?.checkpoint.id).toBe(expectedWinner);
        const loserEntry = result.explanation?.comparisons.find(c => c.checkpointId === expectedLoser);
        expect(loserEntry?.comparisonVsSelected).toContain("lexicographical checkpoint ID");
    });

    it("detects contradictory and stale validation signals and lowers confidence", () => {
        const run = state.startRun("Signals", "Test signals", directory, "grok-build");

        writeFileSync(join(directory, "app.ts"), "export const v = 1;\n");
        const cp = checkpoints.capture(run.session.id, run.attempt.id, "Mixed signals");
        db.prepare("UPDATE checkpoints SET created_at = ? WHERE id = ?")
            .run("2026-06-01T12:00:00.000Z", cp.id);

        // Stale timestamp (before checkpoint creation) + historical flip + passing tests with failing typecheck
        addValidation(cp.id, "test", "failed", {
            passedTests: 2,
            totalTests: 5,
            recordedAt: "2026-06-01T11:00:00.000Z"
        });
        addValidation(cp.id, "test", "passed", {
            passedTests: 5,
            totalTests: 5,
            recordedAt: "2026-06-01T12:05:00.000Z"
        });
        addValidation(cp.id, "typecheck", "failed", {
            recordedAt: "2026-06-01T12:06:00.000Z"
        });

        state.failRun(run.session.id, run.attempt.id, "Type errors");
        writeFileSync(join(directory, "app.ts"), "export const v = 0;\n");

        const result = recommendation.recommend(run.task.id, { policy: "balanced" });
        expect(result.status).toBe("recommended");
        expect(result.explanation?.confidence.level).toBe("low");
        expect(result.explanation?.confidence.basis).toContain("conflicting signals");
        expect(result.explanation?.confidence.basis).toContain("stale timestamps");
        expect(result.warnings.some(w => w.includes("Conflicting validation signals"))).toBe(true);
        expect(result.warnings.some(w => w.includes("precede checkpoint creation"))).toBe(true);

        // Strict policy must still reject it
        const strict = recommendation.recommend(run.task.id, { policy: "strict" });
        expect(strict.status).toBe("manual-review");
        expect(strict.explanation?.confidence.level).toBe("none");
        expect(strict.explanation?.comparisons[0]?.rejectionReasons.some(r => r.includes("Strict policy"))).toBe(true);
    });

    it("supports CLI recommend --format text and rejects invalid format", async () => {
        const run = state.startRun("CLI", "Test CLI format", directory, "grok-build");
        writeFileSync(join(directory, "app.ts"), "export const v = 1;\n");
        const cp = checkpoints.capture(run.session.id, run.attempt.id, "CLI checkpoint");
        addValidation(cp.id, "test", "passed", { passedTests: 3, totalTests: 3 });
        state.failRun(run.session.id, run.attempt.id, "Stopped");
        writeFileSync(join(directory, "app.ts"), "export const v = 0;\n");

        const chunks: string[] = [];
        const program = createProgram({
            cwd: directory,
            writeOut: value => chunks.push(value)
        });
        await program.parseAsync(["node", "reclaim", "recommend", run.task.id, "--format", "text"]);
        const text = chunks.join("");
        expect(text).toContain("RECLAIM RECOVERY RECOMMENDATION");
        expect(text).toContain("Evidence Confidence: moderate");
        expect(text).toContain("Observed Facts:");
        expect(text).toContain("Inferred Conclusions (heuristic):");
        expect(text).toContain("Candidate Comparison:");
        expect(text).toContain(cp.id);

        const badProgram = createProgram({ cwd: directory, writeOut: () => {} });
        await expect(
            badProgram.parseAsync(["node", "reclaim", "recommend", run.task.id, "--format", "yaml"])
        ).rejects.toThrow("Invalid output format");
    });

    it("classifies zero evidence as confidence 'none' and formats exploratory warning", () => {
        const score = scoreCheckpoint("cp-1", []);
        const evidence = assessCheckpointEvidence("cp-1", []);
        const signals = detectEvidenceSignals("2026-01-01T00:00:00.000Z", [], score, evidence);
        const confidence = assessEvidenceConfidence(score, evidence, signals);
        expect(confidence.level).toBe("none");

        const run = state.startRun("Exploratory", "Test exploratory", directory, "grok-build");
        writeFileSync(join(directory, "app.ts"), "export const v = 1;\n");
        checkpoints.capture(run.session.id, run.attempt.id, "Unvalidated");
        state.failRun(run.session.id, run.attempt.id, "Stopped");
        writeFileSync(join(directory, "app.ts"), "export const v = 0;\n");

        const expRec = recommendation.recommend(run.task.id, { policy: "exploratory" });
        expect(expRec.status).toBe("recommended");
        expect(expRec.explanation?.confidence.level).toBe("none");
        expect(formatRecommendationText(expRec)).toContain("Exploratory policy permits unvalidated");
    });
});
