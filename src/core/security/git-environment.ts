import { isAbsolute } from "node:path";

// Strip supported IDE prompt, editor, and pager variables instead of forwarding them to Git.
const discardedGitVariables = new Set([
    "GIT_ASKPASS",
    "GIT_TERMINAL_PROMPT",
    "GIT_EDITOR",
    "GIT_PAGER"
]);

// RECLAIM is a local, trusted-repository tool. Reject other inherited Git
// controls rather than silently operating against a different context.
export function assertGitEnvironment(
    ambient: NodeJS.ProcessEnv = process.env
): void {
    for (const [key, value] of Object.entries(ambient)) {
        const normalized = key.toUpperCase();
        if (
            value !== undefined &&
            normalized.startsWith("GIT_") &&
            !discardedGitVariables.has(normalized)
        ) {
            throw new Error(`Unsupported Git environment override: ${key}`);
        }
    }
}

export interface GitExecutionOptions {
    // Only supplied by the snapshot engine, using its private temporary directory.
    snapshotIndexPath?: string;
}

export function createGitEnvironment(
    options: GitExecutionOptions = {},
    ambient: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
    assertGitEnvironment(ambient);

    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(ambient)) {
        if (!discardedGitVariables.has(key.toUpperCase())) {
            env[key] = value;
        }
    }
    env.GIT_TERMINAL_PROMPT = "0";

    if (options.snapshotIndexPath !== undefined) {
        const indexPath = options.snapshotIndexPath;
        if (!isAbsolute(indexPath) || indexPath.includes("\0")) {
            throw new Error("Invalid temporary snapshot index path");
        }
        env.GIT_INDEX_FILE = indexPath;
        env.GIT_AUTHOR_NAME = "RECLAIM";
        env.GIT_AUTHOR_EMAIL = "reclaim@localhost";
        env.GIT_COMMITTER_NAME = "RECLAIM";
        env.GIT_COMMITTER_EMAIL = "reclaim@localhost";
    }

    return env;
}
