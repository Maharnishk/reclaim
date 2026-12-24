
import type { DatabaseSync } from "node:sqlite";
import type { Task, TaskStatus } from "../../types/task.js";

export class TaskRepository {
    constructor(private readonly db: DatabaseSync) {}

    insert(task: Task): void {
        this.db.prepare(`
            INSERT INTO tasks (
                id,
                title,
                description,
                workspace_path,
                status,
                created_at,
                updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            task.id,
            task.title,
            task.description,
            task.workspacePath,
            task.status,
            task.createdAt,
            task.updatedAt
        );
    }

    findById(id: string): Task | undefined {
        const row = this.db.prepare(`
            SELECT * FROM tasks
            WHERE id = ?
        `).get(id);

        return row ? this.mapRow(row) : undefined;
    }

    findAll(): Task[] {
        const rows = this.db.prepare(`
            SELECT * FROM tasks
            ORDER BY created_at ASC, id ASC
        `).all();

        return rows.map(row => this.mapRow(row));
    }

    private mapRow(row: Record<string, unknown>): Task {
        return {
            id: String(row.id),
            title: String(row.title),
            description: String(row.description),
            workspacePath: String(row.workspace_path),
            status: row.status as TaskStatus,
            createdAt: String(row.created_at),
            updatedAt: String(row.updated_at)
        };
    }
}
