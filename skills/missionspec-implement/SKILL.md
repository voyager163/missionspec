---
name: missionspec-implement
description: Claim the generation-fenced worktree writer for an approved MissionSpec revision, execute eligible tasks, and run project verification checks.
---

# MissionSpec — Implement Skill (`missionspec-implement`)

## When to Run
Invoke this skill when the developer asks to implement an approved change (`"Implement"`, `"Implement the approved change"`, or resuming implementation in a fresh session).

## CLI Commands Called
- `missionspec status <id> --json`
- `missionspec resume <id> --json` (read-only handoff preview when a checkpoint exists)
- `missionspec resume <id> --claim --session <uuid> --revision <digest> [--handoff-ref <ref>] --json`
- `missionspec task <id> <task-id> <start|done|block|unblock> --revision <digest> --session <uuid> --generation <n> [--note <text>] --json`
- `missionspec check run <id> <check-id> --revision <digest> --session <uuid> --generation <n> --json`

## Allowed Repository Writes
- **Before Claim:** Zero application file edits.
- **After Valid Writer Grant (`generation >= 1`):** Scoped application source and test files in the current worktree and `sourceCheckout`, plus task progress (`progress.json`) and check attempts (`evidence/attempts/*`) exclusively via the MissionSpec CLI.
- Never modify plan files (`change.json`, `proposal.md`, `design.md`, `requirements.json`, `tasks.json`) or `approval.json` during Implement.

## Implementation Rules & Handoff Contract
1. **Verify Approval & Claim Writer First (`A1`, `A4`, `A7`, `A8`, `A15`):**
   - Run `missionspec status <id> --json`. If `readiness.canImplement` is `false` (`APPROVAL_REQUIRED`, `REVISION_MISMATCH`, `PAUSED_EDITS_PRESENT`, `WRITER_ACTIVE`, `RECOVERY_REQUIRED`), stop immediately without editing any files and report `nextSteps`.
   - If a released checkpoint exists, run `missionspec resume <id> --json` to preview the exact `handoffRef` and verify zero `HEAD`, index, or working-file drift before claiming (`A9`, `A12`, `A52`).
   - Claim the worktree writer via `missionspec resume <id> --claim --session <uuid> --revision <digest> [--handoff-ref <ref>] --json`. Before making the first edit after a handoff claim, confirm staged and unstaged changes match the previewed baseline.
2. **Follow the Deterministic Task Cursor:**
   - Resume the `in_progress` task first, or start the first eligible `pending` task (`missionspec task <id> <task-id> start ...`).
   - Never mark a task `done` when its implementation is stubbed or incomplete.
3. **Run Approved Checks Honestly (`A3`, `GF4`):**
   - Commit or ensure a clean application tree outside `.missionspec/` before running `missionspec check run <id> <check-id> ...`.
   - Report actual outcomes (`passed`, `failed`, `unavailable`). Never substitute a fallback command or fabricate a passing result.
4. **Scope Changes Return to Review:**
   - If implementation reveals that a requirement, criterion, check `argv`, or task dependency must change, stop editing code and route back to **`missionspec-draft`** / **`missionspec-review`** for reapproval.
