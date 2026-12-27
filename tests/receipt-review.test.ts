import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { IngestionService } from "../src/storage/ingestion-service.js";
import { ReconciliationService } from "../src/storage/reconciliation-service.js";
import { acknowledgeReceipt } from "../src/storage/receipt-review.js";
import { workspaceLockPath, withWorkspaceLock } from "../src/core/security/workspace-lock.js";
import { inspectOperationLock, releaseAbandonedLock } from "../src/core/security/lock-recovery.js";
import { SCHEMA, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4 } from "../src/storage/schema.js";
import { createProgram } from "../src/cli/program.js";

describe("Offline reconciliation maintenance", () => {
    let root: string;
    let db: DatabaseSync;
    const event = {
        agent: "test-agent", eventId: "end-1", externalSessionId: "missing-session",
        occurredAt: "2026-12-25T00:00:00.000Z", type: "run.finished", outcome: "completed"
    };
    const approved = { approved: true, offline: true };
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-review-")));
        runGit(root, ["init", "-b", "main"]);
        writeFileSync(join(root, ".gitignore"), ".reclaim/\n");
        runGit(root, ["add", ".gitignore"]);
        runGit(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture"]);
        db = openDatabase(join(root, ".reclaim", "reclaim.db"));
    });
    afterEach(() => {
        try { db?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
    });
    function inspect() { return new ReconciliationService(db).inspect(root); }
    function unresolved() {
        const ingestion = new IngestionService(db, event.agent, root);
        expect(() => ingestion.ingest(event)).toThrow("External session not found");
        const receipt = inspect().unresolvedReceipts[0];
        if (!receipt || typeof receipt.updatedAt !== "string") throw new Error("Missing fixture receipt");
        return { ingestion, input: { ...approved, agent: event.agent, eventId: event.eventId,
            status: "uncertain", updatedAt: receipt.updatedAt, reason: "Inspected missing fixture session" } };
    }
    it("acknowledges an unresolved receipt without changing or replaying it", () => {
        const { ingestion, input } = unresolved();
        const before = db.prepare("SELECT * FROM agent_event_receipts").get();
        expect(acknowledgeReceipt(db, input)).toMatchObject({ status: "acknowledged", replayAllowed: false });
        expect(inspect().unresolvedReceipts).toEqual([]);
        expect(inspect().reviewedReceipts).toHaveLength(1);
        expect(db.prepare("SELECT * FROM agent_event_receipts").get()).toEqual(before);
        expect(ingestion.ingest(event)).toMatchObject({ status: "needs-review", acknowledged: true });
        expect(() => ingestion.ingest({ ...event, outcome: "cancelled" })).toThrow("Conflicting payload");
        expect(db.prepare("SELECT COUNT(*) AS count FROM tasks").get()?.count).toBe(0);
    });
    it("requires approval and offline confirmation and rejects stale or duplicate review", () => {
        const { input } = unresolved();
        expect(() => acknowledgeReceipt(db, { ...input, approved: false })).toThrow("approval");
        expect(() => acknowledgeReceipt(db, { ...input, offline: false })).toThrow("offline");
        expect(() => acknowledgeReceipt(db, { ...input, updatedAt: "stale" })).toThrow("changed");
        expect(() => acknowledgeReceipt(db, { ...input, reason: " " })).toThrow("Invalid");
        acknowledgeReceipt(db, input);
        expect(() => acknowledgeReceipt(db, input)).toThrow("already acknowledged");
        expect(inspect().reviewedReceipts).toHaveLength(1);
    });
    it("does not hide a receipt that changes after review", () => {
        const { input } = unresolved();
        acknowledgeReceipt(db, input);
        db.prepare("UPDATE agent_event_receipts SET updated_at = ? WHERE event_id = ?").run("changed", event.eventId);
        expect(inspect().unresolvedReceipts).toHaveLength(1);
        expect(inspect().reviewedReceipts).toHaveLength(1);
    });
    it("releases only an explicitly inspected empty lock", () => {
        const path = workspaceLockPath(root);
        mkdirSync(path);
        const token = inspect().lock.token;
        if (!token) throw new Error("Missing lock token");
        expect(() => releaseAbandonedLock(root, token, { ...approved, offline: false })).toThrow("offline");
        expect(() => releaseAbandonedLock(root, "stale", approved)).toThrow("inspect again");
        expect(existsSync(path)).toBe(true);
        expect(releaseAbandonedLock(root, token, approved).status).toBe("released");
        expect(existsSync(path)).toBe(false);
        expect(withWorkspaceLock(root, () => "ok")).toBe("ok");
    });
    it("preserves nonempty and unexpected lock paths", () => {
        const path = workspaceLockPath(root);
        mkdirSync(path);
        const token = inspectOperationLock(path).token;
        if (!token) throw new Error("Missing token");
        writeFileSync(join(path, "owner.txt"), "preserve");
        expect(inspectOperationLock(path).token).toBeNull();
        expect(() => releaseAbandonedLock(root, token, approved)).toThrow("inspect again");
        expect(existsSync(join(path, "owner.txt"))).toBe(true);
        rmSync(path, { recursive: true });
        writeFileSync(path, "preserve");
        expect(inspectOperationLock(path).status).toBe("unexpected-path");
        expect(() => releaseAbandonedLock(root, token, approved)).toThrow("inspect again");
        expect(existsSync(path)).toBe(true);
    });
    it("migrates an existing V4 receipt without losing it", () => {
        const path = join(root, "legacy.db");
        const old = new DatabaseSync(path);
        try {
            old.exec(SCHEMA); old.exec(MIGRATION_V2); old.exec(MIGRATION_V3); old.exec(MIGRATION_V4);
            old.exec("PRAGMA user_version=4;");
            old.prepare(`INSERT INTO agent_event_receipts (agent,event_id,external_session_id,event_type,payload_hash,status,received_at,updated_at)
                VALUES ('test-agent','old','session','run.finished','hash','uncertain','old','old')`).run();
        } finally { old.close(); }
        const migrated = openDatabase(path);
        try {
            expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
            expect(migrated.prepare("SELECT status FROM agent_event_receipts").get()?.status).toBe("uncertain");
            expect(migrated.prepare("SELECT COUNT(*) AS count FROM agent_receipt_reviews").get()?.count).toBe(0);
        } finally { migrated.close(); }
    });
    it("requires explicit CLI approval and accepts a reviewed receipt", async () => {
        const { input } = unresolved();
        let output = "";
        const execute = (args: string[]) => createProgram({ cwd: root, writeOut: text => { output += text; } }).parseAsync(args, { from: "user" });
        const args = ["acknowledge-receipt", "--agent", input.agent, "--event", input.eventId, "--status", input.status,
            "--updated-at", input.updatedAt, "--reason", input.reason];
        await expect(execute(args)).rejects.toThrow("approval");
        await execute([...args, "--approve", "--confirm-offline"]);
        expect(JSON.parse(output).status).toBe("acknowledged");
        expect(inspect().reviewedReceipts).toHaveLength(1);
    });
    it("requires explicit approval to release a lock through the CLI", async () => {
        const path = workspaceLockPath(root);
        mkdirSync(path);
        const token = inspect().lock.token;
        if (!token) throw new Error("Missing lock token");
        let output = "";
        const execute = (args: string[]) => createProgram({ cwd: root, writeOut: text => { output += text; } }).parseAsync(args, { from: "user" });
        const args = ["release-lock", "--token", token];
        await expect(execute(args)).rejects.toThrow("approval");
        expect(existsSync(path)).toBe(true);
        await execute([...args, "--approve", "--confirm-offline"]);
        expect(JSON.parse(output).status).toBe("released");
        expect(existsSync(path)).toBe(false);
    });

});
