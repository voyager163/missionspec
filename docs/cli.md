# CLI Reference & Error Codes

All MissionSpec commands accept `--json` and `--help`. When `--json` is passed, `stdout` emits a single JSON envelope and `stderr` carries any diagnostic logs:

```json
{
  "schemaVersion": 1,
  "command": "status",
  "ok": true,
  "data": {},
  "errors": []
}
```

## 1. Setup & Skill Management

- `missionspec init [--agents copilot,codex,claude] [--dry-run | --yes] [--json]`
  Initializes `.missionspec/`, writes `MISSIONSPEC.md` at the worktree root, and installs the eight canonical skills into the selected host directories. Recovers interrupted installs via `<git-dir>/missionspec/init.json` (`A14`).
- `missionspec skills refresh [--dry-run | --yes] [--json]`
  Updates unmodified managed skill files to match the current CLI package version while preserving unmanaged files and locally edited skills (exit `4` on conflict).

## 2. Inspection & Validation (Read-Only)

Read-only commands never create, modify, or repair repository files:

- `missionspec status [<id>] [--topics] [--json]`
  Returns active changes (list mode) or full change detail (`revision`, `approvedRevision`, `taskCursor`, `tasks`, `criteria`, `readiness`, `recovery`, `archiveRecovery`, `writerSafety`, `pendingPlanningPauses`, and ordered `nextSteps`).
- `missionspec validate [<id> | --all] [--json]`
  Validates strict JSON syntax (rejecting duplicate keys), JSON Schema Draft 2020-12 compliance, `R-` / `AC-` / `T-` references, full task DAG cycle freedom, explicit criterion removals (`removedCriteria`), and canonical `expectedDigest` baselines.
- `missionspec spec list [--json]`
  Lists canonical capabilities in `.missionspec/specs/` sorted by capability slug with `requirementCount`.
- `missionspec spec show <capability|requirement-id|criterion-id> [--json]`
  Resolves a canonical capability, `R-<uuid>`, or `AC-<uuid>` across `.missionspec/specs/`.

## 3. Lifecycle Mutations

- `missionspec change new <id> --title <text> [--json]`
  Creates a new change scaffold under `.missionspec/changes/<id>/`. Rejects IDs that already exist in `changes/` or `archive/`.
- `missionspec approve <id> --revision <digest> [--from-checkpoint <id>] [--accept-head-change] [--json]`
  Requires an interactive developer terminal (`TTY`). Validates the plan, confirms the exact revision digest with the developer, snapshots the plan under `history/<revision>/plan/`, and publishes `approval.json`.
- `missionspec task <id> <task-id> <start|done|block|unblock> --revision <digest> --session <uuid> --generation <n> [--note <text>] [--json]`
  Applies a single task state transition under the worktree writer and change locks.
- `missionspec check run <id> <check-id> --revision <digest> --session <uuid> --generation <n> [--json]`
  Reserves a monotonic `attemptNumber` before running the approved `argv` directly (`shell: false`) with its declared timeout.
- `missionspec check attest <id> <criterion-id> --revision <digest> --outcome <passed|failed> --reason <text> [--json]`
  Records a developer-confirmed manual attestation in an interactive terminal.
- `missionspec pause ... [--json]` & `missionspec resume ... [--json]`
  Captures and claims checkpoints for Discovery topics (`--discovery`, `--topic`), Draft/Review planning (`--step draft|review`, `--planning`), and fenced Implement handoffs (`--claim`, `--takeover`, `--capture-release`).
- `missionspec checkpoint reconcile <id> --handoff-ref <ref> [--accept-head-change] [--dry-run] [--json]`
  Interactive developer reconciliation for intentional Git index, working-tree, or `HEAD` drift while paused.
- `missionspec archive <id> [--dry-run | --revision <digest> [--session <uuid> --generation <n>]] [--json]`
  Previews (`--dry-run`) or applies the approved requirement edits to `.missionspec/specs/<capability>.json`, moves the change to `.missionspec/archive/<id>/`, and releases the writer.
- `missionspec archive recover <finish|rollback> [--json]` & `missionspec recover <id> --transaction <uuid> [--accept-git-edits] [--json]`
  Completes or rolls back interrupted journaled transactions in an interactive developer terminal.
- `missionspec diagnose [--json]`
  Executes read-only pre-change diagnosis via a configured adapter (returns `unavailable` exit `5` when no adapter is installed).

## 4. Exit Codes & Error Catalog

| Exit Code | Category | Error Codes |
|---|---|---|
| `0` | Success | — |
| `1` | Validation / Operation failure | `NOT_INITIALIZED`, `SCHEMA_UNSUPPORTED`, `CHANGE_AMBIGUOUS`, `CRITERION_REMOVAL_UNDECLARED`, `CRITERION_REMOVAL_INVALID`, `JOURNEY_REF_INVALID`, `SPEC_NOT_FOUND`, `SCHEMA_VALIDATION_FAILED`, `DUPLICATE_JSON_KEY`, `TASK_GRAPH_CYCLE`, `CHANGE_NOT_FOUND`, `INVALID_PATH`, `OPERATION_FAILED` |
| `2` | Usage / Interactive TTY required | `USAGE_ERROR`, `NON_INTERACTIVE_CONFIRMATION_REQUIRED` |
| `3` | Readiness / Approval required | `APPROVAL_REQUIRED`, `REVISION_MISMATCH`, `TASK_BLOCKED`, `EVIDENCE_REQUIRED` |
| `4` | Conflict / Fencing / Recovery required | `RECOVERY_REQUIRED`, `ARCHIVE_CONFLICT`, `ARCHIVE_WORKTREE_MISMATCH`, `ARCHIVE_CHECKOUT_MISMATCH`, `WRITER_ACTIVE`, `WRITER_STALE`, `WRITER_SHUTDOWN_UNCONFIRMED`, `WRITER_CHECKOUT_MISMATCH`, `WRITER_CHECKOUT_STOPPED`, `PAUSED_EDITS_PRESENT`, `HANDOFF_CHECKPOINT_MISSING`, `HANDOFF_WORKTREE_MISMATCH`, `HANDOFF_CHECKOUT_MISMATCH`, `HANDOFF_HEAD_DRIFT`, `HANDOFF_INDEX_DRIFT`, `HANDOFF_WORKTREE_DRIFT`, `PLANNING_WORKTREE_MISMATCH`, `PLANNING_CHECKOUT_MISMATCH`, `RECEIPT_CONFLICT`, `ADAPTER_NOT_READY`, `WORKTREE_PERMISSION_DENIED`, `STATUS_SNAPSHOT_BUSY`, `FILE_CONFLICT`, `CHANGE_ALREADY_EXISTS` |
| `5` | Check failed / Runner unavailable | `CHECK_FAILED`, `CHECK_UNAVAILABLE`, `DIAGNOSE_UNAVAILABLE` |
