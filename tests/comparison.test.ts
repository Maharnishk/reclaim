
import {
    describe, it, expect,
    beforeEach, afterEach
} from "vitest";

import {
    mkdtempSync,
    writeFileSync,
    unlinkSync,
    rmSync
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "../src/core/checkpoint/git.js";
import { createSnapshot } from "../src/core/checkpoint/snapshot.js";
import { compareCommits } from "../src/core/checkpoint/comparison.js";

describe("Checkpoint Comparison Engine", () => {
    let directory: string;

    beforeEach(() => {
        directory = mkdtempSync(
            join(tmpdir(), "reclaim-comparison-")
        );

        runGit(directory, ["init", "-b", "main"]);

        runGit(directory, [
            "config", "core.autocrlf", "false"
        ]);

        writeFileSync(
            join(directory, "test.txt"),
            "Original content\n"
        );

        writeFileSync(
            join(directory, "data.bin"),
            Buffer.from([0, 1, 2, 3])
        );

        runGit(directory, [
            "add", "test.txt", "data.bin"
        ]);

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

    it("compares modified text files", () => {
        writeFileSync(
            join(directory, "test.txt"),
            "Updated content\nNew line\n"
        );

        const snapshot = createSnapshot(directory);

        const result = compareCommits(
            directory,
            snapshot.baseCommit,
            snapshot.snapshotCommit
        );

        expect(result.filesChanged).toBe(1);
        expect(result.totalAdditions).toBe(2);
        expect(result.totalDeletions).toBe(1);

        expect(result.files[0]).toEqual({
            path: "test.txt",
            status: "modified",
            additions: 2,
            deletions: 1,
            binary: false
        });
    });

    it("detects deleted files", () => {
        unlinkSync(join(directory, "test.txt"));

        const snapshot = createSnapshot(directory);

        const result = compareCommits(
            directory,
            snapshot.baseCommit,
            snapshot.snapshotCommit
        );

        expect(result.files[0]?.status).toBe("deleted");
        expect(result.totalDeletions).toBe(1);
    });

    it("detects additions in reverse comparisons", () => {
        unlinkSync(join(directory, "test.txt"));

        const snapshot = createSnapshot(directory);

        const result = compareCommits(
            directory,
            snapshot.snapshotCommit,
            snapshot.baseCommit
        );

        expect(result.files[0]?.status).toBe("added");
        expect(result.totalAdditions).toBe(1);
    });

    it("detects changed binary files", () => {
        writeFileSync(
            join(directory, "data.bin"),
            Buffer.from([0, 4, 5, 6])
        );

        const snapshot = createSnapshot(directory);

        const result = compareCommits(
            directory,
            snapshot.baseCommit,
            snapshot.snapshotCommit
        );

        expect(result.binaryFiles).toBe(1);
        expect(result.files[0]?.binary).toBe(true);
        expect(result.files[0]?.additions).toBeNull();
        expect(result.files[0]?.deletions).toBeNull();
    });

    it("returns no changes for identical commits", () => {
        const snapshot = createSnapshot(directory);

        const result = compareCommits(
            directory,
            snapshot.baseCommit,
            snapshot.baseCommit
        );

        expect(result.filesChanged).toBe(0);
        expect(result.totalAdditions).toBe(0);
        expect(result.totalDeletions).toBe(0);
    });

    it("compares two independent snapshots", () => {
        writeFileSync(
            join(directory, "test.txt"),
            "First version\n"
        );

        const first = createSnapshot(directory);

        writeFileSync(
            join(directory, "test.txt"),
            "First version\nSecond version\n"
        );

        const second = createSnapshot(directory);

        const result = compareCommits(
            directory,
            first.snapshotCommit,
            second.snapshotCommit
        );

        expect(result.filesChanged).toBe(1);
        expect(result.totalAdditions).toBe(1);
        expect(result.totalDeletions).toBe(0);
    });

    it("rejects invalid commit hashes", () => {
        expect(() => compareCommits(
            directory,
            "invalid",
            "invalid"
        )).toThrow("Invalid comparison commit hashes");
    });
});
