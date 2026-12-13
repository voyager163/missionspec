---
name: missionspec-task-breakdown
description: Decompose drafted MissionSpec requirements and criteria into independently verifiable T- tasks, dependency edges, and check runners.
---

# MissionSpec — Task Breakdown Skill (`missionspec-task-breakdown`)

## When to Run
Invoke this skill after `missionspec-draft` (or during `missionspec-review` when dependencies or check mappings change) to build or revise `.missionspec/changes/<id>/tasks.json`.

## CLI Commands Called
- `missionspec change write <id> [--expected-revision <digest>] --json`
- `missionspec validate <id> --json`
- `missionspec status <id> --json`

## Allowed Repository Writes
- `.missionspec/changes/<id>/tasks.json`
- `.missionspec/changes/<id>/requirements.json` (only to bind `checkIds` on `runnable` criteria)
- Always submit updates to `tasks.json` and `requirements.json` together in a single `missionspec change write <id> --expected-revision <digest> --json` call so the CLI acquires `writer -> change -> transaction` locks, verifies `resolveSafeWorktreePath` containment, and flushes a write-ahead journal before replacing either file.
- Never write application code, `approval.json`, or `progress.json`.

## Task Breakdown Rules & Handoff Contract
1. **Thin End-to-End First Slice (`A42`):** Order tasks so the first unblocked slice delivers a small, verifiable end-to-end increment tracing to the first developer outcome where feasible.
2. **Complete Criterion Coverage & Stable `T-` IDs:**
   - Every task has a stable `T-<uuid>` ID, `title`, `criteria` (`AC-<uuid>` array), `dependsOn` (`T-<uuid>` array), and optional `infrastructureReason` (required when `criteria` is empty).
   - Preserve existing `T-<uuid>` IDs when updating retained tasks.
   - Every added or modified criterion in `requirements.json` must be mapped to at least one task.
3. **Reviewed Check Bindings (`A2`, `A3`):**
   - Every criterion with `evidenceMode: "runnable"` must reference at least one check ID in `checkIds`; criteria with `"manual"` or `"none"` must have none.
   - Each check in `tasks.json` declares a single runner: local (`runner: "local"`, non-empty `argv` executed directly without a shell, repo-relative `cwd`, `timeoutSeconds` 1–900) or Liftoff (`runner: "liftoff"`, `timeoutSeconds`, `journeyRef: { producerId: "liftoff", journeyId }`).
4. **Deterministic Graph Validation:**
   - Run `missionspec validate <id> --json` to verify zero missing references and zero dependency cycles across the entire task graph (including disconnected subgraphs). Declaration order breaks ties between ready tasks.
5. **Hand Off:** Present the dependency graph, ready tasks, and check mappings to **`missionspec-review`**.
