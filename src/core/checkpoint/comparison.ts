
import type {
    CheckpointComparison,
    FileDifference,
    FileChangeStatus
} from "../../types/comparison.js";

import { runGit } from "./git.js";

const HASH_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function mapStatus(status: string): FileChangeStatus {
    switch (status) {
        case "A": return "added";
        case "M": return "modified";
        case "D": return "deleted";
        case "T": return "type-changed";

        default:
            throw new Error(
                `Unsupported file status: ${status}`
            );
    }
}

export function compareCommits(
    workspacePath: string,
    fromCommit: string,
    toCommit: string
): CheckpointComparison {
    if (
        !HASH_PATTERN.test(fromCommit) ||
        !HASH_PATTERN.test(toCommit) ||
        fromCommit.length !== toCommit.length
    ) {
        throw new Error("Invalid comparison commit hashes");
    }

    const commonArgs = [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--no-color",
        "--ignore-submodules=none"
    ];

    const statusOutput = runGit(workspacePath, [
        ...commonArgs,
        "--name-status",
        "-z",
        fromCommit,
        toCommit,
        "--"
    ]);

    const statuses = new Map<string, FileChangeStatus>();

    const entries = statusOutput
        .split("\0")
        .filter(Boolean);

    if (entries.length % 2 !== 0) {
        throw new Error("Invalid Git status output");
    }

    for (let i = 0; i < entries.length; i += 2) {
        const status = entries[i]!;
        const path = entries[i + 1]!;

        statuses.set(path, mapStatus(status));
    }

    const statsOutput = runGit(workspacePath, [
        ...commonArgs,
        "--numstat",
        "-z",
        fromCommit,
        toCommit,
        "--"
    ]);

    const files: FileDifference[] = [];

    for (const entry of statsOutput.split("\0")) {
        if (!entry) continue;

        const firstTab = entry.indexOf("\t");
        const secondTab = entry.indexOf(
            "\t", firstTab + 1
        );

        if (firstTab < 0 || secondTab < 0) {
            throw new Error("Invalid Git statistics");
        }

        const added = entry.slice(0, firstTab);
        const deleted = entry.slice(
            firstTab + 1, secondTab
        );

        const path = entry.slice(secondTab + 1);
        const status = statuses.get(path);

        if (!status) {
            throw new Error(
                `Missing file status: ${path}`
            );
        }

        const binary =
            added === "-" && deleted === "-";

        const additions = binary ? null : Number(added);
        const deletions = binary ? null : Number(deleted);

        if (!binary && (
            !/^\d+$/.test(added) ||
            !/^\d+$/.test(deleted) ||
            !Number.isSafeInteger(additions) ||
            !Number.isSafeInteger(deletions)
        )) {
            throw new Error("Invalid line statistics");
        }

        files.push({
            path,
            status,
            additions,
            deletions,
            binary
        });

        statuses.delete(path);
    }

    if (statuses.size !== 0) {
        throw new Error("Incomplete comparison results");
    }

    return {
        fromCommit,
        toCommit,
        filesChanged: files.length,

        totalAdditions: files.reduce(
            (sum, file) => sum + (file.additions ?? 0),
            0
        ),

        totalDeletions: files.reduce(
            (sum, file) => sum + (file.deletions ?? 0),
            0
        ),

        binaryFiles: files.filter(
            file => file.binary
        ).length,

        files
    };
}
