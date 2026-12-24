
import { execFileSync } from "node:child_process";

export function runGit(
    workspacePath: string,
    args: readonly string[]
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
            encoding: "utf8",
            timeout: 15000,
            maxBuffer: 16 * 1024 * 1024,
            windowsHide: true,
            shell: false
        }
    );
}
