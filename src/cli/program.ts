
import { Command } from "commander";

import {
    existsSync,
    lstatSync,
    mkdirSync,
    realpathSync,
    readFileSync,
    writeFileSync
} from "node:fs";

import {
    join,
    relative,
    resolve
} from "node:path";

import type { DatabaseSync } from "node:sqlite";

import { runGit } from
    "../core/checkpoint/git.js";

import { inspectWorkspace } from
    "../core/checkpoint/workspace.js";

import { openDatabase } from
    "../storage/database.js";

import { TaskRepository } from
    "../storage/repositories/task-repository.js";

import { SessionRepository } from
    "../storage/repositories/session-repository.js";

import { CheckpointRepository } from
    "../storage/repositories/checkpoint-repository.js";

import { FailureService } from
    "../storage/failure-service.js";

import { RecommendationService } from
    "../storage/recommendation-service.js";

import {
    RestorationService,
    type RestorationResult
} from "../storage/restoration-service.js";

import {
    HandoffService,
    formatRecoveryHandoff
} from "../storage/handoff-service.js";

import { createValidation } from
    "../core/validation/validation.js";

import { ValidationRepository } from
    "../storage/repositories/validation-repository.js";

export interface CliOptions {
    cwd?: string;
    writeOut?: (value: string) => void;
}

function readRestoration(
    path: string
): RestorationResult {
    const input: unknown = JSON.parse(
        readFileSync(path, "utf8")
            .replace(/^\uFEFF/, "")
    );

    if (
        typeof input !== "object" ||
        input === null ||
        Array.isArray(input)
    ) {
        throw new Error("Invalid restoration record");
    }

    const data = input as Record<string, unknown>;

    function field(name: string): string {
        const value = data[name];

        if (
            typeof value !== "string" ||
            !value.trim()
        ) {
            throw new Error(
                `Invalid restoration field: ${name}`
            );
        }

        return value;
    }

    return {
        checkpointId: field("checkpointId"),
        snapshotCommit: field("snapshotCommit"),
        originalWorkspace: field("originalWorkspace"),
        recoveryWorkspace: field("recoveryWorkspace"),
        restoredAt: field("restoredAt")
    };
}

