import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runGit } from "../src/core/checkpoint/git.js";
import { openDatabase } from "../src/storage/database.js";
import { StateService } from "../src/storage/state-service.js";
import { CheckpointService } from "../src/storage/checkpoint-service.js";
import { CheckpointRetentionService } from "../src/storage/checkpoint-retention.js";
import { CheckpointRepairService } from "../src/storage/checkpoint-repair.js";
import { ReconciliationService } from "../src/storage/reconciliation-service.js";
import { RecoveryService } from "../src/storage/recovery-service.js";
import { RankingService } from "../src/storage/ranking-service.js";
import { SCHEMA, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V5 } from "../src/storage/schema.js";

const approval = {approved:true, offline:true};
const prefix = "refs/reclaim/checkpoints/";
describe("Checkpoint retention", () => {
    let root: string, db: DatabaseSync, service: CheckpointRetentionService;
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-retention-")));
        runGit(root, ["init", "-b", "main"]);
        runGit(root, ["config", "core.autocrlf", "false"]);
        writeFileSync(join(root,"feature.txt"), "original\n");
        writeFileSync(join(root,".gitignore"), ".reclaim/\n");
        runGit(root,["add","."]);
        runGit(root,["-c","user.name=Test","-c","user.email=test@example.com","-c","commit.gpgsign=false","commit","-m","Fixture"]);
        db = openDatabase(":memory:"); service = new CheckpointRetentionService(db);
    });
    afterEach(() => { try {db?.close();} finally {rmSync(root,{recursive:true,force:true});} });
    function pair(finish = true) {
        const state = new StateService(db);
        const run = state.startRun("Fixture", "Retention",root,"test-agent");
        const capture = new CheckpointService(db);
        writeFileSync(join(root,"feature.txt"),"first\n");
        const first = capture.capture(run.session.id,run.attempt.id,"First");
        writeFileSync(join(root,"feature.txt"),"second\n");
        const second = capture.capture(run.session.id,run.attempt.id,"Second");
        const age = db.prepare("UPDATE checkpoints SET created_at=? WHERE id=?");
        age.run("2000-01-01T00:00:00.000Z",first.id); age.run("2000-01-02T00:00:00.000Z",second.id);
        if (finish) state.completeRun(run.session.id,run.attempt.id);
        return {first,second,run};
    }
    function candidate(id:string) {return service.preview(root).checkpoints.find(c=>c.checkpointId===id);}
    it("previews older candidates without mutating Git or SQLite",()=>{
        const {first,second}=pair();
        expect(candidate(first.id)).toMatchObject({eligible:true,status:"available"});
        expect(candidate(second.id)?.reasons).toContain("latest-available-in-attempt");
        expect(db.prepare("SELECT COUNT(*) AS count FROM checkpoint_retention").get()?.count).toBe(0);
        expect(runGit(root,["rev-parse",prefix+first.id]).trim()).toBe(first.snapshotCommit);
    });
    it("pins and unpins with explicit approval",()=>{
        const {first}=pair();
        expect(()=>service.setPinned(root,first.id,first.snapshotCommit,true,{approved:false,offline:true})).toThrow("approval");
        service.setPinned(root,first.id,first.snapshotCommit,true,approval);
        expect(candidate(first.id)?.reasons).toContain("pinned");
        expect(()=>service.retire(root,first.id,first.snapshotCommit,approval)).toThrow("pinned");
        service.setPinned(root,first.id,first.snapshotCommit,false,approval);
        expect(candidate(first.id)?.eligible).toBe(true);
    });
    it("preserves running, interrupted and failed tasks",()=>{
        const {first,run}=pair(false);
        expect(candidate(first.id)?.reasons).toContain("active-execution");
        new StateService(db).interruptRun(run.session.id,run.attempt.id);
        expect(candidate(first.id)?.reasons).toContain("task-not-terminal-for-retention");
        db.prepare("UPDATE tasks SET status='failed' WHERE id=?").run(run.task.id);
        expect(()=>service.retire(root,first.id,first.snapshotCommit,approval)).toThrow("task-not-terminal");
    });
    it("protects recent checkpoints and any validation evidence",()=>{
        const {first}=pair();
        db.prepare("UPDATE checkpoints SET created_at=? WHERE id=?").run(new Date().toISOString(),first.id);
        expect(candidate(first.id)?.reasons).toContain("minimum-age-not-met");
        db.prepare(`INSERT INTO validations(id,checkpoint_id,kind,status,source,duration_ms,summary,recorded_at)
            VALUES ('validation',?,'build','failed','reported',0,'fixture','2000-01-01')`).run(first.id);
        expect(candidate(first.id)?.reasons).toContain("validation-evidence");
    });
    it("requires an available newer reference and rejects mismatches",()=>{
        const {first,second}=pair();
        runGit(root,["update-ref","-d",prefix+second.id]);
        expect(candidate(first.id)?.reasons).toContain("no-usable-newer-reference");
        expect(()=>service.retire(root,first.id,first.snapshotCommit,approval)).toThrow("no-usable-newer");
        runGit(root,["update-ref",prefix+second.id,second.snapshotCommit]);
        runGit(root,["update-ref",prefix+first.id,first.baseCommit]);
        expect(()=>service.retire(root,first.id,first.snapshotCommit,approval)).toThrow("mismatched");
        expect(runGit(root,["rev-parse",prefix+first.id]).trim()).toBe(first.baseCommit);
    });
    it("retires only the expected ref, keeps history and prevents recovery or repair",()=>{
        const {first,second,run}=pair();
        const head=runGit(root,["rev-parse","HEAD"]), index=readFileSync(join(root,".git","index"));
        expect(()=>service.retire(root,first.id,first.snapshotCommit,{approved:true,offline:false})).toThrow("offline");
        expect(()=>service.retire(root,first.id,first.baseCommit,approval)).toThrow("expected commit");
        expect(service.retire(root,first.id,first.snapshotCommit,approval).status).toBe("retired");
        expect(db.prepare("SELECT COUNT(*) AS count FROM checkpoints").get()?.count).toBe(2);
        expect(runGit(root,["for-each-ref","--format=%(refname)",prefix]).trim()).toBe(prefix+second.id);
        expect(runGit(root,["rev-parse","HEAD"])).toBe(head);
        expect(readFileSync(join(root,".git","index"))).toEqual(index);
        expect(readFileSync(join(root,"feature.txt"),"utf8")).toBe("second\n");
        expect(()=>new RecoveryService(db).preview(first.id)).toThrow("retired");
        expect(()=>new CheckpointRepairService(db).repairMissingReference(root,{checkpointId:first.id,expectedCommit:first.snapshotCommit,...approval})).toThrow("retired");
        expect(()=>db.prepare(`INSERT INTO validations(id,checkpoint_id,kind,status,source,duration_ms,summary,recorded_at)
            VALUES ('late-validation',?,'build','failed','reported',0,'fixture','2000-01-01')`).run(first.id)).toThrow("retirement prevents");
        expect(new RankingService(db).rankTask(run.task.id).candidates.find(c=>c.checkpoint.id===first.id)?.recommendable).toBe(false);
        const report=new ReconciliationService(db).inspect(root);
        expect(report.checkpoints.missingReferences).toEqual([]);
        expect(report.checkpoints.retiredRecords).toBe(1);
        expect(report.checkpoints.retentionReview).toEqual([]);
    });
    it("resumes explicitly approved pending retirement after reference removal",()=>{
        const {first}=pair();
        db.prepare("INSERT INTO checkpoint_retention VALUES (?,'pending',?,?)").run(first.id,first.snapshotCommit,new Date().toISOString());
        runGit(root,["update-ref","-d",prefix+first.id]);
        expect(new ReconciliationService(db).inspect(root).checkpoints.retentionReview[0]).toMatchObject({checkpointId:first.id,status:"pending",actualCommit:null});
        expect(()=>new RecoveryService(db).preview(first.id)).toThrow("pending");
        expect(service.retire(root,first.id,first.snapshotCommit,approval).status).toBe("retired");
        expect(new ReconciliationService(db).inspect(root).checkpoints.retentionReview).toEqual([]);
    });
    it("migrates V5 without removing checkpoint data",()=>{
        const path=join(root,".reclaim","migration.db");
        // openDatabase creates the directory; build a separate V5 fixture inside it.
        const initial=openDatabase(join(root,".reclaim","init.db")); initial.close();
        const old=new DatabaseSync(path);
        old.exec(SCHEMA+MIGRATION_V2+MIGRATION_V3+MIGRATION_V4+MIGRATION_V5+"PRAGMA user_version=5;");
        const run=new StateService(old).startRun("Existing","Migration",root,"test-agent");
        const checkpoint = new CheckpointService(old).capture(run.session.id,run.attempt.id,"Existing");
        old.close();
        const migrated=openDatabase(path);
        try {
            expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(6);
            expect(migrated.prepare("SELECT id FROM tasks").get()?.id).toBe(run.task.id);
            expect(migrated.prepare("SELECT id FROM checkpoints").get()?.id).toBe(checkpoint.id);
            expect(migrated.prepare("SELECT COUNT(*) AS count FROM checkpoint_retention").get()?.count).toBe(0);
        } finally {migrated.close();}
    });
});
