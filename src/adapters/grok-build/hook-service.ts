
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { relative } from "node:path";

import {
    GrokBuildAdapter,
    type GrokBuildAdapterOptions
} from "./adapter.js";

import { normalizeAgentEvent } from
    "../../core/agent/adapter.js";

import { evaluateCheckpointPolicy } from
    "../../core/agent/checkpoint-policy.js";

import { inspectWorkspace } from
    "../../core/checkpoint/workspace.js";

import { validateNewFileSelection } from "../../core/checkpoint/new-files.js";

import { runGit } from
    "../../core/checkpoint/git.js";

import { IngestionService } from
    "../../storage/ingestion-service.js";

import { CheckpointRepository } from
    "../../storage/repositories/checkpoint-repository.js";

import type { AgentHookEvent } from
    "../../types/agent.js";

export interface GrokHookOptions
    extends GrokBuildAdapterOptions {

    autoCheckpoint?: boolean;
    autoIncludeNewFiles?: readonly string[];
    minimumIntervalMs?: number;
}

export class GrokHookService {
    private readonly adapter: GrokBuildAdapter;
    private readonly ingestion: IngestionService;
    private readonly checkpoints: CheckpointRepository;

    private readonly workspacePath: string;
    private readonly autoCheckpoint: boolean;
    private readonly autoIncludeNewFiles: string[];
    private readonly minimumIntervalMs: number;

    constructor(
        private readonly db: DatabaseSync,
        options: GrokHookOptions
    ) {
        this.workspacePath = realpathSync(
            options.workspacePath
        );

        this.autoCheckpoint =
            options.autoCheckpoint === true;

        this.autoIncludeNewFiles = validateNewFileSelection(options.autoIncludeNewFiles === undefined ? [] : options.autoIncludeNewFiles);

        this.minimumIntervalMs =
            options.minimumIntervalMs ?? 60000;

        if (
            !Number.isSafeInteger(
                this.minimumIntervalMs
            ) ||
            this.minimumIntervalMs < 0
        ) {
            throw new Error(
                "Invalid minimum checkpoint interval"
            );
        }

        this.adapter = new GrokBuildAdapter({
            ...options,
            workspacePath: this.workspacePath
        });

        this.ingestion = new IngestionService(
            db,
            this.adapter.id,
            this.workspacePath
        );

        this.checkpoints =
            new CheckpointRepository(db);
    }

    private receiptStatus(eventId: string) {
        return this.db.prepare(`
            SELECT status
            FROM agent_event_receipts
            WHERE agent = ?
              AND event_id = ?
        `).get(this.adapter.id, eventId)?.status;
    }

    private captureBeforeFinish(
        event: AgentHookEvent
    ): string {
        if (!this.autoCheckpoint) {
            return "disabled";
        }

        // Derive a stable checkpoint request ID
        // from the original termination event.
        const checkpointEventId = createHash("sha256")
            .update("reclaim-auto-checkpoint:v1\0")
            .update(event.eventId)
            .digest("hex");

        const receipt = this.receiptStatus(
            checkpointEventId
        );

        if (receipt === "applied") {
            return "already-processed";
        }

        if (receipt !== undefined) {
            throw new Error(
                "Previous automatic checkpoint requires review"
            );
        }

        const session = this.db.prepare(`
            SELECT
                sessions.id,
                tasks.workspace_path
            FROM sessions
            JOIN tasks ON tasks.id = sessions.task_id
            WHERE sessions.agent = ?
              AND sessions.external_session_id = ?
              AND sessions.status = 'active'
              AND tasks.status = 'running'
        `).get(
            event.agent,
            event.externalSessionId
        );

        if (!session) {
            return "inactive-session";
        }

        if (
            typeof session.id !== "string" ||
            typeof session.workspace_path !== "string"
        ) {
            throw new Error("Invalid session mapping");
        }

        if (
            relative(
                this.workspacePath,
                session.workspace_path
            ) !== "" ||
            relative(
                this.workspacePath,
                realpathSync(this.workspacePath)
            ) !== ""
        ) {
            throw new Error(
                "Workspace is not authorized"
            );
        }

        const workspace = inspectWorkspace(
            this.workspacePath
        );

        if (
            relative(
                this.workspacePath,
                workspace.root
            ) !== ""
        ) {
            throw new Error(
                "Workspace is not authorized"
            );
        }

        const previous = this.checkpoints
            .findBySession(session.id)
            .at(-1);

        if (
            previous &&
            previous.baseCommit !== workspace.headCommit
        ) {
            return "base-commit-changed";
        }

        const hasStagedChanges =
            workspace.changes.some(change =>
                !change.untracked &&
                change.indexStatus !== " "
            );

        if (hasStagedChanges) {
            return "staged-changes";
        }

        const reference =
            previous?.snapshotCommit ??
            workspace.headCommit;

        // Tracked differences are a cheap preflight; explicitly selected
        // untracked files are not necessarily shown by git diff.
        // The snapshot engine compares the actual candidate tree under lock.
        const trackedFiles = new Set(runGit(this.workspacePath, [
            "ls-tree", "-r", "--name-only", "-z", workspace.headCommit
        ]).split("\0").filter(Boolean));
        const changedFiles = runGit(
            this.workspacePath,
            [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--name-only",
                "-z",
                reference,
                "--"
            ]
        ).split("\0").filter(Boolean);

        const decision = evaluateCheckpointPolicy({
            enabled: this.autoCheckpoint,
            active: true,

            hasChanges: changedFiles.some(path => trackedFiles.has(path)) || this.autoIncludeNewFiles.length > 0,

            hasStagedChanges,

            lastCheckpointAt:
                previous?.createdAt ?? null,

            nowMs: Date.now(),

            minimumIntervalMs:
                this.minimumIntervalMs
        });

        if (decision !== "capture") {
            return decision;
        }

        const result = this.ingestion.ingest({
            eventId: checkpointEventId,
            agent: event.agent,
            externalSessionId:
                event.externalSessionId,

            occurredAt: event.occurredAt,

            type: "checkpoint.requested",
            label: "Automatic session-end checkpoint"
        }, {
            approveCheckpoint: true,
            automaticCapture: {
                includeNewFiles: this.autoIncludeNewFiles,
                comparisonCommit: reference,
                expectedBaseCommit: workspace.headCommit
            }
        });

        if (result.status === "needs-review") {
            throw new Error(
                "Automatic checkpoint requires review"
            );
        }

        if (result.status === "duplicate") return "already-processed";
        return result.result.status === "checkpoint-unchanged" ? "no-changes" : "captured";
    }

    process(input: unknown) {
        const event = normalizeAgentEvent(
            this.adapter,
            input
        );

        if (event === null) {
            return {
                status: "ignored" as const
            };
        }

        let checkpoint = "not-applicable";

        // Do not capture additional snapshots when the
        // termination event has already been claimed.
        if (
            event.type === "run.finished" &&
            this.receiptStatus(event.eventId) === undefined
        ) {
            try {
                checkpoint = this.captureBeforeFinish(event);
            } catch {
                // Capture is best-effort. A failed or uncertain snapshot
                // must not suppress a genuine session termination.
                // Keep existing receipts and references for reconciliation.
                checkpoint = "failed";
            }
        }

        // Do not catch lifecycle failures here. Ingestion must preserve
        // its unresolved receipt and report any termination failure.
        const ingestion = this.ingestion.ingest(event, {
            automaticCheckpointFailed: checkpoint === "failed"
        });

        return {
            status: "handled" as const,
            checkpoint,
            ingestion
        };
    }
}
