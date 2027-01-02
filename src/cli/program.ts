import { TaskContinuationService, inspectContinuation } from "../storage/task-continuation.js";

import { resolveRecoveryPolicy } from "../core/recovery/policy.js";
import { Command } from "commander";

import {
    existsSync,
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

import { DatabaseSync } from "node:sqlite";
import { acknowledgeReceipt } from "../storage/receipt-review.js";
import { releaseAbandonedLock } from "../core/security/lock-recovery.js";
import { ReconciliationService } from "../storage/reconciliation-service.js";
import { EventRepository } from "../storage/repositories/event-repository.js";
import { CheckpointService } from "../storage/checkpoint-service.js";
import { CheckpointRetentionService } from "../storage/checkpoint-retention.js";
import { CheckpointRepairService } from "../storage/checkpoint-repair.js";

import { runGit } from
    "../core/checkpoint/git.js";

import { inspectWorkspace } from
    "../core/checkpoint/workspace.js";

import { openDatabase } from
    "../storage/database.js";

import { requireWorkspaceRoot } from
    "../core/security/workspace-guard.js";
import { validateRuntimePaths } from
    "../core/security/runtime-path.js";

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
import { formatRecommendationText } from
    "../core/recovery/recommendation-explain.js";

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
        policy: resolveRecoveryPolicy(data.policy),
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
        return requireWorkspaceRoot(cwd);
    }

    function withDatabase<T>(
        operation: (
            db: DatabaseSync,
            root: string
        ) => T
    ): T {
        const root = workspaceRoot();

        const { databasePath: path } = validateRuntimePaths(root);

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
        .version("0.5.0-alpha.0")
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

            const { runtime, databasePath, configPath } =
                validateRuntimePaths(root);

            mkdirSync(runtime, { recursive: true });
            validateRuntimePaths(root);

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
                            autoIncludeNewFiles: [],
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
        .option("--policy <mode>", "strict, balanced or exploratory", "balanced")
        .option("--format <format>", "Output format: json or text", "json")
        .option(
            "--allow-dirty",
            "Allow isolated recovery with ordinary unstaged changes"
        )
        .action((
            taskId: string,
            args: { allowDirty?: boolean; policy?: string; format?: string }
        ) => {
            const format = args.format ?? "json";
            if (format !== "json" && format !== "text") {
                throw new Error("Invalid output format: expected json or text");
            }
            withDatabase(db => {
                const result = new RecommendationService(db)
                    .recommend(taskId, {
                        policy: resolveRecoveryPolicy(args.policy),
                        allowDirtyWorkspace:
                            args.allowDirty === true
                    });
                if (format === "text") {
                    write(formatRecommendationText(result) + "\n");
                } else {
                    output(result);
                }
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
        .option("--policy <mode>", "strict, balanced or exploratory", "balanced")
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
                policy?: string;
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
                            policy: resolveRecoveryPolicy(args.policy),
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
                            resolve(root, args.output),
                            { taskId, policy: resolveRecoveryPolicy(args.policy) }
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
        .option("--policy <mode>", "strict, balanced or exploratory", "balanced")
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
                policy?: string;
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
                                policy: resolveRecoveryPolicy(args.policy),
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

    // Read-only diagnostics: do not initialize or migrate the database.
    program.command("inspect-recovery")
        .description("Inspect unresolved locks, events and checkpoint references")
        .action(() => {
            const root = workspaceRoot();
            const { databasePath } = validateRuntimePaths(root);
            if (!existsSync(databasePath)) {
                throw new Error("RECLAIM is not initialized. Run reclaim init.");
            }
            const db = new DatabaseSync(databasePath, { readOnly: true });
            try {
                output(new ReconciliationService(db).inspect(root));
            } finally {
                db.close();
            }
        });

    // Maintenance only: the developer must stop every cooperating process first.
    program.command("acknowledge-receipt")
        .description("Record review of an unresolved event without replaying it")
        .requiredOption("--agent <agent>", "Agent from inspection")
        .requiredOption("--event <id>", "Event ID from inspection")
        .requiredOption("--status <status>", "Observed processing or uncertain status")
        .requiredOption("--updated-at <timestamp>", "Observed updatedAt from inspection")
        .requiredOption("--reason <text>", "Reason for acknowledgment")
        .option("--confirm-offline", "Confirm all agent and RECLAIM processes are stopped")
        .option("--approve", "Approve this maintenance operation")
        .action((args: { agent: string; event: string; status: string; updatedAt: string; reason: string; confirmOffline?: boolean; approve?: boolean }) => {
            if (args.approve !== true || args.confirmOffline !== true) {
                throw new Error("Explicit approval and offline confirmation required");
            }
            withDatabase(db => output(acknowledgeReceipt(db, {
                agent: args.agent, eventId: args.event, status: args.status,
                updatedAt: args.updatedAt, reason: args.reason,
                approved: args.approve === true, offline: args.confirmOffline === true
            })));
        });

    program.command("release-lock")
        .description("Release an explicitly inspected empty abandoned lock (offline maintenance only)")
        .requiredOption("--token <token>", "Lock observation token from inspect-recovery")
        .option("--confirm-offline", "Confirm every RECLAIM process using this repository is stopped")
        .option("--approve", "Approve removal of the empty lock directory")
        .action((args: { token: string; confirmOffline?: boolean; approve?: boolean }) => {
            if (args.approve !== true || args.confirmOffline !== true) {
                throw new Error("Explicit approval and offline confirmation required");
            }
            output(releaseAbandonedLock(workspaceRoot(), args.token, {
                approved: args.approve === true, offline: args.confirmOffline === true
            }));
        });

    // No schema migration or metadata mutation during checkpoint maintenance.
    function withReadOnlyCheckpointDatabase<T>(operation: (service: CheckpointRepairService, root: string) => T): T {
        const root = workspaceRoot();
        const { databasePath } = validateRuntimePaths(root);
        if (!existsSync(databasePath)) throw new Error("RECLAIM is not initialized. Run reclaim init.");
        const db = new DatabaseSync(databasePath, { readOnly: true });
        try { return operation(new CheckpointRepairService(db), root); }
        finally { db.close(); }
    }

    program.command("repair-checkpoint-ref")
        .description("Recreate a missing checkpoint ref from existing verified metadata (offline only)")
        .argument("<checkpoint-id>")
        .requiredOption("--commit <hash>", "Expected snapshot commit from inspect-recovery")
        .option("--confirm-offline", "Confirm all agent and RECLAIM processes are stopped")
        .option("--approve", "Approve creation of the missing reference")
        .action((checkpointId: string, args: { commit: string; confirmOffline?: boolean; approve?: boolean }) => {
            if (args.approve !== true || args.confirmOffline !== true) throw new Error("Explicit approval and offline confirmation required");
            withReadOnlyCheckpointDatabase((service, root) => output(service.repairMissingReference(root, {
                checkpointId, expectedCommit: args.commit, approved: true, offline: true
            })));
        });

    program.command("inspect-unmatched-checkpoint")
        .description("Inspect an unmatched snapshot without assigning ownership or changing it")
        .argument("<checkpoint-id>")
        .requiredOption("--commit <hash>", "Expected snapshot commit from inspect-recovery")
        .action((checkpointId: string, args: { commit: string }) => {
            withReadOnlyCheckpointDatabase((service, root) => output(service.inspectUnmatched(root, checkpointId, args.commit)));
        });

    program.command("capture-checkpoint")
        .description("Capture an active execution, optionally including explicitly selected new source files")
        .argument("<task-id>")
        .requiredOption("--session <id>", "Active session identifier")
        .requiredOption("--attempt <id>", "Running attempt identifier")
        .requiredOption("--label <text>", "Checkpoint label")
        .option("--include-new <paths...>", "Exact untracked source file paths, relative to the repository root")
        .option("--approve", "Approve capture of tracked changes and selected new files")
        .action((taskId: string, args: { session: string; attempt: string; label: string; includeNew?: string[]; approve?: boolean }) => {
            if (args.approve !== true) throw new Error("Developer approval required");
            if (!args.label.trim() || args.label.length > 200) throw new Error("Invalid checkpoint label");
            withDatabase((db, root) => {
                const task = new TaskRepository(db).findById(taskId);
                const session = new SessionRepository(db).findById(args.session);
                if (!task || !session || session.taskId !== taskId ||
                    relative(root, realpathSync(task.workspacePath)) !== "") {
                    throw new Error("Task or session does not belong to this workspace");
                }
                output(new CheckpointService(db).capture(args.session, args.attempt, args.label, {
                    includeNewFiles: args.includeNew ?? []
                }));
            });
        });

    program.command("checkpoint-manifest")
        .description("Show recorded checkpoint coverage and changed paths")
        .argument("<task-id>")
        .requiredOption("--checkpoint <id>", "Checkpoint identifier")
        .action((taskId: string, args: { checkpoint: string }) => {
            withDatabase((db, root) => {
                const task = new TaskRepository(db).findById(taskId);
                const checkpoint = new CheckpointRepository(db).findById(args.checkpoint);
                if (!task || !checkpoint || relative(root, realpathSync(task.workspacePath)) !== "") {
                    throw new Error("Task or checkpoint not found in this workspace");
                }
                const session = new SessionRepository(db).findById(checkpoint.sessionId);
                if (!session || session.taskId !== taskId) throw new Error("Checkpoint does not belong to task");
                const events = new EventRepository(db).getByAttempt(checkpoint.attemptId).filter(event =>
                    event.type === "checkpoint.created" && event.sessionId === checkpoint.sessionId &&
                    event.metadata.checkpointId === checkpoint.id);
                if (events.length > 1) throw new Error("Ambiguous checkpoint manifest history");
                const event = events[0];
                const manifest = event?.metadata.captureManifest;
                if (manifest === undefined) {
                    output({ checkpointId: checkpoint.id, status: "unavailable" });
                    return;
                }
                if (event?.metadata.snapshotCommit !== checkpoint.snapshotCommit) {
                    throw new Error("Checkpoint manifest identity mismatch");
                }
                output({ checkpointId: checkpoint.id, snapshotCommit: checkpoint.snapshotCommit,
                    status: "recorded", manifest });
            });
        });

    program.command("retention-preview")
        .description("Read-only checkpoint retention preview")
        .action(() => {
            const root = workspaceRoot();
            const {databasePath} = validateRuntimePaths(root);
            if (!existsSync(databasePath)) throw new Error("RECLAIM is not initialized. Run reclaim init.");
            const db = new DatabaseSync(databasePath, {readOnly:true});
            try { output(new CheckpointRetentionService(db).preview(root)); } finally { db.close(); }
        });

    for (const command of ["pin-checkpoint", "unpin-checkpoint", "retire-checkpoint"] as const) {
        program.command(command)
            .description("Explicit offline checkpoint retention maintenance")
            .argument("<checkpoint-id>")
            .requiredOption("--commit <hash>", "Expected snapshot commit from retention-preview")
            .option("--approve", "Approve the operation")
            .option("--confirm-offline", "Confirm all agent and RECLAIM processes are stopped")
            .action((id: string, args: {commit:string; approve?:boolean; confirmOffline?:boolean}) => {
                if (args.approve !== true || args.confirmOffline !== true) throw new Error("Explicit approval and offline confirmation required");
                withDatabase((db, root) => {
                    const service = new CheckpointRetentionService(db);
                    const options = {approved:true, offline:true};
                    output(command === "retire-checkpoint" ? service.retire(root,id,args.commit,options) :
                        service.setPinned(root,id,args.commit,command === "pin-checkpoint",options));
                });
            });
    }

    program.command("continue-next-session")
        .description("Arm a one-time continuation for the next Grok session in this workspace (10 minutes)")
        .argument("<task-id>")
        .option("--approve", "Approve continuation of this task")
        .option("--confirm-offline", "Confirm other agent sessions are stopped")
        .action((taskId: string, args: {approve?: boolean; confirmOffline?: boolean}) => {
            if (args.approve !== true || args.confirmOffline !== true) throw new Error("Explicit approval and offline confirmation required");
            withDatabase((db, root) => output(new TaskContinuationService(db).arm(root, taskId, {approved:true, offline:true})));
        });

    program.command("continuation-status")
        .description("Inspect the current one-time continuation request")
        .action(() => {
            const root = workspaceRoot();
            const { databasePath } = validateRuntimePaths(root);
            if (!existsSync(databasePath)) throw new Error("RECLAIM is not initialized. Run reclaim init.");
            const db = new DatabaseSync(databasePath, {readOnly:true});
            try { output(inspectContinuation(db, root) ?? {status:"none"}); } finally { db.close(); }
        });

    program.command("cancel-continuation")
        .description("Cancel the exact unconsumed continuation request")
        .argument("<request-id>")
        .option("--approve", "Approve cancellation")
        .action((requestId: string, args: {approve?:boolean}) => {
            if (args.approve !== true) throw new Error("Explicit approval required");
            withDatabase((db, root) => output(new TaskContinuationService(db).cancel(root, requestId, true)));
        });

    return program;
}
