
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { SCHEMA, SCHEMA_VERSION } from "./schema.js";

export function openDatabase(
    databasePath: string = join(
        process.cwd(),
        ".reclaim",
        "reclaim.db"
    )
): DatabaseSync {
    if (databasePath !== ":memory:") {
        mkdirSync(dirname(databasePath), {
            recursive: true
        });
    }

    const db = new DatabaseSync(databasePath, {
        enableForeignKeyConstraints: true
    });

    try {
        db.exec("PRAGMA busy_timeout = 5000;");
        db.exec("PRAGMA journal_mode = WAL;");
        db.exec("BEGIN IMMEDIATE;");

        try {
            const version = Number(
                db.prepare("PRAGMA user_version")
                    .get()?.user_version
            );

            if (version === 0) {
                db.exec(SCHEMA);
                db.exec(
                    `PRAGMA user_version = ${SCHEMA_VERSION};`
                );
            } else if (version !== SCHEMA_VERSION) {
                throw new Error(
                    `Unsupported database version: ${version}`
                );
            }

            db.exec("COMMIT;");
        } catch (error) {
            db.exec("ROLLBACK;");
            throw error;
        }

        return db;
    } catch (error) {
        db.close();
        throw error;
    }
}
