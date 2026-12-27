import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";
import { MAX_CHANGED_FILE_BYTES, MAX_CHANGED_PATHS, verifyCaptureProtection } from "../src/core/checkpoint/capture-protection.js";
import { openDatabase } from "../src/storage/database.js";
import { GrokHookService } from "../src/adapters/grok-build/hook-service.js";

// Synthetic credential-shaped fixture, not a real credential.
const fixture = "ghp_" + "X".repeat(36);

describe("Checkpoint capture protection", () => {
    let root: string;
    function put(path: string, content: string | Buffer) { writeFileSync(join(root, path), content); }
    function commit() {
        runGit(root, ["add", "."]);
        runGit(root, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "Fixture"]);
    }
    function refs() { return runGit(root, ["for-each-ref", "--format=%(refname)", "refs/reclaim/checkpoints"]).trim(); }
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-protection-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        put("main.ts", "export const value = 1;\n");
        put(".env", "EXAMPLE=baseline\n");
        put(".gitignore", "*.db*\n");
        commit();
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("captures ordinary changes with policy evidence, preserving the index and HEAD", () => {
        const head = runGit(root, ["rev-parse", "HEAD"]);
        const index = readFileSync(join(root, ".git", "index"));
        put("main.ts", "updated\n");
        const snap = createSnapshot(root);
        expect(snap.manifest.protection).toEqual({ policyVersion: 1, scope: "changed-postimages", checkedFiles: 1, checkedBytes: 8 });
        expect(runGit(root, ["show", `${snap.snapshotCommit}:main.ts`])).toBe("updated\n");
        expect(runGit(root, ["rev-parse", "HEAD"])).toBe(head);
        expect(readFileSync(join(root, ".git", "index"))).toEqual(index);
    });
    it("rejects modified sensitive filenames but permits deletion", () => {
        put(".env", "EXAMPLE=changed\n");
        expect(() => createSnapshot(root)).toThrow("sensitive filename");
        expect(refs()).toBe("");
        rmSync(join(root, ".env"));
        expect(createSnapshot(root).manifest.protection?.checkedFiles).toBe(0);
    });
    it("rejects credential-shaped content without including the fixture in the error", () => {
        put("main.ts", fixture);
        let message = "";
        try { createSnapshot(root); } catch (error) { message = String(error); }
        expect(message).toContain("potential credential material");
        expect(message).not.toContain(fixture);
        expect(refs()).toBe("");
    });
    it("rejects private key markers in explicitly selected new files", () => {
        put("feature.ts", "-----BEGIN PRIVATE KEY-----\nsynthetic\n");
        expect(() => createSnapshot(root, { includeNewFiles: ["feature.ts"] })).toThrow("potential credential material");
        expect(refs()).toBe("");
    });
    it("allows small ordinary binary changes but checks binary contents too", () => {
        put("main.ts", Buffer.from([0, 1, 255, 10]));
        expect(createSnapshot(root).manifest.protection?.checkedBytes).toBe(4);
        const before = refs();
        put("main.ts", Buffer.concat([Buffer.from([0, 255]), Buffer.from(fixture), Buffer.from([0])]));
        expect(() => createSnapshot(root)).toThrow("potential credential material");
        expect(refs()).toBe(before);
    });
    it("rejects an oversized tracked blob and publishes no ref", () => {
        put("main.ts", Buffer.alloc(MAX_CHANGED_FILE_BYTES + 1, 65));
        expect(() => createSnapshot(root)).toThrow("changed-file size limit");
        expect(refs()).toBe("");
    });
    it("counts repeated blobs per path against the total change budget", () => {
        for (let i = 0; i < 5; i++) put(`file${i}.txt`, "base\n");
        commit();
        const content = Buffer.alloc(MAX_CHANGED_FILE_BYTES, 65);
        for (let i = 0; i < 5; i++) put(`file${i}.txt`, content);
        expect(() => createSnapshot(root)).toThrow("total changed-content size limit");
        expect(refs()).toBe("");
    }, 30000);
    it("rejects excessive path counts before requesting object contents", () => {
        const oid = "a".repeat(40);
        const raw = Array.from({ length: MAX_CHANGED_PATHS + 1 }, (_, i) => `:100644 100644 ${oid} ${oid} M\0file${i}\0`).join("");
        expect(() => verifyCaptureProtection(root, oid, oid, () => raw)).toThrow("changed-path limit");
    });
    it("records automatic checkpoint rejection and still terminates the session", () => {
        const db = openDatabase(join(root, "state.db"));
        try {
            const hook = new GrokHookService(db, { workspacePath: root, title: "Fixture", description: "Protection", autoCheckpoint: true, minimumIntervalMs: 0 });
            const start = { hookEventName: "session_start", hook_event_name: "SessionStart", sessionId: "protection-session", workspaceRoot: root, timestamp: "2026-12-25T00:00:00Z" };
            hook.process(start);
            put("main.ts", fixture);
            expect(hook.process({ ...start, hookEventName: "session_end", hook_event_name: "SessionEnd", timestamp: "2026-12-25T00:05:00Z" })).toMatchObject({ checkpoint: "failed" });
            expect(db.prepare("SELECT status FROM tasks").get()?.status).toBe("interrupted");
            expect(db.prepare("SELECT COUNT(*) AS count FROM checkpoints").get()?.count).toBe(0);
            const warning = db.prepare("SELECT * FROM events WHERE type = 'checkpoint.failed'").get();
            expect(warning).toBeDefined();
            expect(JSON.stringify(warning)).not.toContain(fixture);
            expect(refs()).toBe("");
        } finally { db.close(); }
    });
});
