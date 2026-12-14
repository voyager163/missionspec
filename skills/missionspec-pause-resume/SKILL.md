---
name: missionspec-pause-resume
description: Capture and restore checkpoints across Discovery, Draft, Review, and Implement sessions while preserving Git index and working-tree layers.
---

# MissionSpec — Pause and Resume Skill (`missionspec-pause-resume`)

## When to Run
Invoke this skill whenever the developer asks to `"Pause"` or `"Resume"` work at any step (unnamed Discovery topic, named Draft/Review planning, or active Implement work), or when reconciling intentional Git drift on a paused checkpoint.

## CLI Commands Called
- `missionspec status [<id>] --json` / `missionspec status --topics --json`
- `missionspec pause <id> --revision <digest> --session <sender> --generation <n> --json`
- `missionspec pause <id> --step <draft|review> --json`
- `missionspec pause --discovery --title <text> --json` / `missionspec pause --topic <topic-id> --json`
- `missionspec pause --retry <request-id> --json` / `missionspec pause --ack <request-id> --checkpoint <checkpoint-id> --json` / `missionspec pause --dismiss <request-id> --json`
- `missionspec resume <id> [--planning | --claim --session <receiver> --revision <digest> --handoff-ref <ref>] --json`
- `missionspec resume --topic <topic-id> --json`
- `missionspec checkpoint reconcile <id> --handoff-ref <ref> [--accept-head-change] --dry-run --json`

## Allowed Repository Writes
- Only checkpoint and reservation records written through `missionspec pause` and `missionspec resume`.
- **Never run `git add`, `git stage`, `git reset`, `git checkout`, `git stash`, or `git commit` as part of Pause or Resume.** Both the Git index (staged hunks) and working-tree files (unstaged hunks, deletions, untracked files) must remain untouched.

## Pause & Resume Rules
1. **Pausing Active Implementation (`A1`, `A15`, `A19`, `A46`):**
   - Stop scheduling new edits and drain or cancel all file-writing child processes before calling `missionspec pause <id> --revision <digest> --session <sender> --generation <n> --json`.
   - Once `pause` succeeds and releases the writer, make zero further file edits or task mutations in the sending session.
2. **Pausing Discovery, Draft, or Review (`A36`, `A40`, `A47`, `A48`, `A51`, `A54`, `A57`, `A61`):**
   - Read `sourceWorktreeId` and `sourceCheckout` from `status --json` (or `status --topics --json`) and submit the structured planning/Discovery payload on `stdin`, then acknowledge delivery (`pause --ack`).
   - If a fresh session finds `pendingPlanningPauses` in `status --json`, follow `A54`/`A57`/`A61` to retry, acknowledge, or let the developer review/dismiss stale unpublished saves.
3. **Resuming & Handling Drift (`A9`, `A12`, `A31`, `A35`, `A52`):**
   - For Discovery or planning checkpoints (`resume --topic` or `resume <id> --planning`), reopen read-only without claiming a writer.
   - For Implement handoffs, run `missionspec resume <id> --json` to preview first, then claim with `--handoff-ref <ref>`.
   - If `HEAD`, index, or working files drifted intentionally, run `missionspec checkpoint reconcile <id> --handoff-ref <ref> --dry-run --json` and direct the developer to confirm `missionspec checkpoint reconcile` in their interactive terminal.
