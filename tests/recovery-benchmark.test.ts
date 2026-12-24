
import {
    describe,
    it,
    expect,
    afterAll
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    readFileSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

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

import type { Checkpoint } from
    "../src/types/checkpoint.js";

import type { RecommendationStatus } from
    "../src/types/recommendation.js";

interface Scenario {
    name: string;

    // Each number represents passed tests out of 10.
    // Null represents missing validation evidence.
    evidence: (number | null)[];

    expectedIndex: number | null;
    expectedStatus: RecommendationStatus;

    dirty?: boolean;
    missingRefs?: number[];

    failureReasons?: string[];
    expectedRepeatedCounts?: number[];
}

const scenarios: Scenario[] = [
    {
        name: "Earlier checkpoint is better",
        evidence: [10, 4],
        expectedIndex: 0,
        expectedStatus: "recommended",

        failureReasons: [
            "src/index.ts(10,5): error TS2322: Type mismatch",
            "src/index.ts(30,8): error TS2322: Type mismatch"
        ],

        expectedRepeatedCounts: [2]
    },
    {
        name: "Latest checkpoint is better",
        evidence: [4, 10],
        expectedIndex: 1,
        expectedStatus: "recommended",

        failureReasons: [
            "Compilation failed",
            "Build failed"
        ],

        expectedRepeatedCounts: []
    },
    {
        name: "Equal evidence prefers newer checkpoint",
        evidence: [10, 10],
        expectedIndex: 1,
        expectedStatus: "recommended"
    },
    {
        name: "Missing validation evidence",
        evidence: [null, null],
        expectedIndex: null,
        expectedStatus: "manual-review"
    },
    {
        name: "Dirty workspace",
        evidence: [10, 8],
        expectedIndex: null,
        expectedStatus: "blocked",
        dirty: true
    },
    {
        name: "Latest checkpoint unavailable",
        evidence: [8, 10],
        expectedIndex: 0,
        expectedStatus: "recommended",
        missingRefs: [1]
    },
    {
        name: "No checkpoints available",
        evidence: [],
        expectedIndex: null,
        expectedStatus: "no-checkpoints"
    },
    {
        name: "All checkpoints unavailable",
        evidence: [10, 8],
        expectedIndex: null,
        expectedStatus: "blocked",
        missingRefs: [0, 1]
    }
];

interface BenchmarkResult {
    scenario: string;
    expectedSelection: boolean;

    restartCorrect: boolean;
    latestCorrect: boolean;
    reclaimCorrect: boolean;

    statusCorrect: boolean;
    failureDetectionCorrect: boolean;

    durationMs: number;
}

const results: BenchmarkResult[] = [];

describe("Recovery Intelligence Benchmark", () => {

    it.each(scenarios)("$name", (scenario) => {

        const directory = mkdtempSync(
            join(tmpdir(), "reclaim-benchmark-")
        );

        try {
            runGit(directory, ["init", "-b", "main"]);

            runGit(directory, [
                "config", "core.autocrlf", "false"
            ]);

            const filePath = join(
                directory, "feature.txt"
            );

            writeFileSync(
                filePath,
                "Original content\n"
            );

            runGit(directory, [
                "add", "feature.txt"
            ]);

            runGit(directory, [
                "-c", "user.name=RECLAIM Benchmark",
                "-c", "user.email=test@example.com",
                "-c", "commit.gpgsign=false",
                "commit", "-m", "Initial commit"
            ]);

            const db = openDatabase(":memory:");

            try {
                const state = new StateService(db);

                const checkpoints =
                    new CheckpointService(db);

                const validations =
                    new ValidationRepository(db);

                const recommendation =
                    new RecommendationService(db);

                let run = state.startRun(
                    "Benchmark task",
                    "Implement a working feature",
                    directory,
                    "grok-build"
                );

                const taskId = run.task.id;

                const captured: Checkpoint[] = [];

                // Create controlled checkpoint history.
                for (
                    const [index, passedTests]
                    of scenario.evidence.entries()
                ) {
                    writeFileSync(
                        filePath,
                        `Implementation ${index + 1}\n`
                    );

                    const checkpoint =
                        checkpoints.capture(
                            run.session.id,
                            run.attempt.id,
                            `Checkpoint ${index + 1}`
                        );

                    // Prevent timestamp ties from making
                    // benchmark results nondeterministic.
                    const createdAt = new Date(
                        Date.UTC(2026, 0, 1, 0, 0, index)
                    ).toISOString();

                    db.prepare(`
                        UPDATE checkpoints
                        SET created_at = ?
                        WHERE id = ?
                    `).run(
                        createdAt,
                        checkpoint.id
                    );

                    captured.push({
                        ...checkpoint,
                        createdAt
                    });

                    if (passedTests !== null) {
                        validations.insert(
                            createValidation({
                                checkpointId:
                                    checkpoint.id,

                                kind: "test",

                                status:
                                    passedTests === 10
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
                }

                // Simulate unsuccessful execution history.
                const failureReasons =
                    scenario.failureReasons ??
                    ["Compilation failed"];

                for (
                    const [index, reason]
                    of failureReasons.entries()
                ) {
                    if (index > 0) {
                        run = state.retryRun(
                            taskId,
                            "grok-build"
                        );
                    }

                    state.failRun(
                        run.session.id,
                        run.attempt.id,
                        reason
                    );
                }

                // Simulate the workspace condition.
                // This affects only the temporary fixture.
                writeFileSync(
                    filePath,
                    scenario.dirty
                        ? "Developer changes\n"
                        : "Original content\n"
                );

                // Simulate unavailable checkpoint references.
                for (
                    const index
                    of scenario.missingRefs ?? []
                ) {
                    const checkpoint = captured[index];

                    if (!checkpoint) {
                        throw new Error(
                            "Invalid benchmark fixture"
                        );
                    }

                    runGit(directory, [
                        "update-ref",
                        "-d",
                        `refs/reclaim/checkpoints/${checkpoint.id}`
                    ]);
                }

                const expectedId =
                    scenario.expectedIndex === null
                        ? null
                        : captured[
                            scenario.expectedIndex
                        ]!.id;

                // BASELINE 1:
                // Restart without recovering anything.
                const restartId = null;

                // BASELINE 2:
                // Select the most recent checkpoint.
                // Captured records have ascending timestamps.
                const latestId =
                    captured.at(-1)?.id ?? null;

                // Preserve the workspace before analysis.
                const beforeFile =
                    readFileSync(filePath);

                const beforeIndex =
                    readFileSync(
                        join(directory, ".git", "index")
                    );

                const beforeHead =
                    runGit(directory, [
                        "rev-parse", "HEAD"
                    ]);

                // RECLAIM STRATEGY:
                // Measure recommendation execution time.
                const startedAt = performance.now();

                const result =
                    recommendation.recommend(taskId);

                const durationMs =
                    performance.now() - startedAt;

                const reclaimId =
                    result.selectedCheckpoint
                        ?.checkpoint.id ?? null;

                const actualRepeatedCounts =
                    result.failureReport.repeatedFailures
                        .map(group =>
                            group.occurrenceCount
                        );

                const expectedRepeatedCounts =
                    scenario.expectedRepeatedCounts ?? [];

                const failureDetectionCorrect =
                    JSON.stringify(actualRepeatedCounts) ===
                    JSON.stringify(expectedRepeatedCounts);

                results.push({
                    scenario: scenario.name,

                    expectedSelection:
                        expectedId !== null,

                    restartCorrect:
                        restartId === expectedId,

                    latestCorrect:
                        latestId === expectedId,

                    reclaimCorrect:
                        reclaimId === expectedId,

                    statusCorrect:
                        result.status ===
                        scenario.expectedStatus,

                    failureDetectionCorrect,

                    durationMs:
                        Math.round(durationMs * 100) / 100
                });

                // Verify the recovery decision.
                expect(result.status)
                    .toBe(scenario.expectedStatus);

                expect(reclaimId).toBe(expectedId);

                expect(actualRepeatedCounts)
                    .toEqual(expectedRepeatedCounts);

                expect(
                    result.failureReport.totalFailedAttempts
                ).toBe(failureReasons.length);

                expect(result.requiresApproval)
                    .toBe(true);

                // Validate the recovery handoff.
                if (expectedId !== null) {
                    expect(result.context?.checkpoint.id)
                        .toBe(expectedId);

                    expect(
                        result.selectedCheckpoint
                            ?.preview?.eligible
                    ).toBe(true);
                } else {
                    expect(result.context).toBeNull();
                }

                // Verify analysis did not modify developer work.
                expect(readFileSync(filePath))
                    .toEqual(beforeFile);

                expect(readFileSync(
                    join(directory, ".git", "index")
                )).toEqual(beforeIndex);

                expect(runGit(directory, [
                    "rev-parse", "HEAD"
                ])).toBe(beforeHead);

            } finally {
                db.close();
            }

        } finally {
            rmSync(directory, {
                recursive: true,
                force: true
            });
        }

    }, 30000);

    afterAll(() => {
        console.log(
            "\nRECLAIM Recovery Intelligence Benchmark"
        );

        console.table(results);

        const selectionCases = results.filter(
            result => result.expectedSelection
        );

        const abstentionCases = results.filter(
            result => !result.expectedSelection
        );

        const strategies = [
            {
                name: "Restart from scratch",
                key: "restartCorrect" as const
            },
            {
                name: "Latest checkpoint",
                key: "latestCorrect" as const
            },
            {
                name: "RECLAIM",
                key: "reclaimCorrect" as const
            }
        ];

        console.table(strategies.map(strategy => ({
            strategy: strategy.name,

            correctSelections:
                `${selectionCases.filter(
                    result => result[strategy.key]
                ).length}/${selectionCases.length}`,

            correctAbstentions:
                `${abstentionCases.filter(
                    result => result[strategy.key]
                ).length}/${abstentionCases.length}`,

            correctDecisions:
                `${results.filter(
                    result => result[strategy.key]
                ).length}/${results.length}`
        })));

        const durations = results.map(
            result => result.durationMs
        );

        if (durations.length > 0) {
            const average =
                durations.reduce(
                    (sum, value) => sum + value, 0
                ) / durations.length;

            console.log(
                "Average recommendation latency:",
                `${average.toFixed(2)} ms`
            );

            console.log(
                "Maximum recommendation latency:",
                `${Math.max(...durations).toFixed(2)} ms`
            );
        }

        console.log(
            "Correct recommendation statuses:",
            `${results.filter(
                result => result.statusCorrect
            ).length}/${results.length}`
        );

        console.log(
            "Correct repeated failure assessments:",
            `${results.filter(
                result => result.failureDetectionCorrect
            ).length}/${results.length}`
        );

        console.log(
            "Completed benchmark scenarios:",
            `${results.length}/${scenarios.length}`
        );
    });
});
