
import { createHash } from "node:crypto";

import type {
    FailureFingerprint
} from "../../types/failure.js";

export const FINGERPRINT_VERSION = 1;

export function normalizeFailure(
    message: string
): string {
    if (typeof message !== "string") {
        throw new Error("Failure message must be a string");
    }

    const normalized = message

        // Remove ANSI terminal color formatting.
        .replace(/\u001b\[[0-9;]*m/g, "")

        // Normalize Windows and Unix line endings.
        .replace(/\r\n?/g, "\n")

        // Remove incidental TypeScript source locations.
        // Preserve filenames, diagnostic codes and messages.
        .replace(
            /^(.+?\.(?:[cm]?[jt]sx?))\(\d+,\d+\):(?=\s*(?:error|warning)\s+TS\d+:)/gm,
            "$1:"
        )

        // Remove trailing whitespace from each line.
        .split("\n")
        .map(line => line.trimEnd())
        .join("\n")
        .trim();

    if (!normalized) {
        throw new Error("Failure message is required");
    }

    return normalized;
}

export function fingerprintFailure(
    message: string
): FailureFingerprint {
    const normalizedMessage = normalizeFailure(message);

    const fingerprint = createHash("sha256")
        .update(
            `reclaim-failure:v${FINGERPRINT_VERSION}\0`,
            "utf8"
        )
        .update(normalizedMessage, "utf8")
        .digest("hex");

    return {
        fingerprint,
        normalizedMessage,
        version: FINGERPRINT_VERSION
    };
}
