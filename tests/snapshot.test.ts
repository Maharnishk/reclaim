
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    readFileSync,
    rmSync,
    unlinkSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";

describe("Git Snapshot Engine", () => {
    let directory: string;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-snapshot-test-")
        );

        runGit(directory, ["init", "-b", "main"]);

        runGit(directory, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );

        runGit(directory, ["add", "test.txt"]);

        runGit(directory, [
            "-c", "user.name=RECLAIM Test",
            "-c", "user.email=test@example.com",
            "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial commit"
        ]);
    });

    afterEach(() => {
        rmSync(directory, {
            recursive: true,
            force: true
        });
    });

    it("captures modified file contents", () => {
        writeFileSync(
            join(directory, "test.txt"),
            "Modified content\n"
        );

        const snapshot = createSnapshot(directory);

        const content = runGit(directory, [
            "show",
            `${snapshot.snapshotCommit}:test.txt`
        ]);

        expect(content.trim()).toBe("Modified content");
    });

    it("does not modify HEAD or branch", () => {
        const before = runGit(directory, [
            "rev-parse", "HEAD"
        ]).trim();

        const snapshot = createSnapshot(directory);

        const after = runGit(directory, [
            "rev-parse", "HEAD"
        ]).trim();

        expect(after).toBe(before);
        expect(snapshot.baseCommit).toBe(before);

        expect(runGit(directory, [
            "branch", "--show-current"
        ]).trim()).toBe("main");
    });

    it("preserves staged and unstaged changes", () => {
        const file = join(directory, "test.txt");

        writeFileSync(file, "Staged content\n");
        runGit(directory, ["add", "test.txt"]);

        writeFileSync(file, "Unstaged content\n");

        const indexPath = join(
            directory, ".git", "index"
        );

        const before = readFileSync(indexPath);

        const snapshot = createSnapshot(directory);

        const after = readFileSync(indexPath);

        expect(after.equals(before)).toBe(true);

        expect(readFileSync(file, "utf8"))
            .toBe("Unstaged content\n");

        expect(runGit(directory, [
            "show", ":test.txt"
        ]).trim()).toBe("Staged content");

        expect(runGit(directory, [
            "show", `${snapshot.snapshotCommit}:test.txt`
        ]).trim()).toBe("Unstaged content");
    });

    it("creates a persistent checkpoint reference", () => {
        const snapshot = createSnapshot(directory);

        const resolved = runGit(directory, [
            "rev-parse", snapshot.ref
        ]).trim();

        expect(resolved).toBe(snapshot.snapshotCommit);
    });

    it("excludes files not tracked in HEAD", () => {
        writeFileSync(
            join(directory, "private.txt"),
            "Untracked test content"
        );

        writeFileSync(
            join(directory, "new-feature.txt"),
            "Staged addition"
        );

        runGit(directory, ["add", "new-feature.txt"]);

        const snapshot = createSnapshot(directory);

        const files = runGit(directory, [
            "ls-tree", "-r", "--name-only",
            snapshot.snapshotCommit
        ]).split("\n");

        expect(files).not.toContain("private.txt");
        expect(files).not.toContain("new-feature.txt");
    });

    it("captures deleted tracked files", () => {
        unlinkSync(join(directory, "test.txt"));

        const snapshot = createSnapshot(directory);

        const files = runGit(directory, [
            "ls-tree", "-r", "--name-only",
            snapshot.snapshotCommit
        ]).split("\n");

        expect(files).not.toContain("test.txt");
    });
});
