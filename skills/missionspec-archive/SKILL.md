---
name: missionspec-archive
description: Preview canonical specification merges, verify fresh evidence and task completion, archive a completed MissionSpec change, or guide Archive recovery.
---

# MissionSpec — Archive Skill (`missionspec-archive`)

## When to Run
Invoke this skill when the developer asks to preview archive readiness, archive a completed and verified change, or inspect an interrupted Archive transaction.

## CLI Commands Called
- `missionspec status <id> --json`
- `missionspec archive <id> --dry-run --json`
- `missionspec archive <id> --revision <digest> [--session <uuid> --generation <n>] --json`

## Allowed Repository Writes
- Only via `missionspec archive <id> --revision <digest> ...` on explicit developer request.
- Never manually move `.missionspec/changes/<id>/` or hand-edit `.missionspec/specs/<capability>.json`.

## Archive Rules & Stop Contract
1. **Always Preview First (`--dry-run`):**
   - Run `missionspec status <id> --json` and `missionspec archive <id> --dry-run --json`.
   - Verify:
     - Current worktree and checkout match the change's `sourceWorktreeId` and `sourceCheckout` (`A49`, `A59`).
     - No restricted checkpoint awaits reapproval (`requiresReapproval: false`, `A45`).
     - All tasks are `done`.
     - All required runnable checks and manual criteria have `passed` evidence matching the approved `revision` and current application `treeDigest` on a clean working tree (`A3`, `GF4`).
     - Canonical `expectedDigest` baselines match and any `removedCriteria` (`A5`) are shown in the diff.
2. **Apply Only When Ready and Requested (`A11`, `A64`, `A65`):**
   - If any blocker is present, report the exact blocker and return incomplete work to **`missionspec-implement`** or **`missionspec-review`**.
   - When the change holds the active writer in this session, drain all editing operations and pass `--session <uuid> --generation <n>` (with the shutdown receipt when applicable) so Archive releases the writer atomically (`A11`).
3. **Interrupted Archive Recovery (`A11`, `A17`):**
   - If `status --json` reports `archiveRecovery`, present the phase (`prepared`, `committed`, `writerReleased`) and direct the developer to run `missionspec archive recover finish` (or `rollback` if still in `prepared`) in their terminal.
