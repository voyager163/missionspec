# The Eight Agent Skills

MissionSpec ships a fixed inventory of eight first-party agent skills (`skills/<name>/SKILL.md`). Host adapters install identical copies into `.github/skills/` (`copilot`), `.agents/skills/` (`codex`), and `.claude/skills/` (`claude`).

## 1. `missionspec` (Router)
- **When to run:** Natural-language workflow entry point, status queries, or when change/topic selection is ambiguous.
- **CLI commands:** `missionspec status [<id>] --json`, `missionspec status --topics --json`, `missionspec spec list --json`, `missionspec spec show <id> --json`.
- **Write scope:** Read-only (`0` writes).
- **Handoff:** Resolves the target change or topic (asking the developer if multiple match) and hands off to the appropriate lifecycle skill.

## 2. `missionspec-discovery` (Discovery)
- **When to run:** Open-ended exploration, root-cause investigation, comparing design alternatives, or re-entering discovery when new uncertainty arises during implementation.
- **CLI commands:** `missionspec spec list --json`, `missionspec spec show <id> --json`, `missionspec status [<id>] --json`, `missionspec diagnose --json`, `missionspec pause --discovery` / `--topic <id>`.
- **Write scope:** Read-only by default. Writes `.missionspec/discovery/<topicId>/checkpoint.json` or `.missionspec/changes/<id>/discovery.md` only on explicit developer capture request.
- **Handoff:** Can conclude after answering a question, or hand agreed behavior, worked examples (`A43`), and open questions to **Draft**.

## 3. `missionspec-draft` (Draft)
- **When to run:** Creating or revising a named change's proposal, architecture notes, requirements, and acceptance criteria.
- **CLI commands:** `missionspec change new <id> --title <text> --json`, `missionspec spec show <id> --json`, `missionspec validate <id> --json`.
- **Write scope:** `.missionspec/changes/<id>/{proposal.md, design.md, requirements.json}`. Preserves stable `R-` and `AC-` UUIDs across edits, declares `removedCriteria` (`A5`), prioritizes the first developer outcome (`A42`), and cites pinned versioned security rules (`A44`).
- **Handoff:** Hands criteria and scope to **Task Breakdown** or **Review**.

## 4. `missionspec-task-breakdown` (Task Breakdown)
- **When to run:** Decomposing drafted criteria into verifiable implementation slices and check bindings.
- **CLI commands:** `missionspec validate <id> --json`, `missionspec status <id> --json`.
- **Write scope:** `.missionspec/changes/<id>/tasks.json`.
- **Handoff:** Puts a thin end-to-end slice first where feasible, validates the complete task DAG (including disconnected cycles), and hands the plan to **Review**.

## 5. `missionspec-review` (Review)
- **When to run:** Auditing a draft or revised plan before developer approval.
- **CLI commands:** `missionspec validate <id> --json`, `missionspec status <id> --json`.
- **Write scope:** Coordinates wording or dependency fixes via **Draft** / **Task Breakdown**. **Never executes `missionspec approve`.**
- **Handoff:** Recomputes the SHA-256 `revision` digest, displays the diff against `history/<approvedRevision>/plan/`, and directs the developer to run `missionspec approve <id> --revision <digest>` in their own interactive terminal.

## 6. `missionspec-implement` (Implement)
- **When to run:** Implementing an approved change revision and running declared checks.
- **CLI commands:** `missionspec status <id> --json`, `missionspec resume <id> --claim ... --json`, `missionspec task ... --json`, `missionspec check run ... --json`.
- **Write scope:** Project source and test files (only while holding an active writer grant for the approved revision and checkout) plus `progress.json` and `evidence/attempts/*` via the CLI.
- **Handoff:** Stops immediately on `APPROVAL_REQUIRED`, `REVISION_MISMATCH`, or `WRITER_STALE`. Routes behavior changes back to **Draft** and **Review**, and completed/verified work to **Archive**.

## 7. `missionspec-archive` (Archive)
- **When to run:** Previewing canonical spec updates, archiving a verified change, or recovering an interrupted Archive.
- **CLI commands:** `missionspec archive <id> --dry-run --json`, `missionspec archive <id> --revision <digest> ... --json`, `missionspec archive recover <finish|rollback> --json`.
- **Write scope:** Only via the `missionspec archive` CLI transaction.
- **Handoff:** Always runs `--dry-run` first; applies canonical spec updates and releases the writer on explicit developer request.

## 8. `missionspec-pause-resume` (Pause and Resume)
- **When to run:** Saving a checkpoint or resuming work in a fresh session or across CLI/desktop clients.
- **CLI commands:** `missionspec pause ... --json`, `missionspec resume ... --json`, `missionspec checkpoint reconcile ... --json`, `missionspec recover ... --json`.
- **Write scope:** Checkpoint and handoff records via the CLI (`checkpoint.json`, `planning-checkpoint.json`, `.missionspec/discovery/<topicId>/checkpoint.json`). Never runs `git stage`, `git reset`, `git stash`, or `git checkout`.
- **Handoff:** Reconstructs the saved state, surfaces any `HEAD`, index, working-file, or plan drift, and routes back to the active lifecycle skill.
