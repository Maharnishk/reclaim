
# RECLAIM Architecture

## Overview

RECLAIM is a modular, local-first recovery engine for AI-assisted
software development.

## Architectural Layers

### 1. Domain Layer

Location: src/types/

Defines tasks, sessions, attempts, events, checkpoints,
validation evidence, and recovery recommendations.

### 2. Core Engine

Location: src/core/

Contains domain logic for:

- Execution lifecycle transitions
- Git workspace inspection
- Snapshot creation
- Checkpoint comparison
- Validation evidence
- Checkpoint scoring
- Evidence assessment
- Failure fingerprinting

### 3. Persistence Layer

Location: src/storage/

Responsible for:

- SQLite database initialization
- Schema migrations
- Database repositories
- Transaction management
- Persistent execution history

### 4. Service Layer

Coordinates domain logic and persistence through:

- StateService
- CheckpointService
- RecoveryService
- RestorationService
- FailureService
- RankingService
- ContextService
- RecommendationService

### 5. Agent Integration Layer

Planned.

Provides adapters for integrating external coding agents
with the RECLAIM execution and recovery lifecycle.

## Recovery Lifecycle

1. Register a development task.
2. Create an agent session and attempt.
3. Capture useful implementation progress.
4. Record validation evidence.
5. Record unsuccessful or interrupted execution.
6. Analyze historical failure patterns.
7. Rank available checkpoints.
8. Generate a recovery recommendation.
9. Obtain developer approval.
10. Restore into an isolated Git worktree.

## Storage

SQLite stores execution metadata and validation history.

Git objects and local checkpoint references store snapshots.

These two storage mechanisms are not transactionally atomic.
Crash reconciliation remains a planned improvement.

## Trust Boundaries

Agent-provided validation results and historical metadata
must be treated as untrusted reported information.

Recovery recommendations do not grant execution permissions.

Git worktrees separate working directories but do not
provide operating-system security isolation.

## Testing Strategy

- Unit tests
- Repository tests
- State transition tests
- Integration tests
- End-to-end recovery tests
- Synthetic recovery strategy benchmarks
