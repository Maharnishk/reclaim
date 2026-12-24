
import { openDatabase } from "./storage/database.js";

const db = openDatabase();

try {
    console.log("RECLAIM Database Engine");
    console.log("Database initialized successfully.");

    const tables = db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        ORDER BY name
    `).all();

    console.table(tables);

    const version = db.prepare(
        "PRAGMA user_version"
    ).get();

    console.log(
        "Schema version:",
        version?.user_version
    );
} finally {
    db.close();
}
