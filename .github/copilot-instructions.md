# GitHub Copilot Instructions for MissionSpec

Follow all rules in [`AGENTS.md`](../AGENTS.md) and [`docs/design/missionspec-v1-technical-design-v0.32.md`](../docs/design/missionspec-v1-technical-design-v0.32.md).

## Key Engineering Conventions
- **Language & Runtime:** TypeScript (strict, ESM, `NodeNext`), Node.js `>=22.0.0`, tested on Node 22 and 24 across macOS, Linux, and Windows.
- **Git Invocations:** Always invoke `git` via `execFile` with `-z` (NUL-delimited output) where supported and normalize paths to worktree-relative POSIX format.
- **Validation & Schemas:** Use `parseStrictJson` (rejecting duplicate keys) followed by Ajv Draft 2020-12 validation against `schemas/v1/*.schema.json`.
- **Single Pure Planner:** Route `validate`, Review diffs, `approve` preflight, and `archive` preview/execution through `src/core/planner.ts`.
- **Verification before Commit:** Run `pnpm lint && pnpm typecheck && pnpm test` before every commit.
