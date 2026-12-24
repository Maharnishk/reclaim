
export type TaskStatus =
    | "pending"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";

export interface Task {
    id: string;
    title: string;
    description: string;
    workspacePath: string;
    status: TaskStatus;
    createdAt: string;
    updatedAt: string;
}
