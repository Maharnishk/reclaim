
import type { DatabaseSync } from "node:sqlite";

import type {
    ValidationResult,
    ValidationKind,
    ValidationStatus
} from "../../types/validation.js";

export class ValidationRepository {
    constructor(private readonly db: DatabaseSync) {}

    insert(result: ValidationResult): void {
        this.db.prepare(`
            INSERT INTO validations (
                id,
                checkpoint_id,
                kind,
                status,
                source,
                passed_tests,
                total_tests,
                duration_ms,
                summary,
                recorded_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            result.id,
            result.checkpointId,
            result.kind,
            result.status,
            result.source,
            result.passedTests,
            result.totalTests,
            result.durationMs,
            result.summary,
            result.recordedAt
        );
    }

    findByCheckpoint(
        checkpointId: string
    ): ValidationResult[] {
        return this.db.prepare(`
            SELECT * FROM validations
            WHERE checkpoint_id = ?
            ORDER BY recorded_at ASC, rowid ASC
        `).all(checkpointId).map(row => this.mapRow(row));
    }

    private mapRow(
        row: Record<string, unknown>
    ): ValidationResult {
        return {
            id: String(row.id),
            checkpointId: String(row.checkpoint_id),
            kind: row.kind as ValidationKind,
            status: row.status as ValidationStatus,
            source: "reported",

            passedTests: row.passed_tests == null
                ? null
                : Number(row.passed_tests),

            totalTests: row.total_tests == null
                ? null
                : Number(row.total_tests),

            durationMs: Number(row.duration_ms),
            summary: String(row.summary),
            recordedAt: String(row.recorded_at)
        };
    }
}
