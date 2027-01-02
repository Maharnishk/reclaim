import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { SCHEMA, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V5, MIGRATION_V6 } from "../src/storage/schema.js";
import { StateService } from "../src/storage/state-service.js";
import { TaskContinuationService, inspectContinuation } from "../src/storage/task-continuation.js";
import { GrokHookService } from "../src/adapters/grok-build/hook-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { createProgram } from "../src/cli/program.js";

const approval = { approved: true, offline: true };
describe("Developer-approved task continuation", () => {
    let root: string;
    let db: DatabaseSync;
    let state: StateService;
    let continuation: TaskContinuationService;
    let hook: GrokHookService;
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-continuation-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(root,"feature.ts"), "export const value = 1;\n");
        runGit(root,["add","feature.ts"]);
        runGit(root,["-c","user.name=RECLAIM Test","-c","user.email=test@example.com","-c","commit.gpgsign=false","commit","-m","Initial"]);
        db = openDatabase(":memory:");
        state = new StateService(db);
        continuation = new TaskContinuationService(db);
        hook = new GrokHookService(db,{workspacePath:root,title:"New hook title",description:"New hook description",autoCheckpoint:false});
    });
    afterEach(() => { try { db.close(); } finally { rmSync(root,{recursive:true,force:true}); } });
    function previous() {
        const run = state.startRun("Original task","Original objective",root,"grok-build","previous-session");
        state.interruptRun(run.session.id,run.attempt.id);
        return run;
    }
    function event(id: string, timestamp = new Date().toISOString(), end = false) {
        return { hookEventName:end?"session_end":"session_start", sessionId:id, workspaceRoot:root, timestamp };
    }
    function count(table: "tasks"|"sessions"|"attempts"|"checkpoints") {
        return db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count;
    }
    it("continues the original task once, preserves checkpoint history, and records later termination", () => {
        const run = state.startRun("Original task","Original objective",root,"grok-build","previous-session");
        writeFileSync(join(root,"feature.ts"),"export const value = 2;\n");
        const cp = new CheckpointService(db).capture(run.session.id,run.attempt.id,"Previous checkpoint");
        state.interruptRun(run.session.id,run.attempt.id);
        const request = continuation.arm(root,run.task.id,approval);
        const start = event("next-session");
        hook.process(start);
        expect(count("tasks")).toBe(1);
        expect(count("sessions")).toBe(2);
        expect(count("attempts")).toBe(2);
        expect(count("checkpoints")).toBe(1);
        expect(db.prepare("SELECT id FROM checkpoints").get()?.id).toBe(cp.id);
        expect(db.prepare("SELECT status FROM sessions WHERE id=?").get(run.session.id)?.status).toBe("interrupted");
        const resumed = db.prepare("SELECT id,task_id,status FROM sessions WHERE external_session_id='next-session'").get();
        expect(resumed).toMatchObject({task_id:run.task.id,status:"active"});
        expect(db.prepare("SELECT objective FROM attempts WHERE session_id=?").get(String(resumed?.id))?.objective).toBe("Original objective");
        const history = db.prepare("SELECT metadata FROM events WHERE session_id=? AND type='session.started'").get(String(resumed?.id));
        expect(JSON.parse(String(history?.metadata))).toMatchObject({continuationRequestId:request.requestId,taskId:run.task.id});
        expect(inspectContinuation(db,root)).toBeNull();
        hook.process(start);
        expect(count("sessions")).toBe(2);
        hook.process(event("next-session",new Date().toISOString(),true));
        expect(db.prepare("SELECT status FROM tasks WHERE id=?").get(run.task.id)?.status).toBe("interrupted");
        hook.process(event("unrelated-session"));
        expect(count("tasks")).toBe(2);
    });
    it("requires explicit approval and offline confirmation and rejects ineligible tasks", () => {
        const run = state.startRun("Running","Objective",root,"grok-build");
        expect(()=>continuation.arm(root,run.task.id,{approved:false,offline:true})).toThrow("approval");
        expect(()=>continuation.arm(root,run.task.id,{approved:true,offline:false})).toThrow("offline");
        expect(()=>continuation.arm(root,run.task.id,approval)).toThrow("not eligible");
        state.completeRun(run.session.id,run.attempt.id);
        expect(()=>continuation.arm(root,run.task.id,approval)).toThrow("not eligible");
        const other = state.startRun("Other agent","Objective",root,"other-agent");
        state.failRun(other.session.id,other.attempt.id,"Failed");
        expect(()=>continuation.arm(root,other.task.id,approval)).toThrow("no prior Grok session");
        expect(inspectContinuation(db,root)).toBeNull();
    });
    it("does not infer continuation from raw hook fields or task names", () => {
        const run = previous();
        hook.process({...event("unapproved-session"),continueTaskId:run.task.id,taskId:run.task.id});
        expect(count("tasks")).toBe(2);
        expect(db.prepare("SELECT status FROM tasks WHERE id=?").get(run.task.id)?.status).toBe("interrupted");
    });
    it("rejects a second request and requires exact request identity for cancellation", () => {
        const run = previous();
        const request = continuation.arm(root,run.task.id,approval);
        expect(()=>continuation.arm(root,run.task.id,approval)).toThrow("cancel it first");
        expect(()=>continuation.cancel(root,request.requestId,false)).toThrow("approval");
        expect(()=>continuation.cancel(root,"wrong-request",true)).toThrow("changed or not found");
        expect(continuation.cancel(root,request.requestId,true).status).toBe("cancelled");
        hook.process(event("ordinary-session"));
        expect(count("tasks")).toBe(2);
    });
    it("fails closed for stale and expired events without consuming approval", () => {
        const run = previous();
        const request = continuation.arm(root,run.task.id,approval);
        expect(()=>hook.process(event("stale-session",new Date(Date.parse(request.armedAt)-1).toISOString()))).toThrow("outside approval window");
        expect(inspectContinuation(db,root)?.requestId).toBe(request.requestId);
        db.prepare("UPDATE task_continuation_requests SET expires_at=?").run(new Date(Date.now()-1000).toISOString());
        expect(inspectContinuation(db,root)?.status).toBe("expired");
        expect(()=>hook.process(event("expired-session"))).toThrow("expired");
        expect(count("sessions")).toBe(1);
    });
    it("rejects a task that changed after approval even if interrupted again", () => {
        const run = previous();
        const request = continuation.arm(root,run.task.id,approval);
        const other = state.retryRun(run.task.id,"grok-build");
        state.interruptRun(other.session.id,other.attempt.id);
        expect(()=>hook.process(event("changed-task"))).toThrow("changed after continuation approval");
        expect(inspectContinuation(db,root)?.requestId).toBe(request.requestId);
        expect(count("sessions")).toBe(2);
    });
    it("rolls back the new execution and preserves approval on database failure", () => {
        const run = previous();
        const request = continuation.arm(root,run.task.id,approval);
        db.exec("CREATE TRIGGER fail_continuation BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
        const start = event("failed-continuation");
        expect(()=>hook.process(start)).toThrow("fixture failure");
        expect(inspectContinuation(db,root)?.requestId).toBe(request.requestId);
        expect(count("sessions")).toBe(1);
        expect(count("attempts")).toBe(1);
        expect(db.prepare("SELECT status FROM tasks WHERE id=?").get(run.task.id)?.status).toBe("interrupted");
        expect(db.prepare("SELECT status FROM agent_event_receipts WHERE external_session_id=?").get(start.sessionId)?.status).toBe("uncertain");
        db.exec("DROP TRIGGER fail_continuation;");
        expect(hook.process(start)).toMatchObject({status:"handled"});
        expect(count("sessions")).toBe(1);
    });
    it("persists approval across connections and refuses other workspace ownership", () => {
        const path = join(root,"continuation.db");
        const first = openDatabase(path);
        let taskId: string;
        try {
            const service = new StateService(first);
            const run = service.startRun("Persistent task","Objective",root,"grok-build","old-persistent");
            service.failRun(run.session.id,run.attempt.id,"Failed");
            taskId = run.task.id;
            new TaskContinuationService(first).arm(root,taskId,approval);
        } finally { first.close(); }
        const second = openDatabase(path);
        const otherRoot = realpathSync(mkdtempSync(join(tmpdir(),"reclaim-other-workspace-")));
        try {
            runGit(otherRoot,["init","-b","main"]);
            writeFileSync(join(otherRoot,"fixture.ts"),"export const value = 1;\n");
            runGit(otherRoot,["add","fixture.ts"]);
            runGit(otherRoot,["-c","user.name=RECLAIM Test","-c","user.email=test@example.com","-c","commit.gpgsign=false","commit","-m","Initial"]);
            expect(()=>new TaskContinuationService(second).arm(otherRoot,taskId,approval)).toThrow("does not belong");
            new GrokHookService(second,{workspacePath:otherRoot,title:"Other",description:"Other task"})
                .process({...event("other-workspace-session"),workspaceRoot:otherRoot});
            expect(inspectContinuation(second,root)?.taskId).toBe(taskId);
            new GrokHookService(second,{workspacePath:root,title:"Resume",description:"Resume task"}).process(event("persistent-next"));
            expect(second.prepare("SELECT task_id FROM sessions WHERE external_session_id='persistent-next'").get()?.task_id).toBe(taskId);
            expect(inspectContinuation(second,root)).toBeNull();
        } finally { second.close(); rmSync(otherRoot,{recursive:true,force:true}); }
    });
    it("does not replay a consumed continuation when receipt finalization fails", () => {
        const run = previous();
        continuation.arm(root,run.task.id,approval);
        db.exec(`CREATE TRIGGER fail_receipt BEFORE UPDATE ON agent_event_receipts WHEN NEW.status='applied'
            BEGIN SELECT RAISE(ABORT,'receipt finalization fixture'); END;`);
        const start = event("uncertain-finalization");
        expect(()=>hook.process(start)).toThrow("receipt finalization fixture");
        expect(inspectContinuation(db,root)).toBeNull();
        expect(count("sessions")).toBe(2);
        expect(db.prepare("SELECT status FROM agent_event_receipts WHERE external_session_id=?").get(start.sessionId)?.status).toBe("uncertain");
        db.exec("DROP TRIGGER fail_receipt;");
        const replay = hook.process(start);
        if (replay.status !== "handled") throw new Error("Unexpected ignored event");
        expect(replay.ingestion.status).toBe("needs-review");
        expect(count("sessions")).toBe(2);
    });
    it("migrates V6 and exposes approved arm, status and cancellation through CLI", () => {
        const path = join(root,"old.db");
        const old = new DatabaseSync(path);
        old.exec(SCHEMA+MIGRATION_V2+MIGRATION_V3+MIGRATION_V4+MIGRATION_V5+MIGRATION_V6+"PRAGMA user_version=6;");
        const oldState = new StateService(old);
        const task = oldState.startRun("Existing","Existing objective",root,"grok-build");
        oldState.failRun(task.session.id,task.attempt.id,"Failed");
        old.close();
        const migrated = openDatabase(path);
        try {
            expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
            expect(migrated.prepare("SELECT id FROM tasks").get()?.id).toBe(task.task.id);
            expect(inspectContinuation(migrated,root)).toBeNull();
        } finally { migrated.close(); }
        function cli(...args:string[]) {
            let out="";
            createProgram({cwd:root,writeOut:s=>{out+=s;}}).parse(args,{from:"user"});
            return out;
        }
        writeFileSync(join(root,".gitignore"),".reclaim/\n");
        cli("init","--title","Fixture","--description","Continuation fixture");
        const local = openDatabase(join(root,".reclaim","reclaim.db"));
        let taskId:string;
        try {
            const service = new StateService(local);
            const run = service.startRun("CLI task","Objective",root,"grok-build");
            service.failRun(run.session.id,run.attempt.id,"Failed");
            taskId=run.task.id;
        } finally {local.close();}
        expect(()=>cli("continue-next-session",taskId)).toThrow("approval");
        const request = JSON.parse(cli("continue-next-session",taskId,"--approve","--confirm-offline"));
        expect(JSON.parse(cli("continuation-status"))).toMatchObject({requestId:request.requestId,taskId,status:"armed"});
        expect(JSON.parse(cli("cancel-continuation",request.requestId,"--approve")).status).toBe("cancelled");
        expect(JSON.parse(cli("continuation-status"))).toEqual({status:"none"});
    });
    it("accepts a task recorded via a non-canonical or symlink alias of the same repository root", () => {
        const nonCanonical = join(root, ".");
        const run = state.startRun("Non-canonical task", "Verify canonical path match", nonCanonical, "grok-build", "noncanon-session");
        state.interruptRun(run.session.id, run.attempt.id);
        const armed = continuation.arm(root, run.task.id, approval);
        expect(armed.taskId).toBe(run.task.id);
        expect(armed.status).toBe("armed");
        expect(continuation.cancel(root, armed.requestId, true).status).toBe("cancelled");

        const aliasParent = mkdtempSync(join(tmpdir(), "reclaim-cont-alias-"));
        const alias = join(aliasParent, "repo-alias");
        try {
            let linked = false;
            try {
                symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
                linked = true;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code !== "EPERM" && code !== "EACCES") throw error;
            }
            if (linked) {
                const aliasRun = state.startRun("Aliased task", "Verify symlink match", alias, "grok-build", "alias-session");
                state.interruptRun(aliasRun.session.id, aliasRun.attempt.id);
                const aliasArmed = continuation.arm(root, aliasRun.task.id, approval);
                expect(aliasArmed.taskId).toBe(aliasRun.task.id);
                expect(aliasArmed.status).toBe("armed");
            }
        } finally {
            rmSync(aliasParent, { recursive: true, force: true });
        }
    });
});
