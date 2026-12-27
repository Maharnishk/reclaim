
import type { DatabaseSync } from "node:sqlite";
import { assertGitEnvironment } from "../core/security/git-environment.js";

import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";

import { parseAgentEvent } from
    "../core/agent/adapter.js";

import { inspectWorkspace } from
    "../core/checkpoint/workspace.js";

import { StateService } from
    "./state-service.js";

import { CheckpointService } from
    "./checkpoint-service.js";

import { SessionRepository } from
    "./repositories/session-repository.js";

import { AttemptRepository } from
    "./repositories/attempt-repository.js";

import { TaskRepository } from
    "./repositories/task-repository.js";

import type {
    AgentLifecycleResult,
    LifecycleOptions
} from "../types/agent-lifecycle.js";

export class AgentLifecycleService {
    private readonly state: StateService;
    private readonly checkpoints: CheckpointService;
    private readonly sessions: SessionRepository;
    private readonly attempts: AttemptRepository;
    private readonly tasks: TaskRepository;

    private readonly workspacePath: string;

    constructor(
        private readonly db: DatabaseSync,
        private readonly trustedAgent: string,
        approvedWorkspace: string
    ) {
        if (!trustedAgent.trim()) {
            throw new Error(
                "Trusted agent identifier is required"
            );
        }

        if (!isAbsolute(approvedWorkspace)) {
            throw new Error(
                "Approved workspace must be absolute"
            );
        }

        this.workspacePath =
            realpathSync(approvedWorkspace);

        this.state = new StateService(db);

        this.checkpoints =
            new CheckpointService(db);

        this.sessions =
            new SessionRepository(db);

        this.attempts =
            new AttemptRepository(db);

        this.tasks =
            new TaskRepository(db);

        this.verifyRepository();
    }

    private assertWorkspace(path: string): void {
        // Reject unrelated paths before accessing them.
        if (
            !isAbsolute(path) ||
            relative(this.workspacePath, path) !== ""
        ) {
            throw new Error("Workspace is not authorized");
        }

        const resolved = realpathSync(path);

        if (
            relative(this.workspacePath, resolved) !== ""
        ) {
            throw new Error("Workspace is not authorized");
        }
    }

    private verifyRepository(): void {
        assertGitEnvironment();

        this.assertWorkspace(this.workspacePath);

        const workspace = inspectWorkspace(
            this.workspacePath
        );

        this.assertWorkspace(workspace.root);
    }

    private findExternalSession(
        externalSessionId: string
    ) {
        const rows = this.db.prepare(`
            SELECT id
            FROM sessions
            WHERE agent = ?
              AND external_session_id = ?
            LIMIT 2
        `).all(
            this.trustedAgent,
            externalSessionId
        );

        if (rows.length > 1) {
            throw new Error(
                "Ambiguous external session mapping"
            );
        }

        const id = rows[0]?.id;

        if (id === undefined) {
            return null;
        }

        if (typeof id !== "string") {
            throw new Error(
                "Invalid session identifier"
            );
        }

        const session = this.sessions.findById(id);

        if (!session) {
            throw new Error("Session not found");
        }

        return session;
    }

    process(
        input: unknown,
        options: LifecycleOptions = {}
    ): AgentLifecycleResult {
        const event = parseAgentEvent(input);

        if (event.agent !== this.trustedAgent) {
            throw new Error("Agent is not authorized");
        }

        // START EXECUTION
        if (event.type === "run.started") {
            this.assertWorkspace(
                event.workspacePath
            );

            this.verifyRepository();

            if (
                this.findExternalSession(
                    event.externalSessionId
                )
            ) {
                throw new Error(
                    "External session already exists"
                );
            }

            const run = this.state.startRun(
                event.title,
                event.description,
                this.workspacePath,
                this.trustedAgent,
                event.externalSessionId,
                event.occurredAt
            );

            return {
                eventId: event.eventId,
                status: "started",
                taskId: run.task.id,
                sessionId: run.session.id,
                attemptId: run.attempt.id
            };
        }

        // RESOLVE EXISTING EXECUTION
        const session = this.findExternalSession(
            event.externalSessionId
        );

        if (!session) {
            throw new Error(
                "External session not found"
            );
        }

        if (session.status !== "active") {
            throw new Error(
                "Agent session is not active"
            );
        }

        const task = this.tasks.findById(
            session.taskId
        );

        if (!task || task.status !== "running") {
            throw new Error(
                "Task is not running"
            );
        }

        this.assertWorkspace(task.workspacePath);

        const runningAttempts =
            this.attempts.findBySession(session.id)
                .filter(
                    attempt =>
                        attempt.status === "running"
                );

        if (runningAttempts.length !== 1) {
            throw new Error(
                "Expected exactly one running attempt"
            );
        }

        const attempt = runningAttempts[0]!;

        const identifiers = {
            eventId: event.eventId,
            taskId: task.id,
            sessionId: session.id,
            attemptId: attempt.id
        };

        // CAPTURE CHECKPOINT
        if (event.type === "checkpoint.requested") {
            if (options.approveCheckpoint !== true) {
                throw new Error(
                    "Checkpoint requires developer approval"
                );
            }

            this.verifyRepository();

            const capture = options.automaticCapture;
            const checkpoint = capture
                ? this.checkpoints.captureIfChanged(
                    session.id, attempt.id, event.label,
                    { includeNewFiles: capture.includeNewFiles },
                    capture.comparisonCommit, capture.expectedBaseCommit
                )
                : this.checkpoints.capture(session.id, attempt.id, event.label);
            if (!checkpoint) {
                return { ...identifiers, status: "checkpoint-unchanged" };
            }

            return {
                ...identifiers,
                status: "checkpoint-created",
                checkpointId: checkpoint.id
            };
        }

        // FINISH EXECUTION
        switch (event.outcome) {
            case "completed":
                this.state.completeRun(
                    session.id,
                    attempt.id
                );
                break;

            case "failed":
                this.state.failRun(
                    session.id,
                    attempt.id,
                    event.failureReason
                );
                break;

            case "interrupted":
                this.state.interruptRun(
                    session.id,
                    attempt.id,
                    "Execution interrupted",
                    options.automaticCheckpointFailed === true
                );
                break;

            case "cancelled":
                this.state.cancelRun(
                    session.id,
                    attempt.id
                );
                break;
        }

        return {
            ...identifiers,
            status: "finished",
            outcome: event.outcome
        };
    }
}
