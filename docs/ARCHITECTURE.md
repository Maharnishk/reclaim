# RECLAIM Architecture

## Overview

RECLAIM is a modular, local-first, crash-resilient recovery engine for AI coding agents written in TypeScript on Node.js 22+ using built-in `node:sqlite` and Git.

## Architectural Layers

```mermaid
flowchart TD
    CLI["CLI Layer (src/cli/)"] --> Services
    Adapter["Grok Build Adapter (src/adapters/grok-build/)"] --> Services

    subgraph Services["Service Layer (src/storage/)"]
        StateSvc["StateService / IngestionService"]
        CpSvc["CheckpointService / Retention / Repair"]
        RecSvc["RankingService / RecommendationService"]
        RestSvc["RestorationService / HandoffService"]
        MaintSvc["ReconciliationService / TaskContinuationService"]
    end

    Services --> Core
    Services --> Repos["SQLite Repositories (src/storage/repositories/)"]

    subgraph Core["Core Engine (src/core/)"]
        CheckpointCore["checkpoint: git, snapshot, manifest, protection, new-files"]
        RecoveryCore["recovery: scoring, evidence, policy, fingerprint, recommendation-explain"]
        SecurityCore["security: git-environment, workspace-guard, runtime-path, workspace-lock"]
        StateCore["state / session / validation / event / agent"]
    end

    Repos --> SQLite[("SQLite DB (V7, WAL, STRICT tables)")]
    CheckpointCore --> Git[("Git Objects & refs/reclaim/checkpoints/*")]
```

| Layer | Directory | Responsibility |
|---|---|---|
| Domain Types | `src/types/` | Contracts for tasks, sessions, attempts, events, checkpoints, validations, rankings, recommendations, handoffs |
| Core Engine | `src/core/` | Pure domain logic: Git execution, snapshots, manifests, capture protection, scoring, evidence, policy, explainability, fingerprinting, security guards |
| Persistence & Services | `src/storage/` | SQLite initialization, V1–V7 migrations, transactions, repositories, lifecycle, checkpoint, ranking, recommendation, restoration, handoff, retention, repair, reconciliation, continuation |
| Agent Adapters | `src/adapters/grok-build/` | Normalizes Grok Build session lifecycle events and runs opt-in automatic checkpoint capture |
| CLI | `src/cli/` | 24-command Commander CLI (`dist/cli/index.js`) with explicit approval and offline maintenance gates |

## Recovery Lifecycle

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Agent as Agent / Hook
    participant Rec as RECLAIM Services
    participant DB as SQLite (V7)
    participant Git as Git Repo / Worktree

    Agent->>Rec: session_start / manual run start
    Rec->>DB: Record task, session, attempt (WAL txn)
    Agent->>Rec: Capture checkpoint (optional new files)
    Rec->>Git: Acquire cooperative lock, temp index, write commit & ref
    Rec->>DB: Persist checkpoint & capture manifest event
    Dev->>Rec: Record reported validation evidence
    Rec->>DB: Insert validation record (source = 'reported')
    Agent->>Rec: Fail / interrupt / session_end
    Rec->>DB: Record terminal status & failure reason
    Dev->>Rec: recommend <task-id> --policy <mode>
    Rec->>DB: Query history, score, evidence, fingerprints
    Rec->>Git: Inspect workspace once & verify checkpoint refs
    Rec-->>Dev: Recommendation + explanation + confidence + comparisons
    Dev->>Rec: recover <task-id> --checkpoint <id> --approve
    Rec->>Git: Recheck workspace fresh, add detached isolated worktree
    Rec-->>Dev: Restoration JSON (original workspace untouched)
    Dev->>Rec: context <task-id> --restoration <file> --approve
    Rec-->>Dev: Verified recovery handoff context
```

## Storage Model & Schema Migrations (V1–V7)

RECLAIM stores execution metadata and validation history in `.reclaim/reclaim.db` using SQLite `STRICT` tables, foreign keys, `WAL` journaling, and transactional `BEGIN IMMEDIATE` migrations:

- **V1:** `tasks`, `sessions`, `attempts`, `events` + indexes
- **V2:** `checkpoints` + session/attempt indexes
- **V3:** `validations` (enforces `source = 'reported'` and valid test-count constraints)
- **V4:** `agent_event_receipts` + unique `(agent, external_session_id)` index on `sessions`
- **V5:** `agent_receipt_reviews` (audit records for acknowledged unresolved events)
- **V6:** `checkpoint_retention` (`pinned`, `pending`, `retired`) + trigger blocking new validation rows on pending/retired checkpoints
- **V7:** `task_continuation_requests` (one-time developer-approved continuation requests per workspace and agent)

Git objects and `refs/reclaim/checkpoints/<checkpoint-id>` store snapshots separately. Because SQLite and Git are not transactionally atomic across processes, RECLAIM provides `inspect-recovery`, `acknowledge-receipt`, `release-lock`, and `repair-checkpoint-ref` for crash reconciliation.

## Core Invariants

1. **No silent history deletion:** Historical evidence and checkpoint metadata are preserved even on retirement.
2. **No automatic replay of uncertain events:** Processing/uncertain receipts require explicit developer review.
3. **Original workspace preservation:** Recovery always restores into a separate detached Git worktree outside the original working tree.
4. **Fresh eligibility recheck:** `RankingService` may prefetch workspace state within a single ranking pass, but `RestorationService` and standalone `RecoveryService.preview()` always re-inspect live workspace state.
5. **Explicit approval & offline gates:** Mutations require `--approve`; maintenance commands also require `--confirm-offline`.
6. **Non-verified evidence:** Validation evidence is stored and displayed strictly as reported (`source = 'reported'`).
