---
name: reclaim-verify
description: Project-specific verification workflow for RECLAIM (typecheck, targeted tests, full test suite, build, and pack check).
---

# RECLAIM Verification Skill

Use these commands from the `reclaim/` repository root after reviewing them.

## 1. Typecheck
```powershell
npm run typecheck
```

## 2. Targeted Tests
> Note: On shells that set ambient `GIT_EDITOR` or `GIT_PAGER`, RECLAIM's `assertGitEnvironment` will reject them unless unset first.

```powershell
Remove-Item Env:GIT_EDITOR, Env:GIT_PAGER -ErrorAction SilentlyContinue
node ./node_modules/vitest/vitest.mjs run --maxWorkers=2 --testTimeout=30000 <test-file-paths>
```

## 3. Full Regression Suite
```powershell
Remove-Item Env:GIT_EDITOR, Env:GIT_PAGER -ErrorAction SilentlyContinue
npm test
```

## 4. Production Build & Package Verification
```powershell
npm run build
npm pack --dry-run
```
