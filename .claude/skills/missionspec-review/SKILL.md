---
name: missionspec-review
description: Audit a MissionSpec change plan for ambiguity, coverage, criterion removals, and security links, then present the exact revision digest for developer terminal approval.
---

# MissionSpec — Review Skill (`missionspec-review`)

## When to Run
Invoke this skill when a draft change is ready for review, when an approved plan has been edited (`REVISION_MISMATCH`), or when a paused checkpoint requires reapproval (`requiresReapproval: true`, `A39`/`A45`/`A46`).

## CLI Commands Called
- `missionspec validate <id> --json`
- `missionspec status <id> --json`

## Allowed Repository Writes
- **Never executes `missionspec approve` and never writes `approval.json`.**
- If the developer requests wording or dependency corrections during Review, route those edits through **`missionspec-draft`** or **`missionspec-task-breakdown`** and re-run `missionspec validate <id> --json`.

## Review Checklist & Stop Contract
1. **Capture Starting Revision & Run Structural Validation First:**
   - Run `missionspec status <id> --json` first and record `inspectedRevision = data.revision` (and `inspectedDraftDigest = data.draftDigest`).
   - Run `missionspec validate <id> --json`.
   - Surface any schema errors, broken `R-`/`AC-`/`T-` links, task cycles, undeclared criterion removals (`CRITERION_REMOVAL_UNDECLARED` / `CRITERION_REMOVAL_INVALID`, `A5`), or canonical `expectedDigest` conflicts.
2. **Semantic & Governance Audit (`A42`, `A43`, `A44`):**
   - Confirm the first developer outcome in `proposal.md` traces to the acceptance criteria and first task slice (`A42`).
   - Flag any ambiguous requirement where two readers could predict different outcomes (e.g., checking only final file contents vs. preserving both staged and unstaged Git layers) and resolve with a worked example (`A43`).
   - Verify security criteria link to pinned versioned rules and flag any moving `"latest"` references (`A44`).
   - Display any declared `removedCriteria` alongside the old criterion text, ID, `journeyRefs`, and removal reason (`A5`).
3. **Verify Unchanged Digest & Stop for Terminal Approval:**
   - Compare the current plan against `history/<approvedRevision>/plan/` when a prior approval exists.
   - Re-read `missionspec status <id> --json` immediately before presenting the approval command and compare `finalStatus.revision` with `inspectedRevision`.
   - **Only if `finalStatus.revision === inspectedRevision`** (confirming the plan was not modified while Review was inspecting it), present the approval command and **stop**; if the digest changed, discard the review and repeat Steps 1–3 for the new revision:
     ```bash
     missionspec approve <id> --revision <sha256-digest>
     ```
     *(Or `missionspec approve <id> --revision <sha256-digest> --from-checkpoint <checkpoint-id>` when reapproving a paused/restored handoff under `A16`/`A39`.)*
