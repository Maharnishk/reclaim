# RECLAIM Operations & Integration Guide

## Grok Build Integration

`src/adapters/grok-build/` normalizes Grok Build `session_start` / `SessionStart` and `session_end` / `SessionEnd` hook events.

- **Important distinction:** Automated tests in this repository exercise *simulated* Grok Build hook payloads (`tests/grok-hook.test.ts`, `tests/hook-security-regression.test.ts`, `tests/recovery-workflow-integration.test.ts`). Live integration with an external Grok Build installation has not been independently verified here.
- Events are deduplicated persistently in `agent_event_receipts` (`PRIMARY KEY (agent, event_id)`). Conflicting payloads with the same event ID are rejected, and unresolved receipts are never automatically replayed.
- Automatic checkpoint capture on `session_end` is **opt-in** (`"autoCheckpoint": true` in `.reclaim/grok-config.json`). A failed automatic checkpoint capture never suppresses recording the genuine session termination.

## Checkpoint Capture Policy & Manifests

- By default, checkpoints capture **tracked changes** using a private temporary `GIT_INDEX_FILE` so `HEAD` and the developer's index are untouched.
- New (untracked) files are captured **only when explicitly selected** via `--include-new <paths...>` or trusted local `autoIncludeNewFiles` in `.reclaim/grok-config.json`. Raw hook payloads cannot select new files.
- Each `checkpoint.created` event persists a bounded `captureManifest` recording added, modified, and deleted paths (and any omitted counts). View it with:
  ```bash
  reclaim checkpoint-manifest <task-id> --checkpoint <checkpoint-id>
  ```
- Historical checkpoints created before manifests were introduced report `{ status: "unavailable" }`.

## Recovery Policies, Scoring & Explainability

| Policy | Evidence Requirement |
|---|---|
| `strict` | Passing `test` validation with complete counts (`passedTests`/`totalTests`), and every recorded validation kind must be `passed` and `reported-complete`. |
| `balanced` *(default)* | Positive heuristic score (`totalScore > 0`), positive completeness (`completenessScore > 0`), and no internal inconsistencies. |
| `exploratory` | Permits unvalidated or unsuccessful work (explicitly warned). Cannot bypass workspace integrity, retention, or inconsistency gates. |

Heuristic validation weights (`src/core/recovery/scoring.ts`): `test` = 50, `typecheck` = 25, `build` = 15, `lint` = 10. All scores are **heuristic summaries of reported evidence**, never calibrated probabilities or proof of correctness.

Qualitative evidence confidence levels (`src/core/recovery/recommendation-explain.ts`): `none`, `low`, `moderate`, `reported-strong`. Stale timestamps (validation recorded before checkpoint creation) and contradictory signals (e.g., passing tests alongside failing typecheck/build/lint, or historical flips within a kind) automatically lower confidence to `low` and emit warnings.

Deterministic ranking order:
1. Eligibility tier (`recommendable` > `preview.eligible` > blocked/unavailable)
2. Heuristic validation score (descending)
3. Evidence completeness score (descending)
4. Checkpoint creation timestamp (descending)
5. Checkpoint ID (lexicographical ascending)

## Task Continuation

To continue an interrupted or failed task in the next Grok Build session (10-minute expiry, one-time use):

```bash
reclaim continue-next-session <task-id> --confirm-offline --approve
reclaim continuation-status
reclaim cancel-continuation <request-id> --approve
```

Continuation is never inferred from raw hook fields or task names.

## Crash Reconciliation & Retention

1. Inspect unresolved locks, receipts, and missing/mismatched checkpoint refs (read-only):
   ```bash
   reclaim inspect-recovery
   ```
2. After stopping all cooperating processes, resolve items explicitly:
   - `reclaim acknowledge-receipt ... --confirm-offline --approve`
   - `reclaim release-lock --token <token> --confirm-offline --approve`
   - `reclaim repair-checkpoint-ref <id> --commit <hash> --confirm-offline --approve`
3. Retention protects running/interrupted/failed tasks, recent checkpoints (< 30 days), checkpoints with any validation evidence, pinned checkpoints, and the latest available checkpoint per attempt. Preview with `reclaim retention-preview`.

## Database Migrations

`openDatabase()` migrates SQLite schema V1–V7 inside a `BEGIN IMMEDIATE` transaction and rolls back on failure. Read-only inspection commands (`inspect-recovery`, `retention-preview`, `continuation-status`) open the database with `{ readOnly: true }` and never mutate or migrate it.

## Troubleshooting

- **`Unsupported Git environment override: GIT_EDITOR` (or `GIT_PAGER`):** Unset ambient `GIT_EDITOR` / `GIT_PAGER` in your shell before running RECLAIM or `npm test`.
- **`Add .reclaim/ to .gitignore before initialization`:** Add `.reclaim/` to the repository's `.gitignore` before running `reclaim init`.
- **`WORKSPACE_DIRTY` during recovery:** Commit or stash ordinary changes, or pass `--allow-dirty` only when changes are ordinary unstaged modifications/deletions/untracked files.
- **Slow tests on Windows:** Use `npm test` (already configured with `--maxWorkers=2 --testTimeout=30000`).

## Reproducible End-to-End Demo

Run the complete automated end-to-end demo (uses disposable temp Git repo and SQLite DB):

```bash
node ./node_modules/vitest/vitest.mjs run --maxWorkers=2 --testTimeout=30000 tests/recovery-workflow-integration.test.ts
```

Or run the synthetic recovery intelligence benchmark:

```bash
node ./node_modules/vitest/vitest.mjs run --maxWorkers=2 --testTimeout=30000 tests/recovery-benchmark.test.ts
```
