
import { randomUUID } from "node:crypto";

import {
    mkdtempSync,
    mkdirSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "./git.js";
import { inspectWorkspace } from "./workspace.js";
import { assertGitEnvironment } from "../security/git-environment.js";

import { validateNewFiles, verifyNewFileEntries } from "./new-files.js";

export interface SnapshotOptions {
    includeNewFiles?: readonly string[];
}

export interface Snapshot {
    id: string;
    baseCommit: string;
    snapshotCommit: string;
    ref: string;
    includedNewFiles: string[];
}

export function createSnapshot(
    workspacePath: string,
    options: SnapshotOptions = {}
): Snapshot {
    assertGitEnvironment();

    const state = inspectWorkspace(workspacePath);

    const root = state.root;
    const baseCommit = state.headCommit;

    // Do not snapshot unresolved merge conflicts.
    const conflicts = runGit(root, [
        "ls-files", "--unmerged"
    ]);

    if (conflicts.length > 0) {
        throw new Error("Workspace contains merge conflicts");
    }

    // Submodules require separate handling.
    const treeEntries = runGit(root, [
        "ls-tree", "-r", baseCommit
    ]);

    if (treeEntries.split("\n").some(
        entry => entry.startsWith("160000 ")
    )) {
        throw new Error("Submodules are not supported");
    }

    // Reject sparse workspaces for this initial version.
    const indexEntries = runGit(root, [
        "ls-files", "-t", "-z"
    ]);

    if (indexEntries.split("\0").some(
        entry => entry.startsWith("S ")
    )) {
        throw new Error("Sparse workspaces are not supported");
    }

    const includedNewFiles = validateNewFiles(root, options.includeNewFiles ?? []);

    const directory = mkdtempSync(
        join(tmpdir(), "reclaim-snapshot-")
    );

    try {
        const hooksPath = join(directory, "hooks");
        mkdirSync(hooksPath);

        const git = (args: readonly string[]) =>
            runGit(root, [
                "-c", `core.hooksPath=${hooksPath}`,
                "-c", "core.splitIndex=false",
                ...args
            ], { snapshotIndexPath: join(directory, "index") });

        // Populate the temporary index from HEAD.
        git([
            "read-tree",
            "--no-sparse-checkout",
            baseCommit
        ]);

        // Capture changes to HEAD-tracked files.
        git(["add", "-u", "--", "."]);

        if (includedNewFiles.length > 0) {
            // Recheck immediately before reading the selected files.
            validateNewFiles(root, includedNewFiles);
            git(["--literal-pathspecs", "add", "--", ...includedNewFiles]);
            verifyNewFileEntries(root, baseCommit, includedNewFiles, git);
        }

        // Generate a tree object.
        const tree = git(["write-tree"]).trim();

        // Create an independent snapshot commit.
        const snapshotCommit = git([
            "commit-tree",
            tree,
            "-p", baseCommit,
            "--no-gpg-sign",
            "-m", "RECLAIM workspace checkpoint"
        ]).trim();

        const currentHead = git([
            "rev-parse", "--verify", "HEAD"
        ]).trim();

        if (currentHead !== baseCommit) {
            throw new Error(
                "HEAD changed during snapshot creation"
            );
        }

        // Preserve the snapshot from garbage collection.
        const id = randomUUID();
        const ref =`refs/reclaim/checkpoints/${id}`;

        git([
            "update-ref",
            "--no-deref",
            ref,
            snapshotCommit,
            "0".repeat(snapshotCommit.length)
        ]);

        return {
            id,
            baseCommit,
            snapshotCommit,
            ref,
            includedNewFiles
        };
    } finally {
        rmSync(directory, {
            recursive: true,
            force: true
        });
    }
}
