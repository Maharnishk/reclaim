import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "./transaction.js";

export interface ReceiptReviewInput {
    agent: string;
    eventId: string;
    status: string;
    updatedAt: string;
    reason: string;
    approved: boolean;
    offline: boolean;
}

// Acknowledgment is an audit record, not a statement that the event succeeded.
// The original receipt remains immutable and prevents replay.
export function acknowledgeReceipt(db: DatabaseSync, input: ReceiptReviewInput) {
    if (input.approved !== true || input.offline !== true) {
        throw new Error("Explicit approval and offline confirmation required");
    }
    const reason = input.reason.trim();
    if (!input.agent || input.agent.length > 100 || !input.eventId || input.eventId.length > 200 ||
        !input.updatedAt || input.updatedAt.length > 100 || !reason || reason.length > 1000 ||
        [input.agent, input.eventId, input.updatedAt, reason].some(value => value.includes("\0")) ||
        (input.status !== "processing" && input.status !== "uncertain")) {
        throw new Error("Invalid receipt review input");
    }
    return withTransaction(db, () => {
        const receipt = db.prepare(`SELECT status, updated_at FROM agent_event_receipts
            WHERE agent = ? AND event_id = ?`).get(input.agent, input.eventId);
        if (!receipt || receipt.status !== input.status || receipt.updated_at !== input.updatedAt) {
            throw new Error("Receipt changed or not found; inspect again");
        }
        const reviewedAt = new Date().toISOString();
        const inserted = db.prepare(`INSERT INTO agent_receipt_reviews
            (agent, event_id, observed_status, observed_updated_at, reason, reviewed_at)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
            input.agent, input.eventId, input.status, input.updatedAt, reason, reviewedAt
        );
        if (Number(inserted.changes) !== 1) throw new Error("Receipt already acknowledged");
        return { status: "acknowledged" as const, agent: input.agent, eventId: input.eventId,
            observedStatus: input.status, observedUpdatedAt: input.updatedAt, reason, reviewedAt,
            replayAllowed: false as const };
    });
}
