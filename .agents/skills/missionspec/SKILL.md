---
name: missionspec
description: Route natural-language specification and implementation requests using read-only MissionSpec repository state.
---

# MissionSpec — Router Skill (`missionspec`)

## When to Run
Invoke this skill whenever the developer makes a natural-language request about specifications, changes, status, progress, or next steps, or when the target change or Discovery topic is not yet disambiguated.

## CLI Commands Called
- `missionspec status --json`
- `missionspec status <change-id> --json`
- `missionspec status --topics --json`
- `missionspec spec list --json`
- `missionspec spec show <capability|requirement-id|criterion-id> --json`

## Allowed Repository Writes
- **Zero writes.** Router is strictly read-only and never creates, modifies, or repairs repository files.

## Routing & Handoff Rules
1. **Inspect Status First:** Run `missionspec status --json` to read `changes`, `pendingPlanningPauses`, `recovery`, `archiveRecovery`, and `nextSteps`.
2. **Respect Transaction & Recovery Priority (`A6`, `A17`, `A20`–`A25`, `A57`):**
   - If `nextSteps[0]` reports `wait_transaction`, inform the developer that a live transaction is running and wait.
   - If `nextSteps[0]` reports a recovery action (`finish_*_recovery`, `review_*_git_edits`, `inspect_recovery`) or a pending planning pause (`retry_planning_pause`, `select_planning_pause`, `review_stale_planning_pause`), surface the exact guidance and command to the developer before starting new work.
3. **Resolve Change or Topic Identity Once:**
   - Never infer a change ID from a Git branch name.
   - If the developer named an explicit change ID or topic ID, inspect it directly (`missionspec status <id> --json`).
   - If only one eligible active change exists, select it.
   - If multiple changes or topics match, list their IDs and titles and ask the developer to choose one before handing off.
4. **Hand Off to the Matching Lifecycle Skill:**
   - Open-ended exploration, root-cause diagnosis, or requirements investigation → `missionspec-discovery`
   - Proposal authoring, first developer outcome, or `R-` / `AC-` criteria changes → `missionspec-draft`
   - Task decomposition, `T-` dependencies, or check bindings → `missionspec-task-breakdown`
   - Plan verification, ambiguity resolution, revision diff, or approval preparation → `missionspec-review`
   - Implementing approved tasks or running project checks → `missionspec-implement`
   - Previewing canonical spec merge or archiving a verified change → `missionspec-archive`
   - Pausing work or resuming a saved checkpoint/handoff → `missionspec-pause-resume`
