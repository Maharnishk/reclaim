import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "../src/core/checkpoint/git.js";
import { requireWorkspaceRoot } from "../src/core/security/workspace-guard.js";
import { validateRuntimePaths } from "../src/core/security/runtime-path.js";

describe("Shared runtime security checks", () => {
    let root: string;
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "reclaim-runtime-")));
        runGit(root, ["init", "-b", "main"]);
        writeFileSync(join(root, ".gitignore"), ".reclaim/\n");
        runGit(root, ["add", ".gitignore"]);
        runGit(root, ["-c", "user.name=RECLAIM Test", "-c",
            "user.email=test@example.com", "-c", "commit.gpgsign=false",
            "commit", "-m", "Initial fixture"]);
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("accepts the repository root and absent runtime paths", () => {
        expect(requireWorkspaceRoot(root)).toBe(root);
        expect(validateRuntimePaths(root).databasePath)
            .toBe(join(root, ".reclaim", "reclaim.db"));
    });
    it("rejects a nested working directory", () => {
        const nested = join(root, "nested");
        mkdirSync(nested);
        expect(() => requireWorkspaceRoot(nested)).toThrow("repository root");
    });
    it("requires ignored runtime files", () => {
        writeFileSync(join(root, ".gitignore"), "");
        expect(() => validateRuntimePaths(root)).toThrow("Add .reclaim/");
    });
    it("rejects a regular file in place of the runtime directory", () => {
        writeFileSync(join(root, ".reclaim"), "fixture");
        expect(() => validateRuntimePaths(root)).toThrow("Invalid RECLAIM runtime path");
    });
    it("rejects a directory in place of a database sidecar", () => {
        mkdirSync(join(root, ".reclaim", "reclaim.db-wal"), { recursive: true });
        expect(() => validateRuntimePaths(root)).toThrow("Invalid RECLAIM runtime path");
    });
    it("rejects tracked runtime files", () => {
        mkdirSync(join(root, ".reclaim"));
        writeFileSync(join(root, ".reclaim", "fixture.txt"), "fixture");
        runGit(root, ["add", "-f", ".reclaim/fixture.txt"]);
        expect(() => validateRuntimePaths(root)).toThrow("tracked by Git");
    });
});
