
import { execFileSync } from "node:child_process";
import { createGitEnvironment, type GitExecutionOptions } from
    "../security/git-environment.js";

export function runGit(
    workspacePath: string,
    args: readonly string[],
    options: GitExecutionOptions = {}
): string {
    return execFileSync(
        "git",
        [
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            ...args
        ],
        {
            cwd: workspacePath,
            env: createGitEnvironment(options),
            encoding: "utf8",
            timeout: 15000,
            maxBuffer: 16 * 1024 * 1024,
            windowsHide: true,
            shell: false
        }
    );
}
