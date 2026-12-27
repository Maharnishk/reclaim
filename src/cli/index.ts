#!/usr/bin/env node
import { CommanderError } from "commander";
import { createProgram } from "./program.js";

async function main(): Promise<void> {
    const program = createProgram();

    try {
        await program.parseAsync(process.argv);

    } catch (error) {
        if (error instanceof CommanderError) {
            process.exitCode = error.exitCode;
            return;
        }

        const message =
            error instanceof Error
                ? error.message
                : "Unexpected CLI error";

        console.error(`RECLAIM: ${message}`);

        process.exitCode = 1;
    }
}

void main();
