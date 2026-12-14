# Contributing to MissionSpec

Thank you for contributing to **MissionSpec** (`@msn-control/missionspec`).

## Prerequisites
- **Node.js:** `>= 22.0.0` (Node 22 LTS and Node 24 are tested in CI)
- **Package Manager:** `pnpm` (`10.x`)
- **Git:** Required for worktree resolution and integration tests

## Setup & Verification
```bash
pnpm install
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm test:pack
```

## Specification-Driven Workflow
1. Check [`docs/design/missionspec-v1-technical-design-v0.32.md`](./docs/design/missionspec-v1-technical-design-v0.32.md) and [`docs/plan/acceptance-matrix.md`](./docs/plan/acceptance-matrix.md) before changing CLI contracts, schemas, or skill files.
2. All 8 canonical skill templates live in `skills/<name>/SKILL.md`. Host adapters copy from these canonical files—do not diverge host copies.
3. If you update `assets/*.svg` or `scripts/render-assets.mjs`, run `pnpm assets:render` and commit the regenerated PNGs.
4. Keep commits small, focused, and formatted with Conventional Commits (`feat(...)`, `fix(...)`, `docs(...)`, `test(...)`).
5. Every pull request must pass the CI matrix (`Node 22/24 × macOS/Linux/Windows`), the `npm pack` smoke check, and the `AI Review Gate` check in the `AI Code Review` workflow.
