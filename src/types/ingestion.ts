
import type {
    AgentLifecycleResult
} from "./agent-lifecycle.js";

export type ReceiptStatus =
    | "processing"
    | "applied"
    | "uncertain";

export type IngestionResult =
    | {
        status: "processed";
        eventId: string;
        result: AgentLifecycleResult;
    }
    | {
        status: "duplicate";
        eventId: string;
    }
    | {
        status: "needs-review";
        eventId: string;
        receiptStatus: "processing" | "uncertain";
        acknowledged?: true;
    };
