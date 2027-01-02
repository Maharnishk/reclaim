import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertGitEnvironment, createGitEnvironment } from
    "../src/core/security/git-environment.js";
import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";

describe("Shared Git environment policy", () => {
    it("preserves ordinary environment without mutating the input", () => {
        const ambient = { PATH: "fixture", HOME: "fixture-home" };
        expect(createGitEnvironment({}, ambient)).toEqual({
            ...ambient, GIT_TERMINAL_PROMPT: "0"
        });
        expect(ambient).toEqual({ PATH: "fixture", HOME: "fixture-home" });
    });

    it("strips IDE prompt variables case-insensitively without mutating the input", () => {
        const ambient = {
            PATH: "fixture",
            GIT_ASKPASS: "ide-helper",
            git_askpass: "another-helper",
            git_terminal_prompt: "1"
        };
        expect(() => assertGitEnvironment(ambient)).not.toThrow();
        expect(createGitEnvironment({}, ambient)).toEqual({
            PATH: "fixture",
            GIT_TERMINAL_PROMPT: "0"
        });
        expect(ambient.GIT_ASKPASS).toBe("ide-helper");
        expect(ambient.git_terminal_prompt).toBe("1");
        expect(() => assertGitEnvironment({ ...ambient, GIT_DIR: "fixture" }))
            .toThrow("Unsupported Git environment override");
    });

    it("strips ambient GIT_EDITOR and GIT_PAGER case-insensitively without mutating input", () => {
        const ambient = {
            PATH: "fixture",
            GIT_EDITOR: "false",
            git_editor: "notepad",
            GIT_PAGER: "cat",
            git_pager: "less"
        };
        expect(() => assertGitEnvironment(ambient)).not.toThrow();
        const sanitized = createGitEnvironment({}, ambient);
        expect(sanitized).toEqual({
            PATH: "fixture",
            GIT_TERMINAL_PROMPT: "0"
        });
        expect(sanitized.GIT_EDITOR).toBeUndefined();
        expect(sanitized.git_editor).toBeUndefined();
        expect(sanitized.GIT_PAGER).toBeUndefined();
        expect(sanitized.git_pager).toBeUndefined();
        expect(ambient.GIT_EDITOR).toBe("false");
        expect(ambient.GIT_PAGER).toBe("cat");
        expect(() => assertGitEnvironment({ ...ambient, GIT_EXEC_PATH: "fixture" }))
            .toThrow("Unsupported Git environment override");
    });

    it("rejects inherited Git controls", () => {
        expect(() => assertGitEnvironment({ GIT_DIR: "fixture" }))
            .toThrow("Unsupported Git environment override");
        expect(() => assertGitEnvironment({ GIT_CONFIG_COUNT: "0" }))
            .toThrow("Unsupported Git environment override");
    });

    it("checks names case-insensitively", () => {
        expect(() => assertGitEnvironment({ git_index_file: "fixture" }))
            .toThrow("Unsupported Git environment override");
    });

    it("creates the dedicated temporary-index environment", () => {
        const indexPath = join(tmpdir(), "reclaim-test-index");
        const env = createGitEnvironment({ snapshotIndexPath: indexPath }, {});
        expect(env.GIT_INDEX_FILE).toBe(indexPath);
        expect(env.GIT_AUTHOR_NAME).toBe("RECLAIM");
        expect(env.GIT_COMMITTER_NAME).toBe("RECLAIM");
    });

    it("rejects a relative temporary-index path", () => {
        expect(() => createGitEnvironment({ snapshotIndexPath: "relative-index" }, {}))
            .toThrow("Invalid temporary snapshot index path");
    });

    it("applies the guard at the common Git execution boundary", () => {
        const previous = process.env.GIT_DIR;
        try {
            process.env.GIT_DIR = "fixture";
            expect(() => runGit(process.cwd(), ["--version"]))
                .toThrow("Unsupported Git environment override");
        } finally {
            if (previous === undefined) delete process.env.GIT_DIR;
            else process.env.GIT_DIR = previous;
        }
    });

    it("captures a tracked change without altering the original index or HEAD", () => {
        const root = mkdtempSync(join(tmpdir(), "reclaim-git-env-"));
        try {
            runGit(root, ["init", "-b", "main"]);
            runGit(root, ["config", "core.autocrlf", "false"]);
            writeFileSync(join(root, "feature.txt"), "original\n");
            runGit(root, ["add", "feature.txt"]);
            runGit(root, ["-c", "user.name=RECLAIM Test", "-c", "user.email=test@example.com",
                "-c", "commit.gpgsign=false", "commit", "-m", "Initial fixture"]);
            const head = runGit(root, ["rev-parse", "HEAD"]).trim();
            const indexPath = join(root, ".git", "index");
            const originalIndex = readFileSync(indexPath);
            writeFileSync(join(root, "feature.txt"), "updated\n");
            const snapshot = createSnapshot(root);
            expect(runGit(root, ["show", `${snapshot.snapshotCommit}:feature.txt`]))
                .toBe("updated\n");
            expect(runGit(root, ["rev-parse", "HEAD"]).trim()).toBe(head);
            expect(readFileSync(indexPath)).toEqual(originalIndex);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
