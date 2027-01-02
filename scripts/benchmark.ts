import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { cpus, platform, arch, release, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { RecommendationService } from "../src/storage/recommendation-service.js";
import { RankingService } from "../src/storage/ranking-service.js";
import { RestorationService } from "../src/storage/restoration-service.js";
import { IngestionService } from "../src/storage/ingestion-service.js";
import { ValidationRepository } from "../src/storage/repositories/validation-repository.js";
import { createValidation } from "../src/core/validation/validation.js";

interface Measurement {
    name: string;
    iterations: number;
    medianMs: number;
    p95Ms: number;
    minMs: number;
    maxMs: number;
}

function stats(name: string, samples: number[]): Measurement {
    const sorted = [...samples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianMs = sorted.length % 2 === 0
        ? (sorted[mid - 1]! + sorted[mid]!) / 2
        : sorted[mid]!;
    const p95Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    const round = (n: number) => Math.round(n * 100) / 100;
    return {
        name,
        iterations: samples.length,
        medianMs: round(medianMs),
        p95Ms: round(sorted[p95Index]!),
        minMs: round(sorted[0]!),
        maxMs: round(sorted[sorted.length - 1]!)
    };
}

function measure(name: string, iterations: number, fn: (i: number) => void): Measurement {
    const samples: number[] = [];
    for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        fn(i);
        samples.push(performance.now() - start);
    }
    return stats(name, samples);
}

function createRepo(tempDir: string, fileCount: number, linesPerFile: number): string {
    const repoDir = join(tempDir, `repo-${fileCount}`);
    mkdirSync(repoDir, { recursive: true });
    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "core.autocrlf", "false"]);
    writeFileSync(join(repoDir, ".gitignore"), ".reclaim/\n");
    const content = Array.from({ length: linesPerFile }, (_, i) => `export const line_${i} = ${i};`).join("\n") + "\n";
    for (let i = 0; i < fileCount; i++) {
        writeFileSync(join(repoDir, `file_${i}.ts`), content);
    }
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, [
        "-c", "user.name=RECLAIM Bench",
        "-c", "user.email=bench@example.com",
        "-c", "commit.gpgsign=false",
        "commit", "-m", "Benchmark fixture"
    ]);
    mkdirSync(join(repoDir, ".reclaim"), { recursive: true });
    return repoDir;
}

