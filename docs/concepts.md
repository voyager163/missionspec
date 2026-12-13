# Core Concepts & Record Schemas

MissionSpec stores human-readable narrative in Markdown and machine-verified state in JSON Schema Draft 2020-12 records under `.missionspec/`.

## 1. Repository Layout

```text
<worktree-root>/
├── MISSIONSPEC.md
└── .missionspec/
    ├── config.json
    ├── managed-skills.json
    ├── specs/
    │   └── <capability>.json
    ├── discovery/
    │   └── <topic-id>/checkpoint.json
    ├── changes/
    │   └── <change-id>/
    │       ├── change.json
    │       ├── proposal.md
    │       ├── design.md              # optional
    │       ├── discovery.md           # optional
    │       ├── requirements.json
    │       ├── tasks.json
    │       ├── approval.json
    │       ├── progress.json
    │       ├── checkpoint.json
    │       ├── planning-checkpoint.json
    │       ├── evidence/
    │       │   ├── <record-id>.json
    │       │   └── attempts/<attempt-id>.json
    │       └── history/<revision>/plan/
    ├── archive/
    │   └── <change-id>/
    └── .runtime/                      # Git-ignored runtime mirror
```

Per-worktree administrative records (`worktree-id.json`, `init.json`, `handoffs.json`, `grants/<generation>.json`, `pending-planning/<requestId>.json`, and OS locks) are bound to `<git-worktree-admin-dir>/missionspec/` so they survive `git switch` across branches.

## 2. Stable Identifiers

- **Change & Capability IDs:** Lowercase kebab-case slugs (e.g., `repeat-init`, `installer`).
- **Requirement IDs (`R-<uuid>`):** Allocated once in Draft and preserved across wording edits, renames, and Archive.
- **Acceptance Criterion IDs (`AC-<uuid>`):** Each criterion declares `evidenceMode` (`"runnable"`, `"manual"`, or `"none"`), plan-local `checkIds` (for runnable criteria), and optional durable `journeyRefs` (`[{producerId, journeyId}]`).
- **Task IDs (`T-<uuid>`):** Verifiable implementation slices linked to `criteria` (or `infrastructureReason`) and `dependsOn` task IDs.

## 3. Revision Digest (`RFC 8785` + `SHA-256`)

A change's `revision` is a SHA-256 hash over a canonical JSON manifest of five sorted entries:
1. `change.json` (canonicalized via RFC 8785 JCS)
2. `design.md` (UTF-8 with LF line endings, or an explicit absent entry when omitted)
3. `proposal.md` (UTF-8 with LF line endings)
4. `requirements.json` (RFC 8785 JCS)
5. `tasks.json` (RFC 8785 JCS)

`approval.json`, `progress.json`, `discovery.md`, `checkpoint.json`, `planning-checkpoint.json`, and `evidence/` sit outside the revision digest so task progress and check runs do not invalidate approval.

## 4. Single Worktree Writer & Generation Fencing

At most one implementation session may own a Git worktree at a time:
- Every new grant increments `generation` (`>= 1`) and writes an immutable receipt in `<git-dir>/missionspec/grants/<generation>.json`.
- First claim on a change writes an immutable `implementationStarted` marker in `progress.json`.
- Stale sessions or generations receive `WRITER_STALE` (exit `4`) with zero mutations.
- Active writers are bound to their `sourceCheckout` (`branch` ref or `detached` commit OID).

## 5. Evidence Freshness & Tree Digest

Check attempts and manual attestations bind to both the approved `revision` and `treeDigest` (a SHA-256 over sorted `HEAD` path, mode, and object ID entries excluding `.missionspec/**`). Committing MissionSpec metadata preserves evidence freshness; modifying application code requires fresh verification before Archive.
