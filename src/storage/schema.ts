
export const SCHEMA_VERSION = 7;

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

export const MIGRATION_V3 = `
CREATE TABLE validations (
    id TEXT PRIMARY KEY NOT NULL,

    checkpoint_id TEXT NOT NULL
        REFERENCES checkpoints(id),

    kind TEXT NOT NULL CHECK (
        kind IN ('test', 'typecheck', 'lint', 'build')
    ),

    status TEXT NOT NULL CHECK (
        status IN ('passed', 'failed', 'error')
    ),

    source TEXT NOT NULL CHECK (
        source = 'reported'
    ),

    passed_tests INTEGER,
    total_tests INTEGER,

    duration_ms INTEGER NOT NULL
        CHECK (duration_ms >= 0),

    summary TEXT NOT NULL,
    recorded_at TEXT NOT NULL,

    CHECK (
        (passed_tests IS NULL AND total_tests IS NULL)
        OR (
            kind = 'test'
            AND passed_tests IS NOT NULL
            AND total_tests IS NOT NULL
            AND passed_tests >= 0
            AND total_tests >= passed_tests
            AND (
                status != 'passed'
                OR (
                    passed_tests = total_tests
                    AND total_tests > 0
                )
            )
        )
    )
) STRICT;

CREATE INDEX idx_validations_checkpoint
    ON validations(checkpoint_id);
`;


export const MIGRATION_V4 = `
    CREATE TABLE agent_event_receipts (
        agent TEXT NOT NULL,
        event_id TEXT NOT NULL,
        external_session_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_hash TEXT NOT NULL,

        status TEXT NOT NULL CHECK (
            status IN (
                'processing',
                'applied',
                'uncertain'
            )
        ),

        received_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,

        PRIMARY KEY (agent, event_id)
    ) STRICT;

    CREATE INDEX idx_agent_receipts_session
    ON agent_event_receipts(
        agent,
        external_session_id
    );

    CREATE UNIQUE INDEX idx_sessions_external_identity
    ON sessions(agent, external_session_id)
    WHERE external_session_id IS NOT NULL;
`;


export const MIGRATION_V5 = `
CREATE TABLE agent_receipt_reviews (
    agent TEXT NOT NULL,
    event_id TEXT NOT NULL,
    observed_status TEXT NOT NULL CHECK (observed_status IN ('processing', 'uncertain')),
    observed_updated_at TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (agent, event_id, observed_status, observed_updated_at),
    FOREIGN KEY (agent, event_id) REFERENCES agent_event_receipts(agent, event_id)
) STRICT;
`;

export const MIGRATION_V6 = `
CREATE TABLE checkpoint_retention (
    checkpoint_id TEXT PRIMARY KEY NOT NULL REFERENCES checkpoints(id),
    status TEXT NOT NULL CHECK (status IN ('pinned','pending','retired')),
    expected_commit TEXT NOT NULL,
    updated_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER checkpoint_retention_validation_guard
BEFORE INSERT ON validations
WHEN EXISTS (SELECT 1 FROM checkpoint_retention r WHERE r.checkpoint_id=NEW.checkpoint_id AND r.status IN ('pending','retired'))
BEGIN
    SELECT RAISE(ABORT, 'Checkpoint retirement prevents new validation evidence');
END;
`;

export const MIGRATION_V7 = `
CREATE TABLE task_continuation_requests (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_path TEXT NOT NULL,
    agent TEXT NOT NULL CHECK (agent = 'grok-build'),
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    armed_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    observed_task_updated_at TEXT NOT NULL,
    observed_session_count INTEGER NOT NULL CHECK (observed_session_count >= 1),
    UNIQUE (workspace_path, agent)
) STRICT;
`;
