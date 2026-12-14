# AGENTS.md — MissionSpec Repository Instructions

This repository implements **MissionSpec v1** (`@msn-control/missionspec`), a spec-driven development CLI and eight first-party agent skills.

## Source of Truth
- **Technical Design:** [`docs/design/missionspec-v1-technical-design-v0.32.md`](./docs/design/missionspec-v1-technical-design-v0.32.md) is the authoritative specification. Whenever any prompt, convenience assumption, or upstream reference conflicts with the technical design, **the technical design wins**.
- **Implementation Plan & Acceptance Matrix:** [`docs/plan/v1-implementation-plan.md`](./docs/plan/v1-implementation-plan.md) and [`docs/plan/acceptance-matrix.md`](./docs/plan/acceptance-matrix.md).

## Non-Negotiable Architecture Rules
1. **Git Worktree Boundary & Path Safety:**
   - Git is required. Resolve the nearest `.missionspec/config.json` without crossing the Git worktree root (`git rev-parse --show-toplevel`).
   - All paths stored in records or emitted in JSON are worktree-relative POSIX paths (`/`). Reject `..` traversal, absolute paths, and symlink escapes outside the worktree.
2. **Strict JSON & Schema Validation:**
   - All JSON records validate against bundled JSON Schema Draft 2020-12 definitions in `schemas/v1/` with `schemaVersion: 1` and `additionalProperties: false`.
   - Duplicate JSON keys in any object must be rejected before schema validation (`parseStrictJson`).
   - Timestamps are UTC ISO 8601. Change and capability IDs are lowercase slugs; requirement, criterion, and task IDs use `R-<uuid>`, `AC-<uuid>`, and `T-<uuid>`.
3. **Revision Digest (`RFC 8785` + `SHA-256`):**
   - Compute `revision` over the sorted canonical manifest of `change.json`, `design.md` (with an explicit absent entry when omitted), `proposal.md`, `requirements.json`, and `tasks.json`.
   - Serialize JSON inputs per RFC 8785 (JCS) and normalize Markdown line endings to LF (`\n`).
   - Keep `approval.json`, `progress.json`, `discovery.md`, `checkpoint.json`, `planning-checkpoint.json`, and `evidence/` outside the plan digest.
4. **Interactive Developer Approval Only:**
   - Only `missionspec approve <id> --revision <digest>` in an interactive developer terminal (or injected test prompt port) may write `approval.json`.
   - Agent skills **never** invoke `missionspec approve`.
   - Re-verify the digest under lock after developer confirmation, snapshot the plan to `history/<revision>/plan/`, and write `approval.json` atomically last.
5. **Read Paths Never Write:**
   - `status`, `spec list`, `spec show`, and `validate` must never mutate, initialize, or repair files.
6. **Ordered Locking, Atomic Writes & WAL Journaling:**
   - Always acquire locks in the order: **`archive` → `worktree writer` → `change` → `transaction`**.
   - Never hold locks while waiting on a child process or interactive developer input; release locks, wait, reacquire in order, and re-verify all preconditions.
   - Flush durable journals before multi-file mutations and use same-directory temp file + `fsync` + atomic `rename`.
7. **Direct Check Execution (`execFile` Only):**
   - Run approved check `argv` directly with `execFile` (`shell: false`). Reserve `attemptNumber` under lock before dispatch.
   - Never use a shell or silent fallback runner. Timeout or spawn failure records `unavailable` (exit `5`); non-zero exit records `failed` (exit `5`); interrupted runs remain `pending` and never record `passed`.
8. **CLI Envelope & Exit Codes:**
   - With `--json`, emit exactly one JSON object to `stdout`: `{schemaVersion: 1, command, ok, data, errors}`. Send logs and progress to `stderr`.
   - Deterministic exit codes: `0` success, `1` validation/operation failure, `2` usage/TTY error, `3` readiness/approval error, `4` conflict/fencing/recovery required, `5` check failed/unavailable.
9. **No Silent Stubs:**
   - Never report a stubbed feature as complete. Any deferred hook must carry an explicit `// TODO(<Task-ID>)` comment.

## Development Commands
- `pnpm build` — Compile TypeScript to `dist/`
- `pnpm lint` — Run ESLint across `src`, `test`, and `scripts`
- `pnpm typecheck` — Run `tsc --noEmit`
- `pnpm test` — Run Vitest suite
- `pnpm test:pack` — Pack npm tarball, install in an isolated prefix, and smoke-test `missionspec`
- `pnpm assets:render` — Deterministically render `assets/*.svg` into light/dark PNGs
