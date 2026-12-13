---
name: missionspec-draft
description: Draft or revise a MissionSpec change proposal, first developer outcome, design notes, and stable R- and AC- requirements.
---

# MissionSpec — Draft Skill (`missionspec-draft`)

## When to Run
Invoke this skill when the developer wants to create a new named change or revise the scope, proposal, technical design notes, requirements, or acceptance criteria of an unapproved or reopened change.

## CLI Commands Called
- `missionspec change new <id> --title <text> --json`
- `missionspec change write <id> [--expected-revision <digest>] --json`
- `missionspec spec list --json`
- `missionspec spec show <capability|requirement-id|criterion-id> --json`
- `missionspec validate <id> --json`
- `missionspec status <id> --json`

## Allowed Repository Writes
- `.missionspec/changes/<id>/proposal.md`
- `.missionspec/changes/<id>/design.md` (optional; omit when not needed)
- `.missionspec/changes/<id>/requirements.json`
- Route all plan artifact writes through `missionspec change write <id> [--expected-revision <digest>] --json` so the CLI validates `<id>`, enforces `resolveSafeWorktreePath` containment, rejects symlinks, and journals multi-file updates under ordered locks.
- Never write application code, canonical `.missionspec/specs/*`, `approval.json`, or `progress.json`.

## Drafting Rules & Handoff Contract
1. **Prioritize the First Developer Outcome (`A42`):** In `proposal.md`, state the primary developer/user journey first, why it comes first, and its observable success measure. Separate user-visible behavior (`proposal.md`, `requirements.json`) from technical design choices (`design.md`).
2. **Preserve Stable IDs (`R-` and `AC-`):**
   - Allocate lowercase UUIDs (`R-<uuid>`, `AC-<uuid>`) once and preserve them across wording refinements and renames.
   - For `replace` or `retire` operations in `requirements.json`, include `expectedDigest` from the current canonical requirement.
3. **Explicit Criterion Removal (`A5`):**
   - When a `replace` edit omits an existing canonical criterion `AC-<uuid>`, declare `{ "criterionId": "AC-...", "reason": "<non-blank explanation>" }` in `removedCriteria`. Never silently drop a criterion.
4. **Worked Examples & Versioned Security Rules (`A43`, `A44`):**
   - Attach concrete examples (initial state, action, expected result) to ambiguous criteria in `proposal.md`.
   - When a security policy or standard motivates a criterion, cite the criterion's `AC-` ID, policy name, exact pinned version or immutable commit SHA, rule identifier, and resolvable source in `proposal.md` (never use a moving `"latest"` reference).
5. **Hand Off:** Run `missionspec validate <id> --json`. Hand off to **`missionspec-task-breakdown`** to construct or update `tasks.json`, or to **`missionspec-review`** when revising wording during Review.
