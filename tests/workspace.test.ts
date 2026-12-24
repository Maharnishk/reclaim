
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    mkdirSync,
    rmSync,
    readFileSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "../src/core/checkpoint/git.js";
import {
    inspectWorkspace
} from "../src/core/checkpoint/workspace.js";

describe("Workspace Inspector", () => {
    let directory: string;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-git-")
        );

        runGit(directory, [
            "init", "-b", "main"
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

    it("identifies a clean repository", () => {
        const state = inspectWorkspace(directory);

        expect(state.isClean).toBe(true);
        expect(state.branch).toBe("main");
        expect(state.headCommit).toMatch(
            /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
        );
    });

    it("detects unstaged modifications", () => {
        writeFileSync(
            join(directory, "test.txt"),
            "Modified content\n"
        );

        const state = inspectWorkspace(directory);

        expect(state.isClean).toBe(false);

        expect(state.changes).toContainEqual({
            path: "test.txt",
            indexStatus: " ",
            worktreeStatus: "M",
            untracked: false
        });
    });

    it("detects untracked files", () => {
        writeFileSync(
            join(directory, "new file.txt"),
            "New content"
        );

        const state = inspectWorkspace(directory);

        expect(state.changes).toContainEqual({
            path: "new file.txt",
            indexStatus: "?",
            worktreeStatus: "?",
            untracked: true
        });
    });

    it("detects staged modifications without changing the index", () => {
        writeFileSync(
            join(directory, "test.txt"),
            "Staged content\n"
        );

        runGit(directory, ["add", "test.txt"]);

        const indexPath = join(
            directory, ".git", "index"
        );

        const before = readFileSync(indexPath);
        const state = inspectWorkspace(directory);
        const after = readFileSync(indexPath);

        expect(state.changes[0]?.indexStatus)
            .toBe("M");

        expect(state.changes[0]?.worktreeStatus)
            .toBe(" ");

        expect(after.equals(before)).toBe(true);
    });

    it("supports inspection from a nested directory", () => {
        const nested = join(directory, "nested");
        mkdirSync(nested);

        const state = inspectWorkspace(nested);
        const original = inspectWorkspace(directory);

        expect(state.root).toBe(original.root);
        expect(state.headCommit)
            .toBe(original.headCommit);
    });
});
