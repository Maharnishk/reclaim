# RECLAIM

**Local-first, evidence-driven, crash-resilient recovery engine for AI coding agents.**

RECLAIM preserves meaningful development progress across failed or interrupted AI coding sessions. Instead of restarting from scratch or blindly restoring the latest snapshot, it evaluates historical execution records, reported validation evidence, checkpoint integrity, and recovery policy rules to recommend a suitable checkpoint and restore it into an isolated Git worktree without overwriting the original workspace.

## Status

- **Package Version:** `0.3.0-alpha` (existing Git tag `v0.4.0-alpha`; proposed alpha RC version noted in `PHASE-5-FINAL-REPORT.md`)
- **SQLite Schema:** V7 (`node:sqlite` `DatabaseSync`)
- **Verified Environment:** Windows 11, Node.js `v22.19.0`, npm `11.21.1`, Git `2.51.0.windows.1` (Linux/macOS CI matrix configured, pending remote CI verification)

## Key Capabilities

- Persistent task, session, attempt, and event lifecycle tracking in SQLite (strict tables, transactional writes, schema V1–V7 migrations)
- Isolated Git checkpoint capture with temporary index files (leaves `HEAD` and the developer's index untouched)
- Controlled opt-in new-file capture and persisted capture manifests
- Conservative sensitive-content pattern checks and changed-file/path/total-byte limits
- Reported validation evidence recording, scoring, completeness assessment, and failure fingerprinting
- Explainable recovery recommendations (`strict`, `balanced`, and `exploratory` policies) with qualitative confidence levels, observed vs. inferred facts, candidate comparisons, rejection reasons, and stale/contradictory evidence warnings
- Developer-approved restoration into isolated Git worktrees with verified recovery handoff context
- Cooperative repository locking, crash recovery diagnostics (`inspect-recovery`), receipt review, abandoned lock release, checkpoint ref repair, retention/pinning, and developer-approved one-time task continuation
- Grok Build hook adapter (verified via simulated hook event tests)

## Requirements

- Node.js `>=22.5.0` (verified on `v22.19.0`)
- Git
- npm

## Installation & Quick Start

```bash
npm ci
npm run typecheck
npm run build
```

Run tests (use the built-in script settings; avoid duplicating worker/timeout flags):

```bash
npm test
```

> **Note:** On shells that set ambient `GIT_EDITOR` or `GIT_PAGER` (common in some IDE terminals), `assertGitEnvironment` rejects them. Unset those variables before running tests or CLI commands.

Run reproducible benchmarks:

```bash
npm run benchmark
```

Initialize and use RECLAIM in a Git repository (ensure `.reclaim/` is in `.gitignore` first):

```bash
node dist/cli/index.js doctor
node dist/cli/index.js init --title "Implement feature" --description "Build feature X"
node dist/cli/index.js status
node dist/cli/index.js tasks
node dist/cli/index.js recommend <task-id> --policy balanced --format text
node dist/cli/index.js recover <task-id> --checkpoint <cp-id> --output <parent-dir> --policy balanced --approve
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — Layers, Mermaid diagrams, recovery lifecycle, storage model, and migrations
- [CLI Reference](docs/CLI-REFERENCE.md) — Complete reference for all 24 CLI commands
- [Operations & Integration Guide](docs/OPERATIONS-GUIDE.md) — Grok Build hooks, capture policies, manifests, recovery policies, scoring, continuation, crash reconciliation, retention, troubleshooting, and reproducible demo
- [Security Model & Threat Boundaries](docs/SECURITY-MODEL.md) — Guarantees, trust boundaries, and explicit limitations
- [Performance Benchmark Report](docs/PERFORMANCE.md) — Reproducible measurements and before/after optimization results
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)

## Known Limitations

- **Cooperative locking** does not control external Git processes.
- **Abandoned lock release** requires genuine offline maintenance (all cooperating processes stopped).
- **Reported validation evidence** is recorded as reported, not independently verified.
- **Pattern-based secret detection** is bounded and heuristic, not comprehensive protection.
- **Rejected candidate captures** may leave unreferenced Git objects until garbage collection.
- **Git worktrees** isolate working directories, not malware or untrusted code execution (they are not security sandboxes).
- **Retired checkpoints** may become permanently unavailable after Git garbage collection.
- **Historical orphaned snapshots** cannot always be reliably attributed to a task or session.
- **Grok Build integration** has been tested with simulated hook events, not live external Grok Build sessions.
- **Cross-platform support:** Locally verified on Windows 11; Linux and macOS CI workflows are configured but not yet remotely verified.

## License

`package.json` currently lists `ISC` from initial scaffolding, while public license selection has not yet been formally approved by the repository owner. Treat licensing as an open release decision prior to public distribution.
