# RECLAIM CLI Reference

Run via `reclaim <command>` (when installed), `node dist/cli/index.js <command>` (after `npm run build`), or `npm run reclaim -- <command>` (in development).

## Diagnostics & Inspection

| Command | Description |
|---|---|
| `reclaim doctor` | Inspect Node version, Git version, workspace state, initialization status, and platform |
| `reclaim init --title <title> --description <desc>` | Initialize `.reclaim/reclaim.db` and `.reclaim/grok-config.json` (requires `.reclaim/` in `.gitignore`) |
| `reclaim status` | Display workspace status and task counts by state |
| `reclaim tasks` | List all tracked tasks |
| `reclaim checkpoints <task-id>` | List checkpoints captured for a task |
| `reclaim checkpoint-manifest <task-id> --checkpoint <id>` | Show recorded capture manifest coverage and changed paths |
| `reclaim failures <task-id>` | Analyze repeated failure fingerprints for a task |
| `reclaim inspect-recovery` | Read-only crash diagnostics: unresolved locks, receipts, and checkpoint references |
| `reclaim inspect-unmatched-checkpoint <checkpoint-id> --commit <hash>` | Inspect an unmatched snapshot without changing state |
| `reclaim retention-preview` | Read-only preview of checkpoint retention eligibility and reasons |
| `reclaim continuation-status` | Read-only inspection of any armed continuation request |

## Checkpointing & Validation Evidence

| Command | Description |
|---|---|
| `reclaim capture-checkpoint <task-id> --session <id> --attempt <id> --label <text> [--include-new <paths...>] --approve` | Capture an active execution (tracked changes + optional explicitly selected untracked source files) |
| `reclaim record-validation <task-id> --checkpoint <id> --kind <test\|typecheck\|build\|lint> --status <passed\|failed\|error> --duration-ms <ms> --summary <text> [--passed-tests <n> --total-tests <n>]` | Record reported validation evidence for a checkpoint |

## Recovery Recommendations, Restoration & Handoff

| Command | Description |
|---|---|
| `reclaim recommend <task-id> [--policy <strict\|balanced\|exploratory>] [--format <json\|text>] [--allow-dirty]` | Generate an explainable recovery recommendation (default: `balanced`, `json`) |
| `reclaim recover <task-id> --checkpoint <id> --output <dir> [--policy <mode>] [--allow-dirty] --approve` | Restore an explicitly approved recommended checkpoint into an isolated detached Git worktree |
| `reclaim context <task-id> --restoration <file> [--policy <mode>] [--allow-dirty] --approve` | Generate a verified recovery handoff context referencing the restored worktree |

## Maintenance & Continuation (Approval Required)

| Command | Description |
|---|---|
| `reclaim acknowledge-receipt --agent <agent> --event <id> --status <processing\|uncertain> --updated-at <ts> --reason <text> --confirm-offline --approve` | Record developer review of an unresolved event without replaying it |
| `reclaim release-lock --token <token> --confirm-offline --approve` | Remove an explicitly inspected empty abandoned lock directory |
| `reclaim repair-checkpoint-ref <checkpoint-id> --commit <hash> --confirm-offline --approve` | Recreate a missing checkpoint ref from verified metadata |
| `reclaim pin-checkpoint <checkpoint-id> --commit <hash> --confirm-offline --approve` | Pin a checkpoint to protect it from retirement |
| `reclaim unpin-checkpoint <checkpoint-id> --commit <hash> --confirm-offline --approve` | Remove a checkpoint pin |
| `reclaim retire-checkpoint <checkpoint-id> --commit <hash> --confirm-offline --approve` | Retire an eligible older checkpoint reference while retaining SQLite history |
| `reclaim continue-next-session <task-id> --confirm-offline --approve` | Arm a one-time continuation request (10-minute expiry) for the next Grok Build session |
| `reclaim cancel-continuation <request-id> --approve` | Cancel the exact unconsumed continuation request |
