
export const SCHEMA_VERSION = 2;

export const SCHEMA = `
CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    workspace_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN (
            'pending', 'running', 'completed',
            'failed', 'cancelled', 'interrupted'
        )
    ),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    agent TEXT NOT NULL,
    external_session_id TEXT,
    status TEXT NOT NULL CHECK (
        status IN (
            'active', 'completed', 'failed',
            'interrupted', 'cancelled'
        )
    ),
    started_at TEXT NOT NULL,
    ended_at TEXT
) STRICT;

CREATE TABLE attempts (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
    objective TEXT NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN (
            'running', 'succeeded', 'failed',
            'interrupted', 'cancelled'
        )
    ),
    started_at TEXT NOT NULL,
    ended_at TEXT,
    failure_reason TEXT,
    UNIQUE (session_id, attempt_number),
    UNIQUE (session_id, id)
) STRICT;

CREATE TABLE events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    attempt_id TEXT,
    type TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (
        severity IN ('info', 'warning', 'error')
    ),
    message TEXT NOT NULL,
    metadata TEXT NOT NULL CHECK (json_valid(metadata)),
    timestamp TEXT NOT NULL,
    FOREIGN KEY (session_id, attempt_id)
        REFERENCES attempts(session_id, id)
) STRICT;

CREATE INDEX idx_sessions_task
    ON sessions(task_id);

CREATE INDEX idx_events_session
    ON events(session_id, sequence);

CREATE INDEX idx_events_attempt
    ON events(attempt_id, sequence);
`;

export const MIGRATION_V2 = `
CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    label TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    snapshot_commit TEXT NOT NULL,
    created_at TEXT NOT NULL,

    FOREIGN KEY (session_id, attempt_id)
        REFERENCES attempts(session_id, id)
) STRICT;

CREATE INDEX idx_checkpoints_session
    ON checkpoints(session_id);

CREATE INDEX idx_checkpoints_attempt
    ON checkpoints(attempt_id);
`;