export function createProgram(
    options: CliOptions = {}
): Command {

    const cwd = options.cwd ?? process.cwd();

    const write = options.writeOut ??
        ((value: string) => {
            process.stdout.write(value);
        });

    function output(value: unknown): void {
        write(JSON.stringify(value, null, 2) + "\n");
    }

    function workspaceRoot(): string {
        for (const key of [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES"
        ]) {
            if (process.env[key] !== undefined) {
                throw new Error(
                    `Unsupported Git environment override: ${key}`
                );
            }
        }

        const root = realpathSync(cwd);
        const workspace = inspectWorkspace(root);

        if (
            relative(
                root,
                realpathSync(workspace.root)
            ) !== ""
        ) {
            throw new Error(
                "Run RECLAIM from the Git repository root"
            );
        }

        return root;
    }

    function assertLocalPath(
        path: string,
        directory: boolean
    ): void {
        if (!existsSync(path)) {
            return;
        }

        const stat = lstatSync(path);

        if (
            stat.isSymbolicLink() ||
            (
                directory
                    ? !stat.isDirectory()
                    : !stat.isFile()
            )
        ) {
            throw new Error(
                "Invalid RECLAIM runtime path"
            );
        }
    }

    function assertRuntimeIgnored(
        root: string
    ): void {
        const tracked = runGit(root, [
            "ls-files", "--", ".reclaim"
        ]).trim();

        if (tracked) {
            throw new Error(
                "RECLAIM runtime files are tracked by Git"
            );
        }

        for (const file of [
            ".reclaim/reclaim.db",
            ".reclaim/reclaim.db-wal",
            ".reclaim/reclaim.db-shm",
            ".reclaim/grok-config.json"
        ]) {
            try {
                runGit(root, [
                    "check-ignore",
                    "--quiet",
                    "--",
                    file
                ]);
            } catch {
                throw new Error(
                    "Add .reclaim/ to .gitignore before initialization"
                );
            }
        }
    }

    function withDatabase<T>(
        operation: (
            db: DatabaseSync,
            root: string
        ) => T
    ): T {
        const root = workspaceRoot();

        const runtime = join(root, ".reclaim");
        const path = join(runtime, "reclaim.db");

        assertRuntimeIgnored(root);
        assertLocalPath(runtime, true);
        assertLocalPath(path, false);

        if (!existsSync(path)) {
            throw new Error(
                "RECLAIM is not initialized. Run reclaim init."
            );
        }

        const db = openDatabase(path);

        try {
            return operation(db, root);
        } finally {
            db.close();
        }
    }

    const program = new Command();

    program
        .name("reclaim")
        .description(
            "Local-first recovery engine for AI coding agents"
        )
        .version("0.3.0-alpha")
        .exitOverride()
        .configureOutput({
            writeOut: write
        });

    // INITIALIZE

    program.command("init")
        .description("Initialize local RECLAIM state")
        .requiredOption(
            "--title <title>",
            "Development task title"
        )
        .requiredOption(
            "--description <description>",
            "Development task description"
        )
        .action((args: {
            title: string;
            description: string;
        }) => {
            if (
                !args.title.trim() ||
                args.title.length > 200 ||
                !args.description.trim() ||
                args.description.length > 16000
            ) {
                throw new Error("Invalid task configuration");
            }

            const root = workspaceRoot();

            assertRuntimeIgnored(root);

            const runtime = join(root, ".reclaim");

            assertLocalPath(runtime, true);

            mkdirSync(runtime, {
                recursive: true
            });

            const databasePath = join(
                runtime, "reclaim.db"
            );

            const configPath = join(
                runtime, "grok-config.json"
            );

            assertLocalPath(databasePath, false);
            assertLocalPath(configPath, false);

            const db = openDatabase(databasePath);

            try {
                if (!existsSync(configPath)) {
                    writeFileSync(
                        configPath,
                        JSON.stringify({
                            workspacePath: root,
                            title: args.title,
                            description: args.description,
                            autoCheckpoint: false,
                            minimumIntervalMs: 60000
                        }, null, 2) + "\n",
                        {
                            encoding: "utf8",
                            flag: "wx"
                        }
                    );
                }

                output({
                    status: "initialized",
                    databasePath,
                    configPath
                });

            } finally {
                db.close();
            }
        });

    // ENVIRONMENT DIAGNOSTICS

    program.command("doctor")
        .description("Inspect development environment")
        .action(() => {
            const root = workspaceRoot();

            output({
                nodeVersion: process.version,
                gitVersion: runGit(root, [
                    "--version"
                ]).trim(),

                workspace: inspectWorkspace(root),

                initialized: existsSync(
                    join(root, ".reclaim", "reclaim.db")
                ),

                platform: process.platform
            });
        });

    // WORKSPACE STATUS

    program.command("status")
        .description("Display execution statistics")
        .action(() => {
            withDatabase((db, root) => {
                const tasks =
                    new TaskRepository(db).findAll();

                output({
                    workspace: inspectWorkspace(root),

                    totalTasks: tasks.length,

                    runningTasks: tasks.filter(
                        task => task.status === "running"
                    ).length,

                    failedTasks: tasks.filter(
                        task => task.status === "failed"
                    ).length,

                    interruptedTasks: tasks.filter(
                        task => task.status === "interrupted"
                    ).length,

                    completedTasks: tasks.filter(
                        task => task.status === "completed"
                    ).length
                });
            });
        });

    // TASK LIST

    program.command("tasks")
        .description("List tracked tasks")
        .action(() => {
            withDatabase(db => {
                const tasks =
                    new TaskRepository(db).findAll();

                output(tasks.map(task => ({
                    id: task.id,
                    title: task.title,
                    status: task.status,
                    createdAt: task.createdAt,
                    updatedAt: task.updatedAt
                })));
            });
        });

    // CHECKPOINT LIST

    program.command("checkpoints")
        .description("List checkpoints for a task")
        .argument("<task-id>")
        .action((taskId: string) => {
            withDatabase(db => {
                const task =
                    new TaskRepository(db)
                        .findById(taskId);

                if (!task) {
                    throw new Error("Task not found");
                }

                const sessions =
                    new SessionRepository(db)
                        .findByTask(taskId);

                const checkpoints =
                    new CheckpointRepository(db);

                output(
                    sessions.flatMap(session =>
                        checkpoints.findBySession(
                            session.id
                        )
                    )
                );
            });
        });

    // FAILURE ANALYSIS

    program.command("failures")
        .description("Analyze repeated failures")
        .argument("<task-id>")
        .action((taskId: string) => {
            withDatabase(db => {
                output(
                    new FailureService(db)
                        .analyzeTask(taskId)
                );
            });
        });

    // RECOVERY RECOMMENDATION

    program.command("recommend")
        .description("Generate a recovery recommendation")
        .argument("<task-id>")
        .option(
            "--allow-dirty",
            "Allow isolated recovery with ordinary unstaged changes"
        )
        .action((
            taskId: string,
            args: { allowDirty?: boolean }
        ) => {
            withDatabase(db => {
                output(
                    new RecommendationService(db)
                        .recommend(taskId, {
                            allowDirtyWorkspace:
                                args.allowDirty === true
                        })
                );
            });
        });

    // APPROVED RESTORATION

    program.command("recover")
        .description("Restore an approved checkpoint")
        .argument("<task-id>")
        .requiredOption(
            "--checkpoint <id>",
            "Explicitly selected checkpoint"
        )
        .requiredOption(
            "--output <directory>",
            "Existing recovery parent directory"
        )
        .option(
            "--approve",
            "Explicitly approve restoration"
        )
        .option(
            "--allow-dirty",
            "Allow isolated recovery with ordinary unstaged changes"
        )
        .action((
            taskId: string,
            args: {
                checkpoint: string;
                output: string;
                approve?: boolean;
                allowDirty?: boolean;
            }
        ) => {
            if (args.approve !== true) {
                throw new Error(
                    "Developer approval required"
                );
            }

            withDatabase((db, root) => {
                const recommendation =
                    new RecommendationService(db)
                        .recommend(taskId, {
                            allowDirtyWorkspace:
                                args.allowDirty === true
                        });

                const selected =
                    recommendation.selectedCheckpoint;

                if (
                    recommendation.status !== "recommended" ||
                    !selected?.preview?.eligible
                ) {
                    throw new Error(
                        "No eligible recovery recommendation"
                    );
                }

                if (
                    selected.checkpoint.id !==
                    args.checkpoint
                ) {
                    throw new Error(
                        "Recommended checkpoint has changed"
                    );
                }

                if (
                    relative(
                        root,
                        realpathSync(
                            selected.preview.workspace.root
                        )
                    ) !== ""
                ) {
                    throw new Error(
                        "Task belongs to another workspace"
                    );
                }

                const result =
                    new RestorationService(db)
                        .restore(
                            selected.preview,
                            true,
                            resolve(root, args.output)
                        );

                output(result);
            });
        });

    // RECOVERY CONTEXT

    program.command("context")
        .description("Generate reviewed agent handoff")
        .argument("<task-id>")
        .requiredOption(
            "--restoration <file>",
            "Saved restoration JSON"
        )
        .option(
            "--approve",
            "Approve recovery context generation"
        )
        .option(
            "--allow-dirty",
            "Allow isolated recovery with ordinary unstaged changes"
        )
        .action((
            taskId: string,
            args: {
                restoration: string;
                approve?: boolean;
                allowDirty?: boolean;
            }
        ) => {
            if (args.approve !== true) {
                throw new Error(
                    "Developer approval required"
                );
            }

            withDatabase((db, root) => {
                const restoration = readRestoration(
                    resolve(root, args.restoration)
                );

                if (
                    relative(
                        root,
                        realpathSync(
                            restoration.originalWorkspace
                        )
                    ) !== ""
                ) {
                    throw new Error(
                        "Restoration belongs to another workspace"
                    );
                }

                const handoff =
                    new HandoffService(db)
                        .generate(
                            taskId,
                            restoration,
                            true,
                            {
                                allowDirtyWorkspace:
                                    args.allowDirty === true
                            }
                        );

                write(
                    formatRecoveryHandoff(handoff) +
                    "\n"
                );
            });
        });

    // REPORTED VALIDATION EVIDENCE

    program.command("record-validation")
        .description("Record reported checkpoint validation evidence")
        .argument("<task-id>")
        .requiredOption("--checkpoint <id>", "Checkpoint identifier")
        .requiredOption("--kind <kind>", "test, typecheck, build or lint")
        .requiredOption("--status <status>", "passed, failed or error")
        .requiredOption("--duration-ms <milliseconds>", "Validation duration")
        .requiredOption("--summary <text>", "Validation summary")
        .option("--passed-tests <count>", "Number of passing tests")
        .option("--total-tests <count>", "Total number of tests")
        .action((
            taskId: string,
            args: {
                checkpoint: string;
                kind: string;
                status: string;
                durationMs: string;
                summary: string;
                passedTests?: string;
                totalTests?: string;
            }
        ) => {
            const kind = args.kind;
            const status = args.status;

            if (
                kind !== "test" &&
                kind !== "typecheck" &&
                kind !== "build" &&
                kind !== "lint"
            ) {
                throw new Error("Invalid validation kind");
            }

            if (
                status !== "passed" &&
                status !== "failed" &&
                status !== "error"
            ) {
                throw new Error("Invalid validation status");
            }

            function parseCount(value: string, field: string): number {
                const number = Number(value);
                if (
                    !/^\d+$/.test(value) ||
                    !Number.isSafeInteger(number) ||
                    number < 0
                ) {
                    throw new Error(`Invalid ${field}`);
                }
                return number;
            }

            const durationMs = parseCount(args.durationMs, "duration");
            const passedTests = args.passedTests === undefined
                ? null
                : parseCount(args.passedTests, "passed tests");
            const totalTests = args.totalTests === undefined
                ? null
                : parseCount(args.totalTests, "total tests");

            if (!args.summary.trim() || args.summary.length > 2000) {
                throw new Error("Invalid validation summary");
            }

            withDatabase((db, root) => {
                const task = new TaskRepository(db).findById(taskId);

                if (!task) {
                    throw new Error("Task not found");
                }

                if (relative(root, realpathSync(task.workspacePath)) !== "") {
                    throw new Error("Task belongs to another workspace");
                }

                const checkpoint = new CheckpointRepository(db)
                    .findById(args.checkpoint);

                if (!checkpoint) {
                    throw new Error("Checkpoint not found");
                }

                const session = new SessionRepository(db)
                    .findById(checkpoint.sessionId);

                if (!session || session.taskId !== taskId) {
                    throw new Error("Checkpoint does not belong to task");
                }

                const validation = createValidation({
                    checkpointId: checkpoint.id,
                    kind,
                    status,
                    passedTests,
                    totalTests,
                    durationMs,
                    summary: args.summary
                });

                new ValidationRepository(db).insert(validation);
                output(validation);
            });
        });

    return program;
}
