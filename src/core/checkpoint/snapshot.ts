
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
import { verifyCaptureProtection } from "./capture-protection.js";
import { createCaptureManifest, type CaptureManifest } from "./capture-manifest.js";

export interface SnapshotOptions {
    includeNewFiles?: readonly string[];
}

export interface Snapshot {
    id: string;
    baseCommit: string;
    snapshotCommit: string;
    ref: string;
    includedNewFiles: string[];
    manifest: CaptureManifest;
}

export function createSnapshot(
    workspacePath: string,
    options: SnapshotOptions = {}
): Snapshot {
    const result = buildSnapshot(workspacePath, options);
    if (!result) throw new Error("Unexpected skipped manual snapshot");
    return result;
}

export function createChangedSnapshot(
    workspacePath: string,
    options: SnapshotOptions,
    comparisonCommit: string,
    expectedBaseCommit: string
): Snapshot | null {
    return buildSnapshot(workspacePath, options, { comparisonCommit, expectedBaseCommit });
}

function buildSnapshot(
    workspacePath: string,
    options: SnapshotOptions,
    comparison?: { comparisonCommit: string; expectedBaseCommit: string }
): Snapshot | null {
    assertGitEnvironment();

    const state = inspectWorkspace(workspacePath);

    const root = state.root;
    const baseCommit = state.headCommit;
    if (comparison && (comparison.expectedBaseCommit !== baseCommit ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(comparison.comparisonCommit) ||
        comparison.comparisonCommit.length !== baseCommit.length)) {
        throw new Error("Snapshot comparison identity changed or invalid");
    }

    if (comparison && state.changes.some(change => !change.untracked && change.indexStatus !== " ")) {
        throw new Error("Staged changes appeared before automatic capture");
    }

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

        // Compare the exact candidate tree including modes and selected new files.
        // A skipped capture publishes neither a commit nor a checkpoint reference.
        if (comparison) {
            const previousTree = git(["rev-parse", "--verify", `${comparison.comparisonCommit}^{tree}`]).trim();
            if (git(["rev-parse", "--verify", "HEAD"]).trim() !== baseCommit) {
                throw new Error("HEAD changed during snapshot creation");
            }
            if (tree === previousTree) return null;
        }
        const protection = verifyCaptureProtection(root, baseCommit, tree, git);
        const manifest = { ...createCaptureManifest(baseCommit, tree, includedNewFiles, git), protection };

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
            includedNewFiles,
            manifest
        };
    } finally {
        rmSync(directory, {
            recursive: true,
            force: true
        });
    }
}
