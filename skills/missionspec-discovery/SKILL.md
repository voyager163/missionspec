---
name: missionspec-discovery
description: Investigate ideas, problems, canonical requirements, and codebase trade-offs read-only before or during a MissionSpec change.
---

# MissionSpec — Discovery Skill (`missionspec-discovery`)

## When to Run
Invoke this skill when the developer asks an open-ended question, wants to investigate a bug or architectural trade-off, compares options, explores canonical specs, or re-enters discovery when new uncertainty arises during implementation.

## CLI Commands Called
- `missionspec spec list --json`
- `missionspec spec show <capability|requirement-id|criterion-id> --json`
- `missionspec status [<change-id>] --json`
- `missionspec status --topics --json`
- `missionspec diagnose --json` (passes diagnostic request JSON on `stdin`)
- `missionspec change new <id> --title <text> --json` (only after explicit developer capture or `"Fix it"` request)
- `missionspec change write <id> --json` (only after explicit developer capture request to write `discovery.md` via worktree-contained atomic write)
- `missionspec pause --discovery --title <text> --json` / `missionspec pause --topic <topic-id> --json` (only on explicit Pause/capture request)

## Allowed Repository Writes
- **Read-only by default (`A4`).** Application source files, tests, `.missionspec/specs/`, `.missionspec/config.json`, `approval.json`, and installed skills are strictly outside Discovery's write scope.
- **Authorized Capture Only (via Contained CLI Writer):** Only when the developer explicitly asks to capture findings or accepts a specific capture offer:
  - For unnamed investigation: save a topic checkpoint via `missionspec pause --discovery` (`.missionspec/discovery/<topicId>/checkpoint.json`).
  - For a named change: write `.missionspec/changes/<id>/discovery.md` through `missionspec change write <id> --json` (which validates `<id>`, enforces `resolveSafeWorktreePath`, and rejects symlinks before opening the file). Never write directly through an unvalidated editor path.

## Behavior & Stop Contract
1. **Ground in Repository Evidence (`A41`):** Consult canonical specs (`missionspec spec list` / `spec show`), active changes, and source code. Distinguish verified facts from unknowns.
2. **Compare Options & Clarify by Worked Example (`A43`):** Present at least two viable options with concrete trade-offs when applicable. When behavior could be interpreted in more than one way, formulate a concrete example (initial state, action, expected outcome) and ask the single question most likely to change scope or acceptance.
3. **Stop or Hand Off:**
   - A session may stop cleanly once the developer's question is answered with zero repository writes.
   - When the developer says `"Fix it"` or requests a plan, hand off the agreed problem, options, decisions, worked examples, and source references to **`missionspec-draft`**. Never edit application code directly from Discovery.