function runBenchmarks() {
    const root = mkdtempSync(join(tmpdir(), "reclaim-bench-"));
    const measurements: Measurement[] = [];
    const memoryBefore = process.memoryUsage();

    try {
        const smallRepo = createRepo(root, 5, 20);
        const mediumRepo = createRepo(root, 50, 50);

        const gitVersion = runGit(smallRepo, ["--version"]).trim();

        // 1. Git subprocess overhead
        measurements.push(measure("git-subprocess (--version)", 15, () => {
            runGit(smallRepo, ["--version"]);
        }));

        // 2. Database initialization (disk SQLite)
        measurements.push(measure("db-init (disk SQLite V7)", 10, i => {
            const dbPath = join(root, `init-${i}.db`);
            const db = openDatabase(dbPath);
            db.close();
        }));

        // 3. Session ingestion & event deduplication
        const ingestDb = openDatabase(join(root, "ingest.db"));
        try {
            const ingestion = new IngestionService(ingestDb, "grok-build", smallRepo);
            const eventBase = {
                agent: "grok-build",
                externalSessionId: "bench-session-1",
                workspacePath: smallRepo,
                title: "Bench task",
                description: "Bench description",
                occurredAt: new Date().toISOString()
            };
            const firstStart = performance.now();
            ingestion.ingest({ ...eventBase, eventId: "bench-start-1", type: "run.started" });
            measurements.push(stats("event-ingestion (run.started)", [performance.now() - firstStart]));

            measurements.push(measure("event-deduplication (duplicate receipt)", 20, () => {
                ingestion.ingest({ ...eventBase, eventId: "bench-start-1", type: "run.started" });
            }));
        } finally {
            ingestDb.close();
        }

        // 4. Checkpoint capture + manifest + sensitive-content inspection (small vs medium)
        for (const [label, repoDir, cpCount] of [
            ["small (5 files)", smallRepo, 5],
            ["medium (50 files)", mediumRepo, 10]
        ] as const) {
            const db = openDatabase(join(repoDir, ".reclaim", "reclaim.db"));
            try {
                const state = new StateService(db);
                const cpService = new CheckpointService(db);
                const validations = new ValidationRepository(db);
                const ranking = new RankingService(db);
                const rec = new RecommendationService(db);
                const restore = new RestorationService(db);

                const run = state.startRun(`Bench ${label}`, "Measure capture & ranking", repoDir, "grok-build");
                const captureSamples: number[] = [];
                let lastCpId = "";
                for (let i = 0; i < cpCount; i++) {
                    writeFileSync(join(repoDir, "file_0.ts"), `export const iter = ${i};\n`);
                    const t0 = performance.now();
                    const cp = cpService.capture(run.session.id, run.attempt.id, `Checkpoint ${i}`);
                    captureSamples.push(performance.now() - t0);
                    lastCpId = cp.id;
                    validations.insert(createValidation({
                        checkpointId: cp.id,
                        kind: "test",
                        status: i % 2 === 0 ? "passed" : "failed",
                        passedTests: i % 2 === 0 ? 10 : 7,
                        totalTests: 10,
                        durationMs: 100,
                        summary: `Iteration ${i}`
                    }));
                }
                measurements.push(stats(`checkpoint-capture (${label}, incl. manifest+protection)`, captureSamples));

                // Validation query
                measurements.push(measure(`validation-query (${label})`, 20, () => {
                    validations.findByCheckpoint(lastCpId);
                }));

                // Reset working tree to HEAD so workspace is clean for ranking/recommendation/restore
                state.failRun(run.session.id, run.attempt.id, "Benchmark failure");
                runGit(repoDir, ["checkout", "--", "file_0.ts"]);

                // Ranking scalability
                measurements.push(measure(`ranking (${label}, ${cpCount} checkpoints)`, 5, () => {
                    ranking.rankTask(run.task.id);
                }));

                // Recommendation generation
                measurements.push(measure(`recommendation (${label}, ${cpCount} checkpoints)`, 5, () => {
                    rec.recommend(run.task.id, { policy: "balanced" });
                }));

                // Isolated worktree restoration (1 iteration per fixture)
                const recommendationResult = rec.recommend(run.task.id, { policy: "balanced" });
                const preview = recommendationResult.selectedCheckpoint?.preview;
                if (preview?.eligible) {
                    const restoreParent = join(root, `restore-${label.replace(/[^a-z0-9]/gi, "")}`);
                    mkdirSync(restoreParent, { recursive: true });
                    const t0 = performance.now();
                    const restored = restore.restore(preview, true, restoreParent, {
                        taskId: run.task.id,
                        policy: "balanced"
                    });
                    measurements.push(stats(`worktree-restore (${label})`, [performance.now() - t0]));
                    if (existsSync(restored.recoveryWorkspace)) {
                        runGit(repoDir, ["worktree", "remove", "--force", restored.recoveryWorkspace]);
                    }
                }
            } finally {
                db.close();
            }
        }

        const memoryAfter = process.memoryUsage();
        const report = {
            environment: {
                nodeVersion: process.version,
                gitVersion,
                platform: platform(),
                arch: arch(),
                osRelease: release(),
                cpuCount: cpus().length
            },
            memory: {
                rssBeforeMB: Math.round((memoryBefore.rss / 1024 / 1024) * 100) / 100,
                rssAfterMB: Math.round((memoryAfter.rss / 1024 / 1024) * 100) / 100,
                heapUsedAfterMB: Math.round((memoryAfter.heapUsed / 1024 / 1024) * 100) / 100
            },
            measurements,
            generatedAt: new Date().toISOString()
        };

        console.log(JSON.stringify(report, null, 2));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

runBenchmarks();
