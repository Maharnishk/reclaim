
export type ValidationKind =
    | "test"
    | "typecheck"
    | "lint"
    | "build";

export type ValidationStatus =
    | "passed"
    | "failed"
    | "error";

export interface ValidationResult {
    id: string;
    checkpointId: string;
    kind: ValidationKind;
    status: ValidationStatus;
    source: "reported";
    passedTests: number | null;
    totalTests: number | null;
    durationMs: number;
    summary: string;
    recordedAt: string;
}
