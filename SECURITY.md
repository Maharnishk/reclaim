# Security Policy

## Reporting a Vulnerability

If you discover a security issue in RECLAIM, please do not open a public issue with exploit details or sensitive information. Report it privately to the repository maintainer with steps to reproduce and affected versions.

## Scope & Known Boundaries

RECLAIM is a local-first, trusted-repository recovery engine. Please review [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md) for documented threat boundaries, including:

- Git worktrees are directory isolation mechanisms, not security sandboxes.
- Pattern-based secret detection is bounded and incomplete.
- Cooperative locking does not control external Git processes.
- Reported validation evidence is not independently verified.

## Never Commit

Do not commit `.reclaim/`, SQLite database files (`*.db`, `*.sqlite*`), `.env` files, private keys, or package tarballs (`*.tgz`).
