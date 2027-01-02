# Contributing to RECLAIM

## Development Setup

- Node.js `>=22.19.0`
- Git
- npm

```bash
npm ci
npm run typecheck
npm run build
```

## Verification

Before opening a pull request:

1. Run `npm run typecheck`.
2. Run `npm test` (unset ambient `GIT_EDITOR` / `GIT_PAGER` if your terminal exports them).
3. Run `npm run build` and verify the compiled CLI (`node dist/cli/index.js --help`).
4. For performance-sensitive changes, run `npm run benchmark` and report measured before/after numbers.

## Architectural Guidelines

- Keep changes minimal, maintainable, and local-first.
- Do not silently delete historical evidence or automatically replay uncertain events.
- Never overwrite the original developer workspace during recovery.
- Preserve cooperative locking, Git environment restrictions, capture protection, and explicit approval gates.
- Do not weaken tests to make checks pass.
- Use disposable temporary repositories and databases in tests.
