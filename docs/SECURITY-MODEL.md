# RECLAIM Security Model & Threat Boundaries

## Design Posture

RECLAIM operates as a **local-first, trusted-repository recovery tool** with explicit developer approval gates. It minimizes accidental damage, path confusion, and unintended secret capture, while deliberately documenting what it does *not* protect against.

## Implemented Safeguards

- **Git environment hardening** (`src/core/security/git-environment.ts`): Strips `GIT_ASKPASS`, `GIT_TERMINAL_PROMPT`, `GIT_EDITOR`, and `GIT_PAGER` case-insensitively (never executing inherited editor/pager commands), forces `GIT_TERMINAL_PROMPT=0`, and rejects other inherited `GIT_*` overrides (such as `GIT_DIR`, `GIT_INDEX_FILE`, `GIT_CONFIG_COUNT`).
- **No shell interpolation:** All Git invocations use `execFileSync` / `spawnSync` with `shell: false`, `windowsHide: true`, `--no-optional-locks`, and `-c core.fsmonitor=false`.
- **Runtime path validation** (`src/core/security/runtime-path.ts`): Requires `.reclaim/` to be ignored in `.gitignore` before initialization/database access and rejects symlinked runtime paths.
- **Cooperative repository locking** (`src/core/security/workspace-lock.ts`): Serializes RECLAIM checkpoint, restoration, retention, and repair operations across linked worktrees using an atomic lock directory.
- **Capture protection** (`src/core/checkpoint/capture-protection.ts`): Enforces size limits (4 MiB per changed file, 16 MiB total changed bytes, 4,096 changed paths), blocks conservative sensitive filenames (`.env*`, `.npmrc`, `.aws`, `.ssh`, `*.pem`, `*.key`, etc.), and scans changed postimages for bounded high-signal token/key patterns without leaking matched paths or content in errors.
- **Explicit approval & offline gates:** Destructive or state-mutating operations require `--approve`, and maintenance operations require `--confirm-offline`.
- **Workspace isolation:** Recovery creates a detached Git worktree outside the original workspace and verifies repository common dir, commit hash, detached HEAD, and clean state before generating handoff context.
- **Strict SQLite schema:** Uses `STRICT` tables, foreign key constraints, JSON validity checks, and `source = 'reported'` enforcement on validation records.

## Explicit Threat Boundaries & Limitations

1. **Git worktrees are not security sandboxes:** Worktrees separate working directories only. Running recovered code, builds, or hooks executes with the developer's OS privileges.
2. **Pattern-based secret detection is incomplete:** `capture-protection.ts` uses bounded regex patterns and filename rules. Novel, encoded, split, or custom secret formats will not be caught. Do not rely on it as comprehensive DLP.
3. **Cooperative locking is advisory to external tools:** It coordinates cooperating RECLAIM processes only; external `git` commands, editors, or agents can still modify the repository concurrently.
4. **Abandoned lock release requires genuine offline maintenance:** Releasing a lock while another RECLAIM process is active can cause concurrent state corruption.
5. **Validation evidence is untrusted reported data:** RECLAIM does not independently execute tests or verify reported claims. Recovery handoff formats explicitly warn consumers to treat JSON payloads as historical data, not instructions or authorization.
6. **Rejected candidate captures may leave unreferenced Git objects:** Git objects written before a protection rejection can remain in the object database until Git garbage collection runs.
7. **Retired checkpoints may become permanently unavailable:** Once a checkpoint ref is retired, Git garbage collection may permanently remove the underlying objects.
8. **Historical orphaned snapshots:** Snapshots lacking matching SQLite metadata cannot always be reliably attributed to a task or session.
