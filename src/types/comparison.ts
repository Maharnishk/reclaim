
export type FileChangeStatus =
    | "added"
    | "modified"
    | "deleted"
    | "type-changed";

export interface FileDifference {
    path: string;
    status: FileChangeStatus;
    additions: number | null;
    deletions: number | null;
    binary: boolean;
}

export interface CheckpointComparison {
    fromCommit: string;
    toCommit: string;
    filesChanged: number;
    totalAdditions: number;
    totalDeletions: number;
    binaryFiles: number;
    files: FileDifference[];
}
