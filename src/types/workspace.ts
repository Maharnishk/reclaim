
export interface WorkspaceChange {
    path: string;
    indexStatus: string;
    worktreeStatus: string;
    untracked: boolean;
}

export interface WorkspaceState {
    root: string;
    branch: string | null;
    headCommit: string;
    isClean: boolean;
    changes: WorkspaceChange[];
    inspectedAt: string;
}
