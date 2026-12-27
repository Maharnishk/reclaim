
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

import { parseAgentEvent } from
    "../core/agent/adapter.js";

import { AgentLifecycleService } from
    "./agent-lifecycle-service.js";

import type { LifecycleOptions } from
    "../types/agent-lifecycle.js";

import type { IngestionResult } from
    "../types/ingestion.js";

export class IngestionService {
    private readonly lifecycle: AgentLifecycleService;

    constructor(
        private readonly db: DatabaseSync,
        private readonly trustedAgent: string,
        approvedWorkspace: string
    ) {
        this.lifecycle = new AgentLifecycleService(
            db,
            trustedAgent,
            approvedWorkspace
        );
    }

    ingest(
        input: unknown,
        options: LifecycleOptions = {}
    ): IngestionResult {
        const event = parseAgentEvent(input);

        if (event.agent !== this.trustedAgent) {
            throw new Error("Agent is not authorized");
        }

        // Ingestion must own the transaction boundary.
        if (this.db.isTransaction) {
            throw new Error(
                "Cannot ingest inside an existing transaction"
            );
        }

        // Do not consume unapproved checkpoint requests.
        if (
            event.type === "checkpoint.requested" &&
            options.approveCheckpoint !== true
        ) {
            throw new Error(
                "Checkpoint requires developer approval"
            );
        }

        // Hash the validated, normalized payload.
        const payloadHash = createHash("sha256")
            .update("reclaim-agent-event:v1\0")
            .update(JSON.stringify(event))
            .digest("hex");

        const now = new Date().toISOString();

        // Atomically claim the event.
        const claim = this.db.prepare(`
            INSERT INTO agent_event_receipts (
                agent,
                event_id,
                external_session_id,
                event_type,
                payload_hash,
                status,
                received_at,
                updated_at
            )
            VALUES (?, ?, ?, ?, ?, 'processing', ?, ?)
            ON CONFLICT(agent, event_id) DO NOTHING
        `).run(
            event.agent,
            event.eventId,
            event.externalSessionId,
            event.type,
            payloadHash,
            now,
            now
        );

        // An existing receipt means this event ID
        // has already been claimed.
        if (Number(claim.changes) === 0) {
            const receipt = this.db.prepare(`
                SELECT payload_hash, status, updated_at
                FROM agent_event_receipts
                WHERE agent = ?
                  AND event_id = ?
            `).get(
                event.agent,
                event.eventId
            );

            if (!receipt) {
                throw new Error(
                    "Event receipt unavailable"
                );
            }

            if (receipt.payload_hash !== payloadHash) {
                throw new Error(
                    "Conflicting payload for existing event ID"
                );
            }

            if (receipt.status === "applied") {
                return {
                    status: "duplicate",
                    eventId: event.eventId
                };
            }

            if (
                receipt.status === "processing" ||
                receipt.status === "uncertain"
            ) {
                if (typeof receipt.updated_at !== "string") throw new Error("Invalid receipt timestamp");
                const reviewed = this.db.prepare(`
                    SELECT 1 FROM agent_receipt_reviews
                    WHERE agent = ? AND event_id = ? AND observed_status = ?
                      AND observed_updated_at = ?
                `).get(event.agent, event.eventId, receipt.status, receipt.updated_at);
                return {
                    ...(reviewed ? { acknowledged: true as const } : {}),
                    status: "needs-review",
                    eventId: event.eventId,
                    receiptStatus: receipt.status
                };
            }

            throw new Error("Invalid receipt status");
        }

        // Only a newly claimed event reaches this point.
        try {
            const result = this.lifecycle.process(
                event,
                options
            );

            const updated = this.db.prepare(`
                UPDATE agent_event_receipts
                SET status = 'applied',
                    updated_at = ?
                WHERE agent = ?
                  AND event_id = ?
                  AND status = 'processing'
            `).run(
                new Date().toISOString(),
                event.agent,
                event.eventId
            );

            if (Number(updated.changes) !== 1) {
                throw new Error(
                    "Unable to finalize event receipt"
                );
            }

            return {
                status: "processed",
                eventId: event.eventId,
                result
            };

        } catch (error) {
            // Do not assume lifecycle side effects
            // were rolled back.
            try {
                this.db.prepare(`
                    UPDATE agent_event_receipts
                    SET status = 'uncertain',
                        updated_at = ?
                    WHERE agent = ?
                      AND event_id = ?
                      AND status = 'processing'
                `).run(
                    new Date().toISOString(),
                    event.agent,
                    event.eventId
                );
            } catch (receiptError) {
                throw new AggregateError(
                    [error, receiptError],
                    "Event processing and receipt update failed"
                );
            }

            throw error;
        }
    }
}
