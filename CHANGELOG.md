# Changelog

All notable changes to RECLAIM are documented in this file.

## 0.5.0-alpha.0 (Phase 5.10 — Release Candidate on `phase-5-completion`)

### Added
- **Phase 5.10 — Final Release Readiness:**
  - Safe case-insensitive stripping of ambient `GIT_EDITOR` and `GIT_PAGER` in `src/core/security/git-environment.ts` with regression tests in `tests/git-environment.test.ts`.
  - Apache License 2.0 (`LICENSE`), updated `package.json` license metadata and `files` allowlist.
  - Aligned package, lockfile, CLI, README, and CHANGELOG version to `0.5.0-alpha.0` (no Git tag created yet).
- **Phase 5.5C — Explainable Evidence-Based Recommendations:**
  - New `src/core/recovery/recommendation-explain.ts` module providing qualitative evidence confidence (`none`, `low`, `moderate`, `reported-strong`), observed-vs-inferred separation, stale timestamp detection, contradictory signal detection, explicit rejection reasons, deterministic tie-break explanations, and text formatting.
  - Additive `explanation` on `RecoveryRecommendation`, `rejectionReasons` and `evidenceSignals` on `RankedCheckpoint`.
  - CLI `reclaim recommend --format <json|text>` (default `json` for backward compatibility).
  - Recovery handoff header now includes evidence confidence summary alongside policy.
  - Tests in `tests/recommendation-explain.test.ts`.
- **Phase 5.5D — Recovery Workflow Integration Testing:**
  - End-to-end integration test suite `tests/recovery-workflow-integration.test.ts` covering manual + new-file capture, capture manifests, validation recording, failure fingerprinting, strict/balanced/exploratory policies, isolated worktree restoration, handoff generation, approved task continuation with simulated Grok Build hook deduplication, lock contention, retention protection, and V6-to-V7 migration compatibility.
  - Local project verification skill `.agents/skills/reclaim-verify/SKILL.md`.
- **Phase 5.6 — Performance Benchmarking & Optimization:**
  - Reproducible benchmark script `scripts/benchmark.ts` (`npm run benchmark`).
  - Performance report `docs/PERFORMANCE.md` with real Windows 11 before/after measurements.
- **Phase 5.7 — Packaging & CI/CD:**
  - Production build config `tsconfig.build.json`, `clean`/`build`/`prepack` scripts, CLI shebang, `bin`/`main`/`types`/`exports`/`files`/`engines` metadata.
  - GitHub Actions CI matrix (`.github/workflows/ci.yml`) and security/audit workflow (`.github/workflows/security.yml`).
- **Phase 5.8 — Documentation:**
  - Updated `README.md` and `docs/ARCHITECTURE.md` (with Mermaid diagrams).
  - Added `docs/CLI-REFERENCE.md`, `docs/SECURITY-MODEL.md`, `docs/OPERATIONS-GUIDE.md`, `CONTRIBUTING.md`, `SECURITY.md`, and `CHANGELOG.md`.

### Changed
- `RankingService.rankTask()` prefetches workspace state once per ranking pass and passes it to `RecoveryService.preview()` (with Windows separator-safe `path.relative()` matching), reducing median ranking latency by 38–50% and recommendation latency by 40–53% on Windows without removing any integrity checks. Standalone `RecoveryService.preview()` and `RestorationService.restore()` continue to re-inspect live workspace state fresh.

## Earlier Milestones (on `main`)

- `0.3.0-alpha` (`package.json`) / existing tags `v0.2.0-alpha`, `v0.3.0-alpha`, `v0.4.0-alpha`:
  - Core SQLite V1–V7 schema, task/session/attempt/event lifecycle, isolated Git checkpoints, validation evidence & scoring, failure fingerprinting, ranking, worktree restoration, handoff generation, Grok Build hook adapter, cooperative locking, crash diagnostics & reconciliation, controlled new-file capture, capture manifests, sensitive-content/size protection, checkpoint retention & pinning, recovery policies, and developer-approved task continuation.
