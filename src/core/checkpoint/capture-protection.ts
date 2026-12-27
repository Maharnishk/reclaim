import { spawnSync } from "node:child_process";
import { createGitEnvironment } from "../security/git-environment.js";

export const MAX_CHANGED_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_CHANGED_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_CHANGED_PATHS = 4096;

export interface CaptureProtection {
    policyVersion: 1;
    scope: "changed-postimages";
    checkedFiles: number;
    checkedBytes: number;
}

// Deliberately conservative filename rules. Never include a rejected path or
// matching content in the error, as either could contain sensitive data.
function sensitivePath(path: string): boolean {
    return path.split("/").some(part =>
        /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.aws|\.ssh|\.gnupg|id_rsa|id_ed25519|id_ecdsa|id_dsa|credentials(?:\..*)?|secrets?(?:\..*)?)$/i.test(part) ||
        /\.(?:pem|key|p12|pfx|jks|keystore|kdbx)$/i.test(part)
    );
}

// Bounded, high-signal ASCII patterns, not a complete secret detector.
const sensitivePatterns = [
    /-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY-----/,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{30,255}\b/,
    /\bgithub_pat_[A-Za-z0-9_]{30,255}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{12,255}\b/,
    /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,255}\b/,
    /\bAIza[A-Za-z0-9_-]{35}\b/
];

function objectBatch(root: string, mode: "--batch-check" | "--batch", ids: readonly string[], maxBuffer: number): Buffer {
    // IDs have been validated as full hex object names. Use stdin, no shell,
    // and never surface child stdout/stderr or a child-process error object.
    const result = spawnSync("git", ["--no-replace-objects", "--no-optional-locks", "-c", "core.fsmonitor=false", "cat-file", mode], {
        cwd: root, env: createGitEnvironment(), input: ids.join("\n") + "\n",
        timeout: 15000, maxBuffer, windowsHide: true, shell: false,
        stdio: ["pipe", "pipe", "pipe"]
    });
    if (result.error || result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
        throw new Error("Checkpoint protection could not read Git objects");
    }
    return result.stdout;
}

function parseHeader(line: string, expected: string): number {
    const match = /^([0-9a-f]{40}|[0-9a-f]{64}) blob ([0-9]+)$/.exec(line);
    if (!match || match[1] !== expected) throw new Error("Checkpoint protection encountered an unexpected Git object");
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_CHANGED_FILE_BYTES) {
        throw new Error("Checkpoint changed-file size limit exceeded");
    }
    return size;
}

export function verifyCaptureProtection(
    root: string,
    base: string,
    tree: string,
    git: (args: readonly string[]) => string
): CaptureProtection {
    const fields = git([
        "--no-replace-objects", "diff", "--raw", "--no-abbrev", "--no-renames",
        "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "-z", base, tree, "--"
    ]).split("\0");
    if (fields.pop() !== "" || fields.length % 2 !== 0) {
        throw new Error("Checkpoint protection received invalid tree changes");
    }
    if (fields.length / 2 > MAX_CHANGED_PATHS) throw new Error("Checkpoint changed-path limit exceeded");
    const counts = new Map<string, number>();
    let checkedFiles = 0;
    for (let i = 0; i < fields.length; i += 2) {
        const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) ([AMDT])$/.exec(fields[i]!);
        const path = fields[i + 1]!;
        if (!match || !path || path.includes("\uFFFD") || match[3]!.length !== base.length || match[4]!.length !== base.length) {
            throw new Error("Checkpoint protection encountered an unsupported tree change");
        }
        // Deletion of a sensitive file is allowed: no changed postimage is stored.
        if (match[5] === "D") {
            if (match[2] !== "000000" || !/^0+$/.test(match[4]!)) throw new Error("Invalid checkpoint deletion");
            continue;
        }
        if (sensitivePath(path)) throw new Error("Checkpoint protection rejected a sensitive filename");
        if (match[2] !== "100644" && match[2] !== "100755") {
            throw new Error("Checkpoint protection requires regular changed files");
        }
        const oid = match[4]!;
        if (/^0+$/.test(oid)) throw new Error("Invalid changed blob identity");
        counts.set(oid, (counts.get(oid) ?? 0) + 1);
        checkedFiles++;
    }
    const ids = [...counts.keys()];
    if (!ids.length) return { policyVersion: 1, scope: "changed-postimages", checkedFiles: 0, checkedBytes: 0 };

    // Check sizes before loading content. Repeated blobs count once per path
    // against the logical capture budget but need only be scanned once.
    const lines = objectBatch(root, "--batch-check", ids, 1024 * 1024).toString("ascii").split("\n");
    if (lines.pop() !== "" || lines.length !== ids.length) throw new Error("Invalid checkpoint object size response");
    const sizes = new Map<string, number>();
    let checkedBytes = 0;
    for (const [i, oid] of ids.entries()) {
        const size = parseHeader(lines[i]!, oid);
        sizes.set(oid, size);
        checkedBytes += size * counts.get(oid)!;
        if (checkedBytes > MAX_CHANGED_TOTAL_BYTES) throw new Error("Checkpoint total changed-content size limit exceeded");
    }
    const data = objectBatch(root, "--batch", ids, MAX_CHANGED_TOTAL_BYTES + 1024 * 1024);
    let offset = 0;
    for (const oid of ids) {
        const newline = data.indexOf(10, offset);
        if (newline < offset || newline - offset > 128) throw new Error("Invalid checkpoint blob response");
        const size = parseHeader(data.toString("ascii", offset, newline), oid);
        const end = newline + 1 + size;
        if (size !== sizes.get(oid) || end >= data.length || data[end] !== 10) {
            throw new Error("Invalid checkpoint blob response");
        }
        // Latin-1 preserves ASCII even inside binary files and avoids lossy
        // decoding. This does not detect encoded or non-ASCII secrets.
        const content = data.toString("latin1", newline + 1, end);
        if (sensitivePatterns.some(pattern => pattern.test(content))) {
            throw new Error("Checkpoint protection rejected potential credential material");
        }
        offset = end + 1;
    }
    if (offset !== data.length) throw new Error("Unexpected checkpoint blob response");
    return { policyVersion: 1, scope: "changed-postimages", checkedFiles, checkedBytes };
}
