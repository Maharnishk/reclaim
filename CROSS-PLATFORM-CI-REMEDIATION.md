# RECLAIM — Cross-Platform CI Failure Remediation

**Date:** 2027-01-03  
**Branch:** `phase-5-completion` (PR #1 → `main`)  

---

## 1. Confirmed Root Causes

### Failure 1 — macOS (`tests/recovery-workflow-integration.test.ts:207`)
- **Error:** `Task does not belong to this workspace` in `assertContinuationTask` (`src/storage/task-continuation.ts:14–16`).
- **Root Cause:** On macOS, `os.tmpdir()` returns `/var/folders/...`, which is a symlink to `/private/var/folders/...`. `state.startRun()` stored the raw symlinked path in `tasks.workspace_path`, while `TaskContinuationService.arm()` passed the canonicalized root (`/private/var/folders/...`) into `assertContinuationTask()`. Line 14 checked `relative(root, task.workspacePath) !== ""` **before** canonicalizing `task.workspacePath`, falsely rejecting the exact same repository.

### Failure 2 — Windows (`src/core/security/workspace-guard.ts:12`)
- **Error:** `Run RECLAIM from the Git repository root` across `workspace-guard.ts`, `workspace-lock.ts`, `checkpoint-service.ts`, and `tests/workspace-lock.test.ts`.
- **Root Cause:** On Windows GitHub Actions runners (`windows-latest`), `os.tmpdir()` returns an **8.3 short path** (`C:\Users\RUNNER~1\...`), whereas `git rev-parse --show-toplevel` returns the **long path** (`C:\Users\runneradmin\...`). Node.js `fs.realpathSync()` does **not** expand 8.3 short names on Windows, while `fs.realpathSync.native()` calls Win32 `GetFinalPathNameByHandleW` and resolves short names, symlinks, junctions, and canonical drive-letter casing consistently.

---

## 2. Affected Files & Implementation Changes

- **`src/core/security/workspace-guard.ts`:**
  - Added shared `canonicalizePath(path: string): string` using `realpathSync.native(path)`.
  - Added shared `isSameWorkspacePath(left: string, right: string): boolean` comparing `relative(canonicalizePath(left), canonicalizePath(right)) === ""`.
  - Updated `requireWorkspaceRoot()` to use `canonicalizePath()` and `isSameWorkspacePath()`.
- **`src/storage/task-continuation.ts`:**
  - Updated `assertContinuationTask()` to use `isSameWorkspacePath(root, task.workspacePath)` instead of comparing canonical `root` against raw `task.workspacePath`.
- **`tests/runtime-security.test.ts` & `tests/task-continuation.test.ts`:**
  - Added regression tests covering non-canonical path aliases (`nested/..`, `.`), distinct-repo rejection, nested-directory rejection, and symlink/junction alias verification when permitted by the OS.

---

## 3. Security Implications

- **No security checks weakened:** Repository-root restrictions, workspace ownership checks, nested-directory rejection, distinct-repository rejection, and path traversal protections are all preserved.
- **No blind lowercasing:** Case-sensitive POSIX paths remain case-sensitive; canonicalization delegates to OS-native `realpathSync.native()`.
- **Separate repos & linked worktrees preserved:** `isSameWorkspacePath()` compares exact resolved repository roots and rejects distinct directories.

---

## 4. Actual Local Verification Results (Windows 11, Node `v22.19.0`)

| Check | Result |
|---|---|
| `npm run typecheck` | **Pass** (0 errors) |
| `npm run build` | **Pass** (`dist/` built cleanly) |
| `tests/runtime-security.test.ts` | **Pass** — 7/7 tests |
| `tests/workspace-lock.test.ts` | **Pass** — 7/7 tests |
| `tests/task-continuation.test.ts` | **Pass** — 11/11 tests |
| `tests/recovery-workflow-integration.test.ts` | **Pass** — 4/4 tests |
| `npm audit --audit-level=high` | **Pass** — `found 0 vulnerabilities` |

*Note on symlink sub-assertions in the Windows sandbox:* Creating symlinks/junctions inside the local Windows sandbox throws `EPERM`; the tests always assert non-canonical path equivalence (`nested/..`, `.`) and distinct-repo rejection on every OS, and also execute the symlink/junction assertions on platforms/environments where `symlinkSync` is permitted (including Linux/macOS CI).

---

## 5. Remote Workflow Status & Remaining Blockers

- Pushing this commit to `origin/phase-5-completion` automatically updates PR #1 and re-triggers the 3-OS GitHub Actions CI matrix (`ubuntu-latest`, `windows-latest`, `macos-latest`).
- Because `gh` CLI is not installed in this environment, verify the updated PR #1 check results at:
  https://github.com/Maharnishk/reclaim/actions
- Do not declare Windows/macOS CI green until GitHub Actions finishes and passes on all three operating systems.
