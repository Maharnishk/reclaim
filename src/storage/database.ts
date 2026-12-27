
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import {
    SCHEMA,
    SCHEMA_VERSION,
    MIGRATION_V2,
    MIGRATION_V3,
    MIGRATION_V4,
    MIGRATION_V5,
    MIGRATION_V6,
    MIGRATION_V7
} from "./schema.js";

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
            let version = Number(
                db.prepare("PRAGMA user_version")
                    .get()?.user_version
            );

            if (
                !Number.isInteger(version) ||
                version < 0 ||
                version > SCHEMA_VERSION
            ) {
                throw new Error(
                    `Unsupported database version: ${version}`
                );
            }

            if (version === 0) {
                db.exec(SCHEMA);
                db.exec("PRAGMA user_version = 1;");
                version = 1;
            }

            if (version === 1) {
                db.exec(MIGRATION_V2);
                db.exec("PRAGMA user_version = 2;");
                version = 2;
            }
            if (version === 2) {
                db.exec(MIGRATION_V3);
                db.exec("PRAGMA user_version = 3;");
                 version = 3;
            }
            if (version === 3) {
                    db.exec(MIGRATION_V4);
                    db.exec("PRAGMA user_version = 4;");
                    version = 4;
            }
            if (version === 4) {
                db.exec(MIGRATION_V5);
                db.exec("PRAGMA user_version = 5;");
                version = 5;
            }
            if (version === 5) {
                db.exec(MIGRATION_V6);
                db.exec("PRAGMA user_version = 6;");
                version = 6;
            }
            if (version === 6) {
                db.exec(MIGRATION_V7);
                db.exec("PRAGMA user_version = 7;");
                version = 7;
            }
            if (version !== SCHEMA_VERSION) {
                throw new Error("Database migration incomplete");
            }

            db.exec("COMMIT;");
        } catch (error) {
            if (db.isTransaction) {
                db.exec("ROLLBACK;");
            }

            throw error;
        }

        return db;
    } catch (error) {
        db.close();
        throw error;
    }
}
