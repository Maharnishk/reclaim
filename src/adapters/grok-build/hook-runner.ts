
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { openDatabase } from
    "../../storage/database.js";

import {
    GrokHookService,
    type GrokHookOptions
} from "./hook-service.js";

import { requireWorkspaceRoot } from "../../core/security/workspace-guard.js";
import { validateRuntimePaths } from "../../core/security/runtime-path.js";

import { validateNewFileSelection } from "../../core/checkpoint/new-files.js";

const MAX_INPUT_BYTES = 1024 * 1024;

async function readHookInput(): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of process.stdin) {
        const buffer = Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk);

        size += buffer.length;

        if (size > MAX_INPUT_BYTES) {
            throw new Error("Hook input exceeds size limit");
        }

        chunks.push(buffer);
    }

    return JSON.parse(
        Buffer.concat(chunks).toString("utf8")
    );
}

function loadConfig(
    configPath: string
): GrokHookOptions {
    if (!isAbsolute(configPath)) {
        throw new Error(
            "Configuration path must be absolute"
        );
    }

    const input: unknown = JSON.parse(
        readFileSync(configPath, "utf8")
    );

    if (
        typeof input !== "object" ||
        input === null ||
        Array.isArray(input)
    ) {
        throw new Error("Invalid hook configuration");
    }

    const data = input as Record<string, unknown>;

    if (
        typeof data.workspacePath !== "string" ||
        !isAbsolute(data.workspacePath) ||
        typeof data.title !== "string" ||
        typeof data.description !== "string"
    ) {
        throw new Error("Invalid hook configuration");
    }

    if (
        data.autoCheckpoint !== undefined &&
        typeof data.autoCheckpoint !== "boolean"
    ) {
        throw new Error("Invalid automatic checkpoint setting");
    }

    const minimumIntervalMs =
        data.minimumIntervalMs ?? 60000;

    if (
        typeof minimumIntervalMs !== "number" ||
        !Number.isSafeInteger(minimumIntervalMs) ||
        minimumIntervalMs < 0
    ) {
        throw new Error("Invalid checkpoint interval");
    }

    return {
        workspacePath: data.workspacePath,
        title: data.title,
        description: data.description,

        autoCheckpoint:
            data.autoCheckpoint === true,

        minimumIntervalMs,
        autoIncludeNewFiles: validateNewFileSelection(
            data.autoIncludeNewFiles === undefined ? [] : data.autoIncludeNewFiles
        )
    };
}

async function main(): Promise<void> {
    const configPath = process.argv[2];

    if (!configPath) {
        throw new Error(
            "Developer configuration file is required"
        );
    }

    if (!isAbsolute(configPath)) {
        throw new Error("Configuration path must be absolute");
    }

    // The hook uses the same project-local configuration as CLI init.
    const requestedPath = resolve(configPath);
    const root = requireWorkspaceRoot(dirname(dirname(requestedPath)));
    const paths = validateRuntimePaths(root);
    if (relative(paths.configPath, requestedPath) !== "") {
        throw new Error("Expected project-local RECLAIM configuration");
    }
    if (!existsSync(paths.configPath) || !existsSync(paths.databasePath)) {
        throw new Error("RECLAIM is not initialized");
    }
    const config = loadConfig(paths.configPath);
    if (relative(root, realpathSync(config.workspacePath)) !== "") {
        throw new Error("Configuration workspace mismatch");
    }
    config.workspacePath = root;
    const input = await readHookInput();
    const { databasePath } = validateRuntimePaths(root);

    const db = openDatabase(databasePath);

    try {
        const service = new GrokHookService(
            db, config
        );

        const result = service.process(input);

        // Report a compact status without printing
        // raw payloads or task descriptions.
        console.log(JSON.stringify(
            result.status === "ignored"
                ? { status: "ignored" }
                : {
                    status: result.ingestion.status,
                    checkpoint: result.checkpoint
                }
        ));

        if (
            result.status === "handled" &&
            (result.ingestion.status === "needs-review" ||
                result.checkpoint === "failed")
        ) {
            console.error("RECLAIM hook requires review; run inspect-recovery.");
            process.exitCode = 1;
        }

    } finally {
        db.close();
    }
}

main().catch(() => {
    console.error(
        "RECLAIM hook processing failed. Review local state."
    );

    process.exitCode = 1;
});
