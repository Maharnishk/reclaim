
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { openDatabase } from
    "../../storage/database.js";

import {
    GrokHookService,
    type GrokHookOptions
} from "./hook-service.js";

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

        minimumIntervalMs
    };
}

async function main(): Promise<void> {
    const configPath = process.argv[2];

    if (!configPath) {
        throw new Error(
            "Developer configuration file is required"
        );
    }

    const config = loadConfig(configPath);
    const input = await readHookInput();

    const databasePath = join(
        config.workspacePath,
        ".reclaim",
        "reclaim.db"
    );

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
            result.ingestion.status === "needs-review"
        ) {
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
