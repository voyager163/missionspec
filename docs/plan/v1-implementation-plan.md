# MissionSpec v1 Implementation Plan

## 1. Understanding (What MissionSpec v1 Is)

1. **Spec-Driven Development CLI + Eight Agent Skills:** MissionSpec (`@msn-control/missionspec`, binary `missionspec`) is an npm-distributed CLI and a fixed inventory of eight canonical agent skills (`missionspec`, `missionspec-discovery`, `missionspec-draft`, `missionspec-task-breakdown`, `missionspec-review`, `missionspec-implement`, `missionspec-archive`, `missionspec-pause-resume`) that bring a rigorous specification lifecycle into any Git repository.
2. **Five-Step Lifecycle with Continuous Routing & Handoff:** Every change moves through **Discovery → Draft (+ Task Breakdown) → Review → Implement → Archive**, while **Router** resolves natural-language intent and **Pause and Resume** captures/restores checkpoints at any step (including unnamed Discovery topics and Draft/Review planning checkpoints).
3. **Repository-Resident Records with Stable IDs:** Prose lives in Markdown (`proposal.md`, optional `design.md`, optional `discovery.md`, root `MISSIONSPEC.md`) and structured state lives in strict JSON Schema Draft 2020-12 records under `.missionspec/` (`config.json`, `managed-skills.json`, `specs/<capability>.json`, `changes/<id>/*`, `archive/<id>/*`) using stable `R-<uuid>`, `AC-<uuid>`, and `T-<uuid>` identifiers that survive renames and revisions.
4. **Cryptographic Revision Digest & Terminal-Only Approval:** A plan revision is a SHA-256 digest over a canonical manifest of sorted path/hash pairs (`change.json`, `proposal.md`, optional `design.md`, `requirements.json`, `tasks.json`) using RFC 8785 (JCS) for JSON and LF-normalized UTF-8 for Markdown; only a human developer running `missionspec approve <id> --revision <digest>` in an interactive terminal can approve a revision, snapshotting the plan under `history/<revision>/plan/` before writing `approval.json`.
5. **Single Worktree Implementation Writer Fenced by Generations:** At most one active implementation writer is permitted per Git worktree (`generation >= 0`), bound to the per-worktree Git administrative directory and source checkout (`branch` ref or `detached` commit OID), with durable `implementationStarted` markers and immutable grant receipts (`missionspec/grants/<generation>.json`).
6. **Exact Cross-Client Handoff & Two-Layer Git Preservation:** Pausing an active implementation drains/stops writer processes, verifies a shutdown receipt (or independent supervisor proof after adapter loss), and snapshots `HEAD`, the Git index (staged hunks/modes/OIDs), and working-tree files (unstaged edits, deletions, non-ignored untracked files); resuming requires previewing and claiming the exact 5-field `handoffRef` with zero drift or explicit developer reconciliation (`checkpoint reconcile`).
7. **Honest Verification & Attempt Ordering:** Required checks run approved `argv` directly via `execFile` (never a shell), reserve a monotonic `attemptNumber` before dispatch, bind results to the approved revision and non-`.missionspec` Git tree digest, distinguish `passed`, `failed`, `unavailable`, `pending`, `stale`, and `missing`, and evaluate readiness solely from the latest attempt for the current revision and tree.
8. **Pure Planner & Atomic Journaled Mutations:** A single pure planner drives `validate`, Review diffs, `approve`, and `archive` preview/apply (including explicit criterion removal via `removedCriteria`); every multi-file mutation acquires ordered locks (`archive → worktree writer → change`), flushes a durable recovery journal before modifying targets, and supports deterministic crash recovery (`missionspec recover`, `missionspec archive recover`).
9. **Multi-Host Qualification Across Six Clients:** Three host installer families (`copilot` → `.github/skills`, `codex` → `.agents/skills`, `claude` → `.claude/skills`) serve six qualification targets (GitHub Copilot CLI, Codex CLI, Claude Code CLI, GitHub Copilot app, ChatGPT Desktop, Claude Desktop) for both local coding and read-only desktop spec lookup via `MISSIONSPEC.md`.
10. **Standalone v1 with Clean Extension Seams:** v1 operates standalone using ordinary project checks and local repository records with zero runtime dependency on Liftoff or Mission Context, while shipping the schema/CLI contracts (`diagnose`, `runner: "liftoff"`, `journeyRefs`, `contextRefs`) and requiring the AI Review Gate on MissionSpec pull requests.

---

## 2. Design Issues (Contradictions, Ambiguities, and Gaps)

Where `missionspec-copilot-plan-prompt.md` or OpenSpec conventions conflict with `docs/design/missionspec-v1-technical-design-v0.32.md`, **the design document wins**. Below are all 10 issues identified across the three attachments and repository state, with citations and proposed resolutions:

### D1. Prompt vs. Design Conflict: Delivery Phase of `A5` (Criterion Removal) and `A6` (`nextSteps`)
- **Sections:** Plan Prompt §5 ("Phase 2: Second increment... The criterion-removal rules (A5) and the `nextSteps` contract (A6)") vs. Design §"Machine-readable outputs and design checks" (L234), §"Explicit removal of an acceptance criterion" (L600–617), and §"Next steps in status JSON" (L619–638).
- **Issue:** The prompt assigns `A5` and `A6` entirely to Phase 2, but `A5`'s acceptance fixture requires running `archive --dry-run` and `archive` to verify that removed criterion `B` is absent from the canonical spec while retained in archived history (L613–615), and `A6` requires testing `status` on a live writer and an archived change (L636). Meanwhile, `status --json` in Phase 1 already requires `nextSteps` in its wire envelope (L234).
- **Proposed Resolution:** Build the `nextSteps` resolver and wire field in Phase 1 (covering initialization, discovery, and draft states), extend it in Phase 2 for `review_and_approve`, `resume_task`, and `A5` validation/approval checks (`CRITERION_REMOVAL_UNDECLARED`, `CRITERION_REMOVAL_INVALID`), and finish the Archive/writer-fenced legs of `A5` and `A6` in Phase 3 when `archive` and `writer` are implemented.

### D2. Prompt vs. Design Conflict: Delivery Phase of `A14` (Interrupted `init` Recovery)
- **Sections:** Plan Prompt §3 & §5 ("Phase 1: First increment... A recoverable `init`" vs. "Phase 4: Recovery and handoff hardening. The A10–A65 transaction and recovery scenarios") vs. Design §"Command qualification and delivery order" (L310: "First increment. Deliver schemas, root resolver, recoverable init, change new, status and validate. ... Include A14 in repeat-init.") and §"Recover an interrupted init" (L862–872).
- **Issue:** Prompt §5 groups `A10–A65` under Phase 4, whereas the design explicitly mandates `A14` (`missionspec/init.json` journal under the per-worktree Git administrative directory) in the First Increment (Phase 1).
- **Proposed Resolution:** Follow the design: implement `A14` bootstrap locking and `missionspec/init.json` interrupted-install recovery in **Phase 1** as an integral part of `missionspec init`.

### D3. Design Internal Tension: `.missionspec/.runtime/` vs. Per-Worktree Git Administrative Directory (`<git-dir>/missionspec/`)
- **Sections:** Design §"Repository layout and record schemas" (L153: `.missionspec/.runtime/ Git-ignored locks, staging and recovery journal`), §"Writer ownership and command contracts" (L531: `Use one .missionspec/.runtime/writer.json per worktree`), §"Desktop worktree permissions" (`A18`, L926: `Check the runtime directory that holds the writer as well`) vs. §"Exact handoff reference and claim" (L690), §"One implementation writer for the worktree" (L764), §"Paused edits across Git branches" (`A13`, L852: `Resolve the per-worktree Git administrative directory with git rev-parse --absolute-git-dir. Store handoffs.json under its missionspec directory, alongside the worktree identity binding`), §"Recover an interrupted init" (`A14`, L864), §"Look up and retain a worktree's grant receipts" (`A37`, L1170), §"Find a pending planning Pause in a fresh desktop" (`A54`, L1393), and §"Serialize a planning Pause with Archive" (`A65`, L1567).
- **Issue:** If locks, journals, or `writer.json` live only inside `.missionspec/.runtime/` in the working tree, then:
  1. Switching to a Git branch where `.missionspec/` does not exist (`A13`, `A55`, `A58`, `A59`, `A64`) would hide or orphan the active writer and recovery journal.
  2. `init` before `.missionspec/` exists (`A14`) needs a bootstrap lock and journal.
  3. `A65` requires a change lock that stays addressable after `.missionspec/changes/<id>` moves to `.missionspec/archive/<id>`.
  4. Conversely, `A18` explicitly tests write permissions to `.missionspec/.runtime/` as well as `.missionspec/`.
- **Proposed Resolution:** Use a unified two-tier runtime layout:
  - **Authoritative per-worktree admin store (`<git-worktree-admin-dir>/missionspec/`):** Resolved via `git rev-parse --path-format=absolute --git-dir`. Holds `worktree-id.json` (`sourceWorktreeId`), `init.json` (`A14`), `handoffs.json` (`A13`), `grants/<generation>.json` (`A37`), `pending-planning/<requestId>.json` (`A54`), `shutdown-receipts/`, `shutdown-proofs/`, `journals/<txId>.json`, `writer.json`, and all OS lock files (`locks/archive.lock`, `locks/writer.lock`, `locks/changes/<changeId>.lock`, `locks/topics/<topicId>.lock`, `locks/transactions/<txId>.lock`).
  - **Worktree-visible runtime mirror (`.missionspec/.runtime/`):** Created on `init` (and ignored via `.missionspec/.gitignore`). Whenever `.missionspec/` is present on the current checkout, `.missionspec/.runtime/writer.json` and `.missionspec/.runtime/journals/` are atomically synced with `<git-worktree-admin-dir>/missionspec/` and verified for write access (`A18`). If a user deletes `.missionspec/.runtime/writer.json` (`A8`), the discrepancy between the two locations triggers `RECOVERY_REQUIRED` as required by `A8`.

### D4. Design Ambiguity: Evidence Record Paths (`evidence/<record-id>.json` vs. `evidence/attempts/<attemptId>.json`)
- **Sections:** Design §"Repository layout and record schemas" (L151: `.missionspec/changes/<id>/{evidence/<record-id>.json, history/<revision>/}`) vs. §"Attempt order and evidence receipts" (L564: `Create evidence/attempts/<attemptId>.json atomically before starting the runner`).
- **Issue:** L151 shows a flat `evidence/<record-id>.json` pattern, whereas L564 places runnable check attempts under `evidence/attempts/<attemptId>.json`.
- **Proposed Resolution:** Store runnable check attempts in `.missionspec/changes/<id>/evidence/attempts/<attemptId>.json` (per L564) and manual attestations in `.missionspec/changes/<id>/evidence/<recordId>.json` (per L151 & L180), with the evidence loader indexing both locations deterministically.

### D5. Design Tension: Strict Schema Validation vs. Legacy Local Checks Omitting `runner`
- **Sections:** Design §"Repository layout and record schemas" (L155: `Listed fields are required unless marked optional`) vs. §"Reviewed checks and durable journey links" (L551: `A local check has runner = local, nonempty argv and repo-relative cwd. Existing checks without runner use local; validate without rewriting hashed plan bytes`).
- **Issue:** If `runner` is marked `required` in `tasks.schema.json`, existing check definitions that omit `runner` will fail JSON Schema validation unless rewritten, which would violate L551 ("validate without rewriting hashed plan bytes").
- **Proposed Resolution:** In `schemas/v1/tasks.schema.json`, define the local check variant of the `oneOf` discriminated union with `runner` optional (`const: "local"` when present) alongside required `id`, `argv`, `cwd`, and `timeoutSeconds`, and default `runner` to `"local"` in memory after parsing without mutating `tasks.json` on disk.

### D6. Design Gap: Canonical JSON Manifest Shape for Revision Digest (`revision`) and Incomplete Draft Digest (`draftDigest`)
- **Sections:** Design §"Approval, progress and verification records" (L174) and §"Pause and resume a named change in Draft or Review" (`A36`, L1159).
- **Issue:** The design specifies the exact algorithm (sort paths lexically across `change.json`, `design.md`, `proposal.md`, `requirements.json`, `tasks.json`; hash JSON via RFC 8785 and Markdown via LF-normalized UTF-8; include an explicit entry when `design.md` is absent; for `A36` incomplete drafts, include missing-file entries and tagged raw-byte hashes for unparsable JSON), but does not specify the exact field names of the manifest JSON object.
- **Proposed Resolution:** Fix the canonical manifest JSON structure (serialized via RFC 8785 before outer SHA-256) as:
  ```json
  {
    "schemaVersion": 1,
    "files": [
      { "path": "change.json", "state": "present", "mode": "jcs", "sha256": "<hex>" },
      { "path": "design.md", "state": "absent", "mode": "none", "sha256": null },
      { "path": "proposal.md", "state": "present", "mode": "markdown-lf", "sha256": "<hex>" },
      { "path": "requirements.json", "state": "present", "mode": "jcs", "sha256": "<hex>" },
      { "path": "tasks.json", "state": "present", "mode": "jcs", "sha256": "<hex>" }
    ]
  }
  ```
  In `A36` fallback mode (when any required file is absent or a JSON file fails strict parse), `state` may be `"absent"` on any path and `mode` may be `"invalid-json-raw"`, producing a tagged `"draftDigest": "draft-incomplete:<sha256>"` (or a boolean `approvable: false` alongside the hex digest) that `approve` rejects while `pause --step draft|review` can compare for drift.

### D7. Design Gap: Rejecting Duplicate JSON Keys in Node.js
- **Sections:** Design §"Repository layout and record schemas" (L155: `JSON objects reject duplicate keys`).
- **Issue:** Native `JSON.parse` in V8 silently deduplicates keys by keeping the last occurrence, before Ajv ever inspects the object.
- **Proposed Resolution:** Implement a deterministic recursive JSON token scanner (`parseStrictJson`) in `src/core/json-strict.ts` that validates RFC 8259 syntax while tracking a `Set<string>` of keys per object frame and throws a structured `SCHEMA_VALIDATION_FAILED` / `DUPLICATE_JSON_KEY` error with JSON pointer path on duplicate keys before calling `JSON.parse` and Ajv.

### D8. Design Gap: OS-Level Mechanism for `A64` (Serializing Archive with External `git switch`)
- **Sections:** Design §"Serialize Archive with a Git branch switch" (`A64`, L1555–1563).
- **Issue:** `A64` requires that an external `git switch B` launched outside MissionSpec either waits or reports contention while Archive is in its critical publication window (after final checkout verification through canonical replacement, directory move, and reservation release), and vice versa.
- **Proposed Resolution:** Acquire Git's own worktree index lock (`<git-worktree-admin-dir>/index.lock` via atomic `fs.openSync(path, O_CREAT | O_EXCL | O_RDWR)`) after holding the MissionSpec `archive`, `writer`, and `change` locks and immediately before the final checkout verification (`git rev-parse --symbolic-full-name HEAD` / `HEAD` OID read). Because `git switch` / `git checkout` must acquire `index.lock` to switch branches in that worktree, an external `git switch` will either wait (per Git's `core.filesRefLockTimeout` / lock retry) or fail with lock contention until MissionSpec finishes its sub-millisecond atomic file renames and removes `index.lock`; conversely, if an external `git switch` already holds `index.lock`, MissionSpec cannot acquire it and stops before the first publication write, retaining the `prepared` journal as required by `A64`.

### D9. Design Gap: Local Host Adapter & Supervisor Protocol for Desktop Qualification (`A19`, `A22`, `A27`, `A31`, `A38`, `A55`, `A63`)
- **Sections:** Design §§ `A19`, `A22`, `A27`, `A31`, `A38`, `A55`, `A63`.
- **Issue:** The design specifies rich behavioral requirements for desktop adapters (pre-grant denial challenge in `A22`, blocking native and terminal edits on adapter loss in `A27` or branch switch in `A55`/`A63`, and independent supervisor shutdown proof in `A31`/`A38`), but leaves the concrete mechanism up to the implementation.
- **Proposed Resolution:** Build a unified **MissionSpec Host Adapter & Supervisor** (`missionspec adapter ...` internal subcommands + generated hook configs for Copilot `.github/hooks/missionspec.json`, Codex hooks, and Claude `.claude/settings.json` `PreToolUse`/`PostToolUse`/`Stop` hooks):
  - Runs a lightweight per-worktree supervisor process / state ledger under `<git-worktree-admin-dir>/missionspec/adapter/` that tracks `adapterInstanceId`, active child PIDs/processes, live `sourceCheckout` verification at write admission time (`A55`), and `editState` (`active` vs `checkout_stopped`, `A58`/`A63`).
  - Answers the `A22` challenge by proving that a test pre-tool write request to a disposable sentinel is intercepted and denied before granting a desktop writer.
  - Emits cryptographically bound `shutdownReceiptId` (when the adapter drains/cancels children cleanly) or `shutdownProofId` from the surviving OS supervisor after verifying all tracked child PIDs and terminal handles have terminated (`A31`/`A38`).

### D10. Repository State Discrepancy: Existing `LICENSE` (GPL-3.0) and Uncommitted `docs/design/`
- **Sections:** Repository root (`LICENSE` is GNU GPLv3; `docs/design/` is in the attached `.zip` rather than committed in Git) vs. Prompt §1 & §9.3.
- **Issue:** The repository currently has only an initial commit with a GPL-3.0 `LICENSE` and a 1-line `README.md`, while `docs/design/missionspec-v1-technical-design-v0.32.md` and `docs/design/media/*.png` were provided in `missionspec-design-docs.zip` (matching the `.docx` attachment).
- **Confirmed Resolution:** Keep the existing `GPL-3.0-only` `LICENSE` file and set `"license": "GPL-3.0-only"` in `package.json`. In Phase 0 (`P0-T1`), unpack and commit `docs/design/missionspec-v1-technical-design-v0.32.md` and `docs/design/media/*.png` into the repo alongside `docs/plan/v1-implementation-plan.md` and `docs/plan/acceptance-matrix.md`.

---

## 3. Confirmed Project Decisions (Questions & Answers)

1. **GitHub Organization, Repository URL, and npm Scope:**
   - **Confirmed:** GitHub repository `https://github.com/voyager163/missionspec` (`voyager163/missionspec`), npm package `@msn-control/missionspec` (binary `missionspec`).
2. **License:**
   - **Confirmed:** **`GPL-3.0-only`** (preserving the existing `LICENSE` file in the repository).
3. **Minimum Node.js Version (`engines.node`):**
   - **Confirmed:** **`>=22.0.0`**, tested across Node.js 22 and 24 on macOS, Linux, and Windows in CI.
4. **CLI Parser Library:**
   - **Confirmed:** **`commander`** (`^13.x`), configured with custom error/exit-code overrides so usage errors always exit `2` and emit the JSON envelope when `--json` is passed.
5. **Telemetry:**
   - **Confirmed:** **None** (zero network calls, zero analytics or telemetry in v1).
6. **README & Hero Tagline:**
   - **Confirmed (Option A):** *"Agree on behavior, approve the exact revision, and keep verification honest—inside your Git repository."*
   - *(Alternatives considered: Option B: "Spec-driven development for coding agents, with cryptographic plan approval and fenced worktree handoffs." · Option C: "From discovery to archived spec: one approved revision, one fenced writer, and honest project checks.")*
7. **Self-Hosting MissionSpec from Phase 2:**
   - **Confirmed:** **Yes**—once Phase 1 delivers `init`, `change new`, `status`, and `validate`, dogfood MissionSpec in `.missionspec/` starting in Phase 2.
8. **Committing `docs/design/` from `missionspec-design-docs.zip` in Phase 0:**
   - **Confirmed:** **Yes**—extract and commit `docs/design/` in Phase 0 (`P0-T1`) alongside `docs/plan/v1-implementation-plan.md` and `docs/plan/acceptance-matrix.md`.
9. **Hero Banner Visual Direction:**
   - **Confirmed:** **Direction 2: "Split Blueprint & Terminal Gate"**.
10. **AI Code Review Azure Subscription & Shared Resource Group (`P5-T1`):**
    - **Confirmed Subscription:** `sub-oneunified-liftoff` (`a9f1c4d5-fea2-4e3c-bedd-1f28d406a2bd`).
    - **Shared Resource Group:** `rg-starfleet-shared` (`koreacentral`, created with tags `project=starfleet`, `purpose=ai-code-review`) to house the AI Code Review models for MissionSpec and all sibling Starfleet/Liftoff components.
    - **Shared AI Review Resources:**
      - `aif-starfleet-review` (`Microsoft.CognitiveServices/accounts`, `kind: AIServices`, `sku: S0`, `location: koreacentral`, `disableLocalAuth: true`) with deployments `gpt-6-2-sol` (`gpt-6.2-sol` `2026-11-17`, `DataZoneStandard`, capacity `250`, low/medium-risk primary) and `gpt-6-3-astra` (`gpt-6.3-astra` `2026-12-11`, `DataZoneStandard`, capacity `250`, high-risk & independent finding verification).
      - `aif-starfleet-review-us` (`Microsoft.CognitiveServices/accounts`, `kind: AIServices`, `sku: S0`, `location: eastus`, `disableLocalAuth: true`) with identical `gpt-6-2-sol` and `gpt-6-3-astra` deployments as the qualified cross-region fallback route.
      - Astra 6.2 (`gpt-6-2-astra`, model `gpt-6.2-astra` `2026-11-17`, `DataZoneStandard`, capacity `250`) remains provisioned in both accounts as the explicit manual rollback deployment. It is not an automatic model fallback: primary and independent verification each fail over to the same 6.3 deployment in the qualified fallback region; if both fail, the gate stays blocked until an accountable maintainer explicitly changes the protected policy to roll back.
      - `id-starfleet-ai-review` (`Microsoft.ManagedIdentity/userAssignedIdentities`, `location: koreacentral`) granted least-privilege `Cognitive Services OpenAI User` on both accounts, federated via GitHub Actions OIDC (`https://token.actions.githubusercontent.com`, `environment:ai-review`) with zero stored API keys.

---

## 4. Architecture & Module Map

### 4.1 High-Level Component Diagram

```mermaid
flowchart TB
  subgraph CLI["src/cli/ (Dispatcher & Envelope)"]
    Entry["bin/missionspec.ts"]
    Disp["dispatcher.ts\nGlobal flags (--json, --help)\nExit codes (0..5) & Envelope"]
    Term["terminal.ts\nInteractive TTY prompt Port"]
  end

  subgraph Core["src/core/ (Domain & Transactional Engine)"]
    Root["root-resolver.ts\nWorktree root, Git admin dir, POSIX path guard"]
    Store["record-store.ts\nStrict JSON parser + Ajv 2020-12 + Atomic file IO"]
    Digest["digest.ts\nRFC 8785 JCS + LF Markdown + SHA-256 Manifest"]
    Planner["planner.ts\nPure validation, DAG cycles, diff, A5 removals, Archive merge"]
    Locks["locks.ts\nOrdered OS locks: archive -> writer -> change -> tx"]
    Journal["journal.ts\nWAL recovery journal + fault injection hook"]
    GitObs["git-observer.ts\nexecFile('git', [..., '-z']) HEAD/Index/Worktree/TreeDigest"]
    Writer["writer.ts\nGeneration fencing, claim/pause/takeover/reconcile (A1..A63)"]
    Evid["evidence.ts\nOrdered attempts (A3), runner execFile, manual attestations"]
    Arch["archive.ts\nCanonical spec apply, A64 index.lock guard, A65 planning sync"]
    Status["status-engine.ts\nRead-only status, readiness, recovery & nextSteps (A6)"]
  end

  subgraph Hosts["src/hosts/ (Host Adapters & Bundled Skills)"]
    Inst["installer.ts\ninit / skills refresh / managed-skills.json / A14 recovery"]
    Fam["adapters/{copilot,codex,claude}.ts\nSkill copy + Desktop hook & supervisor"]
  end

  Entry --> Disp
  Disp --> Term
  Disp --> Status
  Disp --> Inst
  Disp --> Planner
  Disp --> Writer
  Disp --> Evid
  Disp --> Arch
  Inst --> Fam
  Writer --> Locks
  Writer --> Journal
  Writer --> GitObs
  Arch --> Planner
  Arch --> Locks
  Arch --> Journal
  Arch --> GitObs
  Evid --> Locks
  Evid --> GitObs
  Planner --> Store
  Planner --> Digest
  Store --> Root
```

### 4.2 Module Responsibilities & Key TypeScript Interfaces

#### 1. `src/cli/envelope.ts` & `src/cli/errors.ts` — CLI Envelope, Exit Codes, and Error Catalog
- **Responsibility:** Enforces the single-JSON-object stdout contract when `--json` is set, routes all logs/progress to `stderr`, maps every domain error to its deterministic exit code (`0`–`5`), and formats human-readable output when `--json` is omitted.
- **Complete Error Code Catalog (33 Design Codes + Structural Codes):**
  - Exit `1` (Validation / Operation failure): `NOT_INITIALIZED`, `SCHEMA_UNSUPPORTED`, `CHANGE_AMBIGUOUS`, `CRITERION_REMOVAL_UNDECLARED`, `CRITERION_REMOVAL_INVALID`, `JOURNEY_REF_INVALID`, `SPEC_NOT_FOUND`, `SCHEMA_VALIDATION_FAILED`, `DUPLICATE_JSON_KEY`, `TASK_GRAPH_CYCLE`, `CHANGE_NOT_FOUND`, `INVALID_PATH`.
  - Exit `2` (Usage / CLI argument error): `USAGE_ERROR`, `NON_INTERACTIVE_CONFIRMATION_REQUIRED`.
  - Exit `3` (Unmet readiness / Approval required): `APPROVAL_REQUIRED`, `REVISION_MISMATCH`, `TASK_BLOCKED`, `EVIDENCE_REQUIRED`.
  - Exit `4` (Conflict / Fencing / Recovery required): `RECOVERY_REQUIRED`, `ARCHIVE_CONFLICT`, `ARCHIVE_WORKTREE_MISMATCH`, `ARCHIVE_CHECKOUT_MISMATCH`, `WRITER_ACTIVE`, `WRITER_STALE`, `WRITER_SHUTDOWN_UNCONFIRMED`, `WRITER_CHECKOUT_MISMATCH`, `WRITER_CHECKOUT_STOPPED`, `PAUSED_EDITS_PRESENT`, `HANDOFF_CHECKPOINT_MISSING`, `HANDOFF_WORKTREE_MISMATCH`, `HANDOFF_CHECKOUT_MISMATCH`, `HANDOFF_HEAD_DRIFT`, `HANDOFF_INDEX_DRIFT`, `HANDOFF_WORKTREE_DRIFT`, `PLANNING_WORKTREE_MISMATCH`, `PLANNING_CHECKOUT_MISMATCH`, `RECEIPT_CONFLICT`, `ADAPTER_NOT_READY`, `WORKTREE_PERMISSION_DENIED`, `STATUS_SNAPSHOT_BUSY`, `FILE_CONFLICT`, `CHANGE_ALREADY_EXISTS`.
  - Exit `5` (Check failed or unavailable): `CHECK_FAILED`, `CHECK_UNAVAILABLE`, `DIAGNOSE_UNAVAILABLE`.
- **Key Interfaces:**
  ```ts
  export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5;

  export interface CliErrorItem {
    code: MissionSpecErrorCode;
    message: string;
    path?: string;
    relatedIds?: string[];
  }

  export interface CliEnvelope<T = unknown> {
    schemaVersion: 1;
    command: string;
    ok: boolean;
    data: T | null;
    errors: CliErrorItem[];
  }

  export interface InteractivePromptPort {
    isInteractiveTTY(): boolean;
    confirm(promptText: string, expectedToken?: string): Promise<boolean>;
    selectHosts(available: HostFamily[], defaults: HostFamily[]): Promise<HostFamily[]>;
  }
  ```

#### 2. `src/core/root-resolver.ts` — Worktree Root, Git Admin Directory, and Safe Path Resolver
- **Responsibility:** Resolves the enclosing Git worktree root (`git rev-parse --show-toplevel`) and per-worktree Git administrative directory (`git rev-parse --path-format=absolute --git-dir`), walks upward from `cwd` without crossing the worktree root to find `.missionspec/config.json`, manages the persistent `sourceWorktreeId` UUID in `<git-dir>/missionspec/worktree-id.json`, and validates that all record paths are worktree-relative POSIX paths free of `..` traversal, NUL bytes, or symlink escapes outside the worktree.
- **Key Interfaces:**
  ```ts
  export type CheckoutIdentity =
    | { kind: 'branch'; ref: string } // e.g. "refs/heads/develop" (including unborn)
    | { kind: 'detached'; oid: string }; // 40-char lowercase hex SHA

  export interface ResolvedWorkspace {
    worktreeRoot: string;          // Realpath of Git worktree root
    gitAdminDir: string;           // Realpath of per-worktree Git admin dir
    missionSpecGitDir: string;     // <gitAdminDir>/missionspec
    missionSpecRoot: string;       // <worktreeRoot>/.missionspec
    initialized: boolean;
    sourceWorktreeId: string | null;
    sourceCheckout: CheckoutIdentity;
     resolveSafeRelativePath(relPosixPath: string, allowedPrefix?: string): string;
  }
  ```

#### 3. `src/core/record-store.ts` — Strict JSON Parser, Schema Validator, and Atomic File Store
- **Responsibility:** Parses JSON rejecting duplicate keys (`parseStrictJson`), validates every record against bundled JSON Schema Draft 2020-12 definitions (`schemas/v1/*.schema.json`) using Ajv 2020-12, checks `repositoryFormatVersion` and `transactionFormatVersion` compatibility before any write (`A26`), and performs atomic writes (write to sibling temp file in same directory → `fsync` file → `rename` → `fsync` parent directory). Read paths never write or repair files.
- **Key Interfaces:**
  ```ts
  export interface FormatSupportMatrix {
    repositoryFormatVersions: readonly number[];
    recordSchemaVersions: readonly number[];
    transactionFormatVersions: readonly number[];
    supportedOperations: ReadonlySet<TransactionOperation>;
  }

  export interface RecordStore {
    readJson<T>(schemaId: SchemaId, absPath: string): Promise<T>;
    writeJsonAtomic<T>(schemaId: SchemaId, absPath: string, data: T): Promise<string>; // returns sha256
    writeTextAtomic(absPath: string, utf8Content: string): Promise<string>;
    assertWriteCompatibility(workspace: ResolvedWorkspace): Promise<void>;
  }
  ```

#### 4. `src/core/digest.ts` — RFC 8785 (JCS) Canonicalizer and Revision / Draft Digest Engine
- **Responsibility:** Implements RFC 8785 JSON Canonicalization Scheme (verified against RFC 8785 Appendix B test vectors), normalizes Markdown (`\r\n` and `\r` → `\n`), computes the plan `revision` SHA-256 over the sorted manifest of `change.json`, `design.md` (with explicit absent entry when omitted), `proposal.md`, `requirements.json`, and `tasks.json`, computes the `A36` fallback `draftDigest` when a draft is incomplete or unparsable, and computes single-requirement digests (`expectedDigest`) for canonical specs.
- **Key Interfaces:**
  ```ts
  export interface RevisionDigestResult {
    revision: string | null;       // 64-hex SHA-256 when valid/approvable
    draftDigest: string;           // Always computable for A36 planning checkpoints
    manifest: ManifestEntry[];
    isCompleteAndValid: boolean;
  }

  export function canonicalizeJsonRfc8785(value: unknown): string;
  export function computePlanRevision(changeDir: string): Promise<RevisionDigestResult>;
  export function computeRequirementDigest(requirement: CanonicalRequirement): string;
  ```

#### 5. `src/core/planner.ts` — Pure Specification, Task Graph, Review Diff, and Archive Planner
- **Responsibility:** Pure, side-effect-free validation and planning engine shared across `validate`, `Review`, `approve`, `archive --dry-run`, and `archive` execution:
  - Validates `R-`, `AC-`, and `T-` UUID references, check mappings (`evidenceMode: "runnable"` requires `>=1` valid `checkId`; `"manual"` / `"none"` require `0`), and `journeyRefs` (`A2`).
  - Validates the entire task dependency graph (`tasks.json`), detecting cycles even in disconnected subgraphs and computing deterministic ready order using declaration order as tie-breaker.
  - Validates `A5` explicit criterion removal (`removedCriteria` on `replace` edits must match omitted canonical criterion IDs 1-to-1 with non-blank reasons; rejected on `add`).
  - Computes the structured canonical merge plan (`add`, `replace`, `retire`) against `.missionspec/specs/<capability>.json`, checking `expectedDigest` baselines and stripping plan-local `checkIds` while preserving `journeyRefs`.
- **Key Interfaces:**
  ```ts
  export interface ValidationFinding {
    severity: 'error' | 'warning';
    code: MissionSpecErrorCode;
    message: string;
    path?: string;
    relatedIds?: string[];
  }

  export interface CanonicalMergePlan {
    changeId: string;
    revision: string;
    findings: ValidationFinding[];
    capabilityUpdates: Map<string, {
      priorHash: string | null;
      nextSpec: CanonicalSpecFile;
      addedRequirements: string[];
      replacedRequirements: string[];
      retiredRequirements: string[];
      removedCriteria: Array<{ requirementId: string; criterionId: string; reason: string }>;
    }>;
  }
  ```

#### 6. `src/core/locks.ts` & `src/core/journal.ts` — Ordered OS Locks, WAL Recovery Journal, and Fault Injection
- **Responsibility:**
  - Enforces strict lock acquisition order: **`archive` → `worktree writer` → `change` → `transaction-specific lock (A29)`** (and `topic` lock for `A48`). Never holds locks across interactive user prompts or child process execution; re-verifies state upon reacquisition.
  - Supports non-blocking shared/exclusive probes on the `A29` transaction-specific lock so `status` can distinguish a live running transaction (`transaction_running` / `wait_transaction`) from an interrupted transaction (`recovery_required`) or an unrelated busy lock (`STATUS_SNAPSHOT_BUSY`, exit `4`).
  - Flushes write-ahead recovery journals (`transactionFormatVersion: 1`) for `init` (`A14`), `claim` (`first` / `handoff` / `takeover`, `A20`/`A23`/`A32`/`A62`), `pause` (`sender` / `capture_release`, `A24`/`A28`/`A35`/`A46`/`A50`/`A53`), `reapproval` (`A16`/`A21`/`A39`/`A60`), `reconcile` (`A9`/`A12`/`A33`/`A56`), and `archive` (`A11`/`A17`/`A49`/`A59`/`A64`/`A65`).
  - Provides a test-only fault injection hook (`FaultInjector`) compiled to a no-op unless `NODE_ENV === 'test'` and injected in memory.
- **Key Interfaces:**
  ```ts
  export type LockLevel = 'bootstrap' | 'archive' | 'writer' | 'change' | 'topic' | 'transaction';

  export interface LockManager {
    withOrderedLocks<T>(requests: LockRequest[], fn: (held: HeldLocks) => Promise<T>): Promise<T>;
    probeTransactionLiveness(worktreeId: string, transactionId: string): Promise<'live' | 'interrupted' | 'busy_unrelated'>;
  }

  export interface TransactionJournal {
    schemaVersion: 1;
    transactionFormatVersion: 1;
    transactionId: string;
    operation: 'init' | 'archive' | 'claim' | 'pause' | 'reapproval' | 'reconcile';
    changeId: string;
    revision: string;
    phase: string;
    sourceWorktreeId: string;
    sourceCheckout: CheckoutIdentity;
    expectedOwner: WriterOwner | null;
    expectedGeneration: number;
    entries: JournalFileEntry[];
    decisions?: NumberedGitDecision[]; // For A50, A53, A56, A60
    metadata: Record<string, unknown>;
  }
  ```

#### 7. `src/core/git-observer.ts` — NUL-Delimited Git State, Two-Layer Snapshot, and Tree Digest
- **Responsibility:** Invokes `git` exclusively via `execFile` with `-z` (NUL-delimited) flags (`git status -z --porcelain=v2 --untracked-files=all`, `git ls-files -z --stage`, `git ls-tree -r -z HEAD`, `git diff-index`, `git rev-parse`).
  - Computes `treeDigest`: SHA-256 over sorted `HEAD` tree entries (`path`, `mode`, `objectId`) excluding `.missionspec/**` so metadata-only commits preserve evidence freshness (`GF4`).
  - Captures and compares two-layer Git handoff snapshots (`HEAD`, `sourceCheckout`, index stage entries with mode/OID/intent-to-add, and working-tree files with regular/symlink/absent state, executable bit, and SHA-256 content hash), excluding Pause's own checkpoint metadata (`checkpoint.json`, `planning-checkpoint.json`).
  - Manages the `A64` Git checkout exclusion guard (`<git-dir>/index.lock`) during Archive publication.

#### 8. `src/core/writer.ts` — Worktree Writer Fencing, Handoff Reference, Takeover, and Reconciliation
- **Responsibility:** Manages `writer.json`, `handoffs.json` (`A13`), `grants/<generation>.json` (`A37`), `pending-planning/<requestId>.json` (`A54`/`A57`/`A61`), `checkpoint.json`, `planning-checkpoint.json` (`A36`/`A40`), and `.missionspec/discovery/<topicId>/checkpoint.json` (`A48`).
- Enforces single-writer generation fencing (`A1`, `A7`), durable `implementationStarted` (`A8`), paused-edits protection across changes and branches (`A10`, `A13`), checkout binding (`A51`, `A52`, `A55`, `A58`, `A62`, `A63`), reapproval flows (`A16`, `A21`, `A39`, `A45`, `A46`, `A60`), and developer checkpoint reconciliation (`A9`, `A12`, `A33`, `A56`).

#### 9. `src/core/evidence.ts` — Check Attempt Reservation, Direct Runner Dispatch, and Manual Attestations
- **Responsibility:** Implements `missionspec check run` and `missionspec check attest`:
  - Under `writer` and `change` locks, verifies clean non-`.missionspec` tree, active writer ownership/generation, and approved revision; allocates monotonic `attemptNumber` per `(changeId, revision, checkId, treeDigest)` and writes `evidence/attempts/<attemptId>.json` in `pending` state before releasing locks to run `execFile(argv[0], argv.slice(1), { cwd, timeout, shell: false })` (`A3`).
  - Reacquires locks on exit, records `passed`, `failed` (exit `5`), or `unavailable` (timeout/ENOENT, exit `5`), and never records a pass on SIGINT/SIGTERM interruption.
  - Handles paired Liftoff receipt validation and deduplication (`RECEIPT_CONFLICT` on payload mismatch) and `missionspec diagnose` (`A4`, returning `unavailable` exit `5` when no diagnostic adapter is configured).

#### 10. `src/core/archive.ts` — Archive Controller and Recovery (`archive` & `archive recover`)
- **Responsibility:** Implements `missionspec archive <id> [--dry-run | --revision <digest>]` and `missionspec archive recover <finish|rollback>`:
  - Verifies `A49` source worktree, `A59` source checkout, `A45` cleared `requiresReapproval`, completed tasks, current passing evidence on a clean tree, and pure planner canonical merge preflight.
  - Drains active writer if owned by `<id>` (or rejects foreign owner with `WRITER_ACTIVE`), acquires `archive → writer → change` locks plus `A64` checkout exclusion guard, captures final planning receipt digest (`A65`), journals all canonical replacements and directory moves (`prepared` → `committed` → `writerReleased`), moves `.missionspec/changes/<id>` to `.missionspec/archive/<id>`, clears the matching writer owner and `handoffs.json` reservation while preserving `generation`, and retires the journal.

#### 11. `src/hosts/` — Host Adapters (`copilot`, `codex`, `claude`), `MISSIONSPEC.md`, and Skill Installer
- **Responsibility:** Bundles the 8 canonical `skills/<name>/SKILL.md` templates, renders `MISSIONSPEC.md` at the worktree root, tracks SHA-256 hashes in `.missionspec/managed-skills.json`, implements `init` (with `A14` journal recovery) and `skills refresh` (preserving unmanaged collisions and user-edited managed files with exit `4`), and installs the desktop adapter hook/supervisor integration (`A22`, `A27`, `A31`, `A55`).

### 4.3 The Eight Canonical Agent Skills (`skills/<name>/SKILL.md`)

The v1 skill inventory is strictly fixed at eight (`§Eight default agent skills`, L102–127; `§Skill ownership and scope`, L370–421; `§Implementing the eight skill entry points`, L268–291). Each skill has one canonical `skills/<name>/SKILL.md` with YAML frontmatter (`name`, `description`) that host adapters install identically into `.github/skills/<name>/SKILL.md` (`copilot`), `.agents/skills/<name>/SKILL.md` (`codex`), and `.claude/skills/<name>/SKILL.md` (`claude`):

| # | Skill ID & Path | Trigger / When to Run | CLI Commands Called | Allowed Repository Writes | Handoff & Stop Contract |
|---|---|---|---|---|---|
| 1 | **`missionspec`**<br>`skills/missionspec/SKILL.md`<br>*(Router)* | Entry point for natural-language requests, status checks, or ambiguous change/topic selection. | `missionspec status [<id>] --json`<br>`missionspec status --topics --json`<br>`missionspec spec list --json`<br>`missionspec spec show <id> --json` | **None** (100% read-only). | Resolves explicit `<id>` or sole eligible change; if multiple changes/topics or pending planning saves (`A57`) exist, asks the developer to choose before routing to the matching lifecycle skill. |
| 2 | **`missionspec-discovery`**<br>`skills/missionspec-discovery/SKILL.md`<br>*(Discovery)* | Open-ended questions, problem investigation, trade-off analysis, diagnosis before a named change exists, or re-entering discovery on new uncertainty (`A41`, `A43`). | `missionspec spec list --json`<br>`missionspec spec show <id> --json`<br>`missionspec status [<id>] --json`<br>`missionspec diagnose --json`<br>`missionspec change new <id> --title <t> --json` (only on explicit capture)<br>`missionspec pause --discovery` / `--topic <id>` | **Read-only by default** (`A4`). On explicit developer capture approval only: `.missionspec/discovery/<topicId>/checkpoint.json` or `.missionspec/changes/<id>/discovery.md`. Never edits application code, canonical specs, or `approval.json`. | Can stop once the developer's question is answered. On `"Fix it"` or explicit capture, hands problem, options, worked examples (`A43`), and decisions to **Draft**. |
| 3 | **`missionspec-draft`**<br>`skills/missionspec-draft/SKILL.md`<br>*(Draft)* | Creating or revising a named change's proposal, architecture notes, requirements, and acceptance criteria (`A5`, `A42`, `A44`). | `missionspec change new <id> --title <t> --json`<br>`missionspec spec show <id> --json`<br>`missionspec validate <id> --json` | `.missionspec/changes/<id>/{proposal.md, design.md, requirements.json}`. Preserves stable `R-` and `AC-` UUIDs across edits and declares `removedCriteria` (`A5`). Never edits application code or `approval.json`. | Prioritizes the first developer outcome (`A42`) and links versioned security rules (`A44`). Hands off to **Task Breakdown** when plan construction is requested, or **Review** when revising wording. |
| 4 | **`missionspec-task-breakdown`**<br>`skills/missionspec-task-breakdown/SKILL.md`<br>*(Task Breakdown)* | Decomposing drafted requirements/criteria into verifiable incremental slices, dependencies, and check bindings (`A2`). | `missionspec validate <id> --json`<br>`missionspec status <id> --json` | `.missionspec/changes/<id>/tasks.json` (tasks with stable `T-` UUIDs, `criteria`, `dependsOn`, `infrastructureReason`, and `checks`). | Places a thin end-to-end slice first where feasible (`A42`), validates the entire task DAG (including disconnected cycles), and hands the validated plan to **Review**. |
| 5 | **`missionspec-review`**<br>`skills/missionspec-review/SKILL.md`<br>*(Review)* | Reviewing a draft or revised plan for ambiguity, missing negative cases, broken dependencies, criterion removals (`A5`), or unpinned `"latest"` security links (`A44`). | `missionspec validate <id> --json`<br>`missionspec status <id> --json` | May coordinate wording/dependency fixes via **Draft** / **Task Breakdown** before approval. **Never runs `missionspec approve`** (`§Approval behavior`, L176). | Recomputes the exact SHA-256 `revision` digest, displays the diff against `history/<approvedRevision>/plan/` (if any), and stops—directing the developer to run `missionspec approve <id> --revision <digest>` in their own interactive terminal. |
| 6 | **`missionspec-implement`**<br>`skills/missionspec-implement/SKILL.md`<br>*(Implement)* | Implementing an approved change revision, advancing task state, and running ordinary project checks (`A1`, `A3`, `A7`, `A8`). | `missionspec status <id> --json`<br>`missionspec resume <id> --claim --session <uuid> --revision <digest> [--handoff-ref <ref>] --json`<br>`missionspec task <id> <task-id> <start\|done\|block\|unblock> ... --json`<br>`missionspec check run <id> <check-id> ... --json` | Application source/test files in the worktree (only after holding a valid writer grant for the approved `revision` and `sourceCheckout`), plus `.missionspec/changes/<id>/{progress.json, evidence/attempts/*}` via the CLI. | Refuses to edit before approval (`APPROVAL_REQUIRED`) or after plan drift (`REVISION_MISMATCH`). If intended behavior must change, stops and routes back to **Draft** / **Review**. |
| 7 | **`missionspec-archive`**<br>`skills/missionspec-archive/SKILL.md`<br>*(Archive)* | Previewing canonical spec merges, archiving a completed and verified change, or recovering an interrupted Archive (`A5`, `A11`, `A17`, `A45`, `A49`, `A59`). | `missionspec status <id> --json`<br>`missionspec archive <id> --dry-run --json`<br>`missionspec archive <id> --revision <digest> [--session <uuid> --generation <n>] --json`<br>`missionspec archive recover <finish\|rollback> --json` | Only via `missionspec archive` CLI (updates `.missionspec/specs/<capability>.json`, moves change to `.missionspec/archive/<id>/`, releases writer). | Always runs `--dry-run` preview first; executes archive only on explicit developer request when all tasks and required checks/attestations are current. |
| 8 | **`missionspec-pause-resume`**<br>`skills/missionspec-pause-resume/SKILL.md`<br>*(Pause and Resume)* | Saving or restoring work at any lifecycle step—unnamed Discovery topics (`A48`), Draft/Review planning checkpoints (`A36`, `A40`, `A54`, `A57`), or active Implement handoffs (`A9`, `A12`, `A15`, `A24`, `A35`). | `missionspec pause ... --json` (`--discovery`, `--topic`, `--step draft\|review`, `--revision`, `--capture-release`, `--retry`, `--ack`, `--dismiss`)<br>`missionspec resume ... --json` (`--topic`, `--planning`, `--claim`, `--takeover`)<br>`missionspec checkpoint reconcile <id> --handoff-ref <ref> [--dry-run] --json`<br>`missionspec recover <id> --transaction <uuid> --json` | Only checkpoint/handoff records via the CLI (`checkpoint.json`, `planning-checkpoint.json`, `.missionspec/discovery/<topicId>/checkpoint.json`). Never stages, unstages, stashes, commits, or discards Git files. | On Pause: drains writer processes, snapshots `HEAD` + Git index + working tree, releases writer, and returns `handoffRef`. On Resume: previews `handoffRef`, flags any Git/HEAD/plan drift for developer reconciliation or Review, and routes back to the saved step. |

### 4.4 Complete CLI Command, Flag, Stdin & Lock Contract

Every command supports `--json` and `--help`. When `--json` is passed, stdout contains exactly one JSON object `{schemaVersion: 1, command, ok, data, errors}` and all logs/prompts go to `stderr`.

| Command & Flags | Phase | Interactive TTY? | Stdin Payload | Lock Order Acquired | Success `data` Fields |
|---|---|---|---|---|---|
| `missionspec init [--agents copilot,codex,claude] [--dry-run \| --yes] [--json]` | Phase 1 (`P1-T4`) | Required unless `--agents` + `--yes` or `--dry-run` | None | `bootstrap` (`<git-dir>/missionspec/locks/bootstrap.lock`) | `{sourceWorktreeId, hosts, created, kept, updated, conflicted, mapPath}` |
| `missionspec skills refresh [--dry-run \| --yes] [--json]` | Phase 1 (`P1-T4`) | Required unless `--yes` or `--dry-run` | None | `bootstrap` | `{packageVersion, hosts, created, kept, updated, conflicted}` |
| `missionspec change new <id> --title <text> [--json]` | Phase 1 (`P1-T5`) | No | None | `archive → writer → change(<id>)` | `{changeId, title, createdAt, path}` |
| `missionspec spec list [--json]` | Phase 1 (`P1-T5`) | No | None | Shared `archive` read snapshot (`A41`) | `{capabilities: [{capability, path, requirementCount}]}` |
| `missionspec spec show <capability\|R-id\|AC-id> [--json]` | Phase 1 (`P1-T5`) | No | None | Shared `archive` read snapshot (`A41`) | `{kind: 'capability'\|'requirement'\|'criterion', capability, requirementId?, path, record}` |
| `missionspec validate [<id> \| --all] [--json]` | Phase 1 (`P1-T6`) | No | None | Read-only (zero writes) | `{valid, findings: [{severity, code, message, path?, relatedIds?}]}` |
| `missionspec status [<id>] [--topics] [--json]` | Phase 1 (`P1-T6`) | No | None | Non-blocking shared probe (`A25`, `A29`) | List: `{sourceWorktreeId, sourceCheckout, changes: [{id, title, state}], pendingPlanningPauses, recovery, archiveRecovery, writerSafety?, nextSteps}`<br>Detail: adds `{revision, approvedRevision, draftDigest, taskCursor, tasks, criteria, readiness: {canImplement, canArchive, blockers}, planningCheckpoint?}` |
| `missionspec approve <id> --revision <digest> [--from-checkpoint <C>] [--accept-head-change] [--json]` | Phase 2 (`P2-T2`) / Phase 4 (`A16`, `A39`) | **Mandatory** developer terminal | None | `writer → change(<id>) → tx` (released during prompt, re-verified on confirm) | `{changeId, revision, fromRevision?, approvedAt, actorLabel, snapshotPath, checkpointId?, handoffRef?}` |
| `missionspec task <id> <task-id> <start\|done\|block\|unblock> --revision <digest> --session <uuid> --generation <n> [--note <text>] [--json]` | Phase 2 (`P2-T3`) | No | None | `writer → change(<id>)` | `{changeId, revision, taskId, state, updatedAt, taskCursor}` |
| `missionspec resume <id> [--planning \| --claim --session <uuid> --revision <digest> [--handoff-ref <ref>] \| --takeover --expected-generation <n> --session <new-uuid> --revision <digest>] [--json]`<br>`missionspec resume --topic <topic-id> [--json]` | Phase 3 (`P3-T1`, `P3-T2`) | Takeover requires developer terminal | None | Preview/planning/topic: read-only.<br>Claim/takeover: `writer → change(<id>) → tx` | Preview: `{changeId, checkpointId, handoffRef, taskCursor, worktreeMatch, checkoutMatch, drift}`<br>Claim/Takeover: `{changeId, revision, grantId, generation, taskCursor, sourceCheckout}` |
| `missionspec pause <id> --revision <digest> --session <sender> --generation <n> [--json]`<br>`missionspec pause <id> --capture-release --revision <R1> --expected-generation <g> [--json]`<br>`missionspec pause <id> --step <draft\|review> [--json]`<br>`missionspec pause --discovery --title <text> [--json]`<br>`missionspec pause --topic <topic-id> [--json]`<br>`missionspec pause --retry <request-id> \| --ack <request-id> --checkpoint <checkpoint-id> \| --dismiss <request-id> [--json]` | Phase 3 (`P3-T2`) / Phase 4 (`A35`, `A54`, `A57`, `A61`, `A65`) | `--capture-release` requires developer terminal | Implement: `{schemaVersion:1, shutdownReceiptId, nextAction?}`<br>Planning (`A36`): `{schemaVersion:1, sourceWorktreeId, sourceCheckout, requestId, expectedCheckpointId, draftDigest, openQuestion, nextAction}`<br>Discovery (`A48`): `{schemaVersion:1, sourceWorktreeId, sourceCheckout, requestId, expectedCheckpointId, question, findings, openQuestions, evidenceRefs, nextAction}` | Implement: `writer → change(<id>) → tx`<br>Planning: `change(<id>)` (`A65`)<br>Discovery: `topic(<topicId>)` (`A48`) | Implement: `{handoffRef, checkpointId, releasedGeneration, taskCursor, observedDraftDigest, requiresReapproval}`<br>Planning/Discovery: `{requestId, topicId?, checkpointId, updatedAt}` |
| `missionspec checkpoint reconcile <id> --handoff-ref <ref> [--accept-head-change] [--dry-run] [--json]` | Phase 3 (`P3-T2`) | Required unless `--dry-run` | None | `writer → change(<id>) → tx` | `{changeId, sourceCheckpointId, targetCheckpointId, handoffRef, releasedGeneration, headSha, reason?}` |
| `missionspec check run <id> <check-id> --revision <digest> --session <uuid> --generation <n> [--json]` | Phase 3 (`P3-T3`) | No | None | Reserve: `writer → change(<id>)`; release during child `execFile`; reacquire `writer → change(<id>)` on finish | `{attemptId, attemptNumber, checkId, runner, state, revision, headSha, treeDigest, criterionIds, elapsedMs?, exitCode?, logDigest?}` |
| `missionspec check attest <id> <criterion-id> --revision <digest> --outcome <passed\|failed> --reason <text> [--json]` | Phase 3 (`P3-T3`) | **Mandatory** developer terminal | None | `change(<id>)` | `{recordId, sequence, changeId, revision, criterionId, method: 'manual', outcome, recordedAt, headSha, treeDigest, actorLabel, reason, path}` |
| `missionspec check receipt <id> <check-id> --attempt <attempt-id> [--json]` | Phase 3 (`P3-T3`) | No | Paired receipt (`{repositoryRef, changeId, revision, attemptId, attemptNumber, criterionIds, checkId, runner, headSha, treeDigest, producerId, producerResultId, outcome, finishedAt, evidenceRef, reason?}`) | `writer → change(<id>)` | `{attemptId, attemptNumber, state, producerResultId, deduplicated}` |
| `missionspec diagnose [--json]` | Phase 3 (`P3-T3`) | No | `{schemaVersion:1, mode:'diagnose', question, repositoryRef, observedTree, paths?, topicId?}` | None (read-only scratch) | `{mode: 'diagnose', outcome: 'complete'\|'unavailable', observations, evidenceRefs, unknowns}` |
| `missionspec archive <id> [--dry-run \| --revision <digest> [--session <uuid> --generation <n>]] [--json]` | Phase 3 (`P3-T4`) | No (invoked on developer request) | Optional shutdown receipt if draining active writer | `archive → writer → change(<id>) → tx → git index.lock (A64)` | `{changeId, revision, dryRun, archivePath?, canonicalEdits, readiness}` |
| `missionspec archive recover <finish\|rollback> [--json]` | Phase 3 (`P3-T4`) | **Mandatory** developer terminal | None | `archive → writer → change(<id>) → tx → git index.lock (A64)` | `{transactionId, changeId, revision, action: 'finish'\|'rollback', phase, archivePath?}` |
| `missionspec recover <change-id> --transaction <uuid> [--accept-git-edits] [--json]` | Phase 4 (`P4-T2`) | **Mandatory** developer terminal | None | `writer → change(<id>) → tx` | `{transactionId, operation, changeId, revision, phase, completed: true, grantId?, generation?, checkpointId?, handoffRef?}` |
| `missionspec adapter <challenge\|verify-write\|record-stop\|shutdown-proof> [--json]` | Phase 4 (`P4-T4`) | No | Hook event / challenge payload | `writer` (for `record-stop`) | Host adapter & supervisor coordination payload (`A22`, `A27`, `A31`, `A55`, `A58`, `A63`) |

### 4.5 Exact Record Schemas, `status --json` Fields & Ordered `nextSteps` Catalog

#### 1. Exact Field Inventory Across All 20 `schemas/v1/*.schema.json` Definitions
Every root schema enforces `"$schema": "https://json-schema.org/draft/2020-12/schema"`, `"additionalProperties": false`, and required `"schemaVersion": 1`:
- **`config.schema.json` (`.missionspec/config.json`):** `schemaVersion`, `repositoryFormatVersion` (`1`), `hosts` (non-empty unique array of `'copilot' | 'codex' | 'claude'`), `contextRefs?` (array of `{id, uri, version?}`).
- **`managed-skills.schema.json` (`.missionspec/managed-skills.json`):** `schemaVersion`, `packageVersion`, `files` (array of `{path, sha256}` with unique `path`).
- **`change.schema.json` (`.missionspec/changes/<id>/change.json`):** `schemaVersion`, `id` (lowercase slug), `title`, `createdAt` (UTC ISO 8601).
- **`canonical-spec.schema.json` (`.missionspec/specs/<capability>.json`):** `schemaVersion`, `capability` (lowercase slug), `requirements` (array of `{id: 'R-<uuid>', title, statement, criteria: [{id: 'AC-<uuid>', description, evidenceMode: 'runnable'|'manual'|'none', journeyRefs?: [{producerId, journeyId}]}]}`).
- **`requirements.schema.json` (`.missionspec/changes/<id>/requirements.json`):** `schemaVersion`, `edits` (array of discriminated union on `op`: `add` `{op:'add', capability, requirementId, requirement}`; `replace` `{op:'replace', capability, requirementId, expectedDigest, requirement, removedCriteria?: [{criterionId, reason}]}`; `retire` `{op:'retire', capability, requirementId, expectedDigest}`).
- **`tasks.schema.json` (`.missionspec/changes/<id>/tasks.json`):** `schemaVersion`, `tasks` (`[{id: 'T-<uuid>', title, criteria: ['AC-<uuid>'], dependsOn: ['T-<uuid>'], infrastructureReason?: string}]`), `checks` (discriminated union: local `{id, runner?: 'local', argv: [string, ...], cwd: string, timeoutSeconds: 1..900}` vs liftoff `{id, runner: 'liftoff', timeoutSeconds: 1..900, journeyRef: {producerId: 'liftoff', journeyId}}`).
- **`approval.schema.json` (`.missionspec/changes/<id>/approval.json` & `history/<R1>/reapprovals/<C>.json`):** `schemaVersion`, `changeId`, `revision`, `approvedAt`, `actorLabel`, plus optional `reapprovalKind` (`'restored_revision'`), `transactionId`, `sourceCheckpointId`, `targetCheckpointId` on reapproval records (`A39`).
- **`progress.schema.json` (`.missionspec/changes/<id>/progress.json`):** `schemaVersion`, `changeId`, `revision`, `implementationStarted?` (`{firstGrantId, sourceWorktreeId, firstRevision, firstGeneration, startedAt}`), `tasks` (map of `T-<uuid>` → `{state: 'pending'|'in_progress'|'done'|'blocked', updatedAt, note?}`).
- **`evidence-attempt.schema.json` (`evidence/attempts/<attemptId>.json`):** `schemaVersion`, `attemptId`, `attemptNumber`, `changeId`, `revision`, `checkId`, `criterionIds`, `runner` (`'local'|'liftoff'`), `headSha`, `treeDigest`, `startedAt`, `state` (`'pending'|'passed'|'failed'|'unavailable'`), `finishedAt?`, `result?` (`{elapsedMs?, exitCode?, logDigest?, producerId?, producerResultId?, evidenceRef?}`), `reason?`.
- **`evidence-attestation.schema.json` (`evidence/<recordId>.json`):** `schemaVersion`, `recordId`, `sequence`, `changeId`, `revision`, `criterionId`, `method` (`'manual'`), `outcome` (`'passed'|'failed'`), `recordedAt`, `headSha`, `treeDigest`, `actorLabel`, `reason`.
- **`writer.schema.json` (`.missionspec/.runtime/writer.json` & `<git-dir>/missionspec/writer.json`):** `schemaVersion`, `sourceWorktreeId`, `generation` (integer `>= 0`), `owner` (`null` or `{changeId, sessionId, host, revision, sourceCheckout, editState: 'active'|'checkout_stopped', firstObservedCheckout?, acquiredAt, adapterInstanceId?}`).
- **`grant-receipt.schema.json` (`<git-dir>/missionspec/grants/<generation>.json`):** `schemaVersion`, `transactionId`, `claimKind` (`'first'|'handoff'|'takeover'`), `grantId`, `sourceWorktreeId`, `sourceCheckout`, `generation`, `changeId`, `revision`, `receiverHost`, `receiverSessionId`, `adapterInstanceId?`, `issuedAt`.
- **`handoffs.schema.json` (`<git-dir>/missionspec/handoffs.json`):** `schemaVersion`, `sourceWorktreeId`, `entries` (map of `changeId` → `{checkpointId, revision, writerGeneration, savedHead, sourceCheckout, requiresReapproval, protectedPaths: string[], taskPaths: string[]}`).
- **`checkpoint.schema.json` (`.missionspec/changes/<id>/checkpoint.json`):** `schemaVersion`, `kind` (`'implement'`), `checkpointId`, `parentCheckpointId?`, `changeId`, `revision`, `observedDraftDigest`, `requiresReapproval`, `reason?` (`'head_changed'|'reapproved'`), `sourceWorktreeId`, `sourceCheckout`, `writerGeneration`, `taskCursor`, `headSha`, `previousHead?`, `indexLayer` (map of `path` → `{present, entries: [{stage, mode, oid}], intentToAdd?, unmerged?}`), `workingLayer` (map of `path` → `{kind: 'absent'|'regular'|'symlink', mode?, sha256?}`), `nextAction?`, `createdAt`.
- **`planning-checkpoint.schema.json` (`.missionspec/changes/<id>/planning-checkpoint.json`):** `schemaVersion`, `kind` (`'planning'`), `checkpointId`, `changeId`, `step` (`'draft'|'review'`), `draftDigest`, `openQuestion`, `nextAction`, `updatedAt`, `receipts` (map of `<sourceWorktreeId>/<requestId>` → `{sourceCheckout, payloadDigest, checkpointId, updatedAt}`).
- **`discovery-checkpoint.schema.json` (`.missionspec/discovery/<topicId>/checkpoint.json`):** `schemaVersion`, `kind` (`'discovery'`), `topicId`, `checkpointId`, `title`, `updatedAt`, `question`, `findings`, `openQuestions`, `evidenceRefs`, `nextAction`, `observedRevision?`, `receipts` (map of `<sourceWorktreeId>/<requestId>` → `{sourceCheckout, payloadDigest, topicId, checkpointId, updatedAt}`).
- **`pending-planning.schema.json` (`<git-dir>/missionspec/pending-planning/<requestId>.json`):** `schemaVersion`, `state` (`'pending'|'acknowledged'|'dismissed'`), `requestId`, `operation` (`'discovery_create'|'discovery_update'|'draft'|'review'`), `targetId`, `sourceWorktreeId`, `sourceCheckout`, `expectedCheckpointId`, `draftDigest?`, `question?`, `nextAction`, `payloadDigest`, `rawRequest`, `receipt?` (`{checkpointId, updatedAt}`), `observedWinnerCheckpointId?`.
- **`init-journal.schema.json` (`<git-dir>/missionspec/init.json`):** `schemaVersion`, `operation` (`'init'`), `transactionFormatVersion` (`1`), `transactionId`, `sourceWorktreeId`, `candidateDigest`, `selectedFamilies`, `entries` (`[{path, operation, priorOwnership, priorHash, targetHash, state: 'planned'|'installing'|'verified'}]`).
- **`transaction-journal.schema.json` (`<git-dir>/missionspec/journals/<txId>.json`):** `schemaVersion`, `transactionFormatVersion` (`1`), `transactionId`, `operation` (`'archive'|'claim'|'pause'|'reapproval'|'reconcile'`), `claimKind?` (`'first'|'handoff'|'takeover'`), `pauseKind?` (`'sender'|'capture_release'`), `reapprovalKind?` (`'restored_revision'`), `changeId`, `fromRevision?`, `revision`, `phase`, `sourceWorktreeId`, `sourceCheckout`, `expectedOwner`, `expectedGeneration`, `expectedPriorGeneration?`, `previousGrantId?`, `grantId?`, `receiverHost?`, `receiverSessionId?`, `adapterInstanceId?`, `sourceCheckpointId?`, `targetCheckpointId?`, `checkpointPayloadBase64?`, `checkpointSha256?`, `observedDraftDigest?`, `requiresReapproval?`, `shutdownReceiptId?`, `shutdownProofId?`, `planningRecordDigest?`, `entries` (`[{path, priorHash, nextHash, stagingPath?, backupPath?}]`), `decisions?` (`[{decisionNumber, priorDecisionNumber, reviewedGitDigest, targetCheckpointId, checkpointBytesBase64, reservationEntry}]`).
- **`diagnose.schema.json` & `cli-envelope.schema.json`:** Request/response envelopes for `diagnose` (`repositoryRef`, `observedTree`, `paths`, `outcome`, `observations`, `evidenceRefs`, `unknowns`) and CLI stdout.

#### 2. Complete `status --json` Enumerations & Ordered `nextSteps` Priority Table (`A6`)
- **Change States (`state`):** `'draft' | 'approved' | 'implementing' | 'ready_to_archive' | 'transaction_running' | 'recovery_required' | 'archived'`
- **Criterion Verification States:** `'not_required' | 'missing' | 'pending' | 'stale' | 'passed' | 'failed' | 'unavailable'`
- **Journey Resolution States (`A2`):** `'resolved' | 'unresolved' | 'unchecked'`
- **Pending Planning Pause Entries (`data.pendingPlanningPauses[]`, `A54`, `A57`, `A61`):** `{requestId, operation, targetId, sourceWorktreeId, sourceCheckout, state: 'pending'|'stale_unpublished'|'archived_published'|'archived_unpublished', canRetry, currentCheckpointId, question?, nextAction}`
- **Recovery Sub-Objects (`data.recovery` & `data.archiveRecovery`, `A17`, `A20`–`A25`):** `{operation, disposition: 'running'|'interrupted'|'conflict', transactionId, sourceWorktreeId, changeId, revision, fromRevision?, phase, allowedActions: string[], claimKind?, pauseKind?, reapprovalKind?, receiverHost?, receiverSessionId?, adapterInstanceId?, grantId?, previousGrantId?, generation?, expectedPriorGeneration?, checkpointId?, sourceCheckpointId?, targetCheckpointId?, decisionNumber?, observedDraftDigest?, requiresReapproval?}`
- **Writer Safety Sub-Object (`data.writerSafety`, `A31`, `A35`, `A55`, `A58`, `A62`, `A63`):** `{owner, grantId, generation, editState: 'active'|'checkout_stopped', canEdit: boolean, proofState: 'unconfirmed'|'verified', sourceCheckout, firstObservedCheckout?, actualCheckout, expectedCheckout?, outstandingOperations}`
- **Blocker / Conflict Diagnostic Context Fields (`A10`, `A12`, `A52`, `A59`):** `{blockingChangeId?, savedHead?, currentHead?, expectedCheckout?, actualCheckout?, paths?}`
- **Deterministic `nextSteps` Priority Evaluation Order (Highest to Lowest):**
  1. **Format incompatibility (`A26`):** `use_compatible_cli` (`actor: 'developer'`, no `argv`).
  2. **Live running transaction (`A25`, `A29`):** `wait_transaction` (`actor: 'agent'`, no `argv`).
  3. **Inconsistent / unverifiable recovery state (`A20`–`A24`, `A37`):** `inspect_recovery` (`actor: 'developer'`, no `argv`).
  4. **Interrupted Archive on another checkout (`A59`):** `reopen_source_checkout` (`actor: 'developer'`).
  5. **Interrupted Archive (`A11`, `A17`):** `finish_archive_recovery` (`actor: 'developer'`, `argv: ['missionspec', 'archive', 'recover', 'finish']`) or `rollback_archive_recovery` (when `phase === 'prepared'`).
  6. **Interrupted Claim (`A20`, `A23`, `A62`):** `retry_claim` (`actor: 'agent'` when current session is the authenticated receiver for `first`/`handoff`) or `finish_claim_recovery` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--json']`).
  7. **Interrupted Takeover (`A32`):** `finish_takeover_recovery` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--json']`).
  8. **Interrupted Pause (`A24`, `A28`, `A35`, `A50`, `A53`):**
     - If supported Git layers drifted since `prepared`/last decision (`A50`, `A53`): `review_pause_git_edits` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--accept-git-edits']`).
     - Else if authenticated original sender (`pauseKind === 'sender'`): `retry_pause` (`actor: 'agent'`) or `finish_pause_recovery` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--json']`).
  9. **Interrupted Reapproval (`A21`, `A39`, `A60`):**
     - If supported Git layers drifted since confirmation (`A60`): `review_reapproval_git_edits` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--accept-git-edits']`).
     - Else: `finish_reapproval_recovery` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--json']`).
  10. **Interrupted Checkpoint Reconciliation (`A33`, `A56`):**
      - If supported Git layers drifted since confirmation (`A56`): `review_reconcile_git_edits` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--accept-git-edits']`).
      - Else: `finish_reconcile_recovery` (`actor: 'developer'`, `argv: ['missionspec', 'recover', '<id>', '--transaction', '<uuid>', '--json']`).
  11. **Pending / Stale / Archived Planning Pauses (`A54`, `A57`, `A61`):**
      - Mismatched worktree (`A47`): `reopen_source_worktree` (`actor: 'developer'`).
      - Mismatched checkout (`A51`): `reopen_source_checkout` (`actor: 'developer'`).
      - Multiple pending saves (`A57`): `select_planning_pause` (`actor: 'developer'`).
      - Stale unpublished save (`A57`) or `archived_unpublished` (`A61`): `review_stale_planning_pause` (`actor: 'developer'`).
      - Single eligible pending or `archived_published` save (`A54`, `A61`): `retry_planning_pause` (`actor: 'developer'`).
  12. **List-mode change disambiguation (`A6`, `A57`):**
      - Zero active changes and zero pending planning pauses: `start_discovery` (`actor: 'developer'`).
      - Multiple active changes in list mode: `select_change` (`actor: 'developer'`).
  13. **Source Worktree / Checkout / Writer Safety Guards (`A31`, `A35`, `A49`, `A52`, `A55`, `A58`, `A59`, `A63`):**
      - Started change inspected in wrong worktree (`A49`): `reopen_source_worktree` (`actor: 'developer'`).
      - Active writer or paused handoff on wrong checkout (`A52`, `A55`, `A58`, `A59`): `reopen_source_checkout` (`actor: 'developer'`).
      - Desktop adapter lost / stopped grant without verified shutdown proof (`A31`, `A38`, `A58`, `A63`): `verify_writer_shutdown` (`actor: 'developer'`).
      - Verified shutdown proof with plan drift (`A31`, `A35`): `capture_release` (`actor: 'developer'`).
  14. **Approval & Restricted Handoff Gates (`A6`, `A39`, `A45`, `A46`):**
      - Unapproved draft, `REVISION_MISMATCH`, or `requiresReapproval === true` (including restored `R1`, `A39`/`A45`): `review_and_approve` (`actor: 'developer'`, carrying current `revision`).
  15. **Paused Edits / Handoff Drift Gates (`A9`, `A10`, `A12`, `A13`):**
      - Foreign change has protected paused edits in this worktree (`A10`, `A13`): `resolve_paused_edits` (`actor: 'developer'`).
      - Same change has `HEAD`, index, or working-file drift since Pause (`A9`, `A12`): `reconcile_checkpoint` (`actor: 'developer'`).
  16. **Implementation & Verification Progress (`A6`):**
      - Eligible pending or `in_progress` task remains, or required checks/attestations are missing/failed/stale/unavailable: `resume_task` (`actor: 'agent'`, carrying `revision`).
  17. **Archive Readiness (`A6`):**
      - All tasks `done`, all required criteria `passed` and fresh on clean tree, `canArchive === true`: `archive_change` (`actor: 'developer'`, carrying `revision`).
  18. **Archived Change (`A6`, `A17`, `A61`):** Empty `nextSteps: []` (unless a local pending planning pause for that change needs `A61` resolution).

### 4.6 Dependency Inventory, Justification & Phase Non-Stubbing Rule

- **Runtime Dependencies (kept minimal and audited):**
  1. **`commander` (`^13.1.0`):** Zero-dependency CLI argument and subcommand parser with deterministic error hooks (`exitOverride`) to map usage errors to exit code `2` and the `--json` envelope.
  2. **`ajv` (`^8.17.1`) + `ajv-formats` (`^3.0.1`):** Industry-standard JSON Schema Draft 2020-12 (`ajv/dist/2020`) validator for the 20 record and wire schemas (`ISO 8601` date-time and UUID format validation).
  - *Zero external dependencies for RFC 8785 (JCS), strict JSON duplicate-key lexing, SHA-256 hashing (`node:crypto`), process spawning (`node:child_process.execFile`), and file locking (`node:fs`).*
- **Dev / Build Dependencies:**
  1. **`typescript` (`^5.8.0`) & `@types/node` (`^22.0.0`):** Strict ESM compilation targeting Node `>=22.0.0`.
  2. **`vitest` (`^3.0.0`):** Fast ESM-native unit, golden, and integration test runner.
  3. **`eslint` (`^9.0.0`), `typescript-eslint`, `prettier` (`^3.5.0`):** Flat-config linting and formatting.
  4. **`@changesets/cli` (`^2.28.1`):** Version management and changelog generation for `@msn-control/missionspec`.
  5. **`@resvg/resvg-js` (`^2.6.2`):** Dev-only script dependency (`pnpm assets:render`) to deterministically render `assets/*.svg` with bundled `assets/fonts/*.ttf` into high-contrast light/dark PNGs (`1280×400` @ 2× and `1280×640`).
- **Non-Stubbing Rule (Prompt §8):**
  - Never report a stubbed feature as done. In Phase 1, the CLI registers and ships the fully working Phase 1 command set (`init`, `skills refresh`, `change new`, `status`, `validate`, `spec list`, `spec show`). Any internal hook or placeholder for Phase 2/3 modules explicitly cites its owning task ID (`// TODO(P2-T2)`, `// TODO(P3-T1)`).

---

## 5. Repository Tree (End of Phase 3)

```text
missionspec/
├── .changeset/
│   └── config.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   ├── ci.yml
│   │   └── release.yml
│   ├── CODEOWNERS
│   ├── copilot-instructions.md
│   └── pull_request_template.md
├── assets/
│   ├── fonts/
│   │   ├── Inter-Regular.ttf
│   │   ├── Inter-SemiBold.ttf
│   │   ├── JetBrainsMono-Medium.ttf
│   │   └── OFL.txt
│   ├── missionspec-hero.svg
│   ├── missionspec-hero-light.png
│   ├── missionspec-hero-dark.png
│   ├── missionspec-lifecycle.svg
│   ├── missionspec-lifecycle-light.png
│   ├── missionspec-lifecycle-dark.png
│   └── social-preview.png
├── bin/
│   └── missionspec.js
├── docs/
│   ├── design/
│   │   ├── media/
│   │   │   ├── cli-to-desktop-handoff.png
│   │   │   ├── developer-workflow.png
│   │   │   ├── diagnosis-to-fix.png
│   │   │   └── runtime-architecture.png
│   │   └── missionspec-v1-technical-design-v0.32.md
│   ├── plan/
│   │   ├── acceptance-matrix.md
│   │   └── v1-implementation-plan.md
│   ├── cli.md
│   ├── clients.md
│   ├── concepts.md
│   ├── getting-started.md
│   └── skills.md
├── schemas/
│   └── v1/
│       ├── approval.schema.json
│       ├── canonical-spec.schema.json
│       ├── change.schema.json
│       ├── checkpoint.schema.json
│       ├── cli-envelope.schema.json
│       ├── config.schema.json
│       ├── diagnose.schema.json
│       ├── discovery-checkpoint.schema.json
│       ├── evidence-attempt.schema.json
│       ├── evidence-attestation.schema.json
│       ├── grant-receipt.schema.json
│       ├── handoffs.schema.json
│       ├── init-journal.schema.json
│       ├── managed-skills.schema.json
│       ├── planning-checkpoint.schema.json
│       ├── progress.schema.json
│       ├── requirements.schema.json
│       ├── transaction-journal.schema.json
│       ├── tasks.schema.json
│       └── writer.schema.json
├── scripts/
│   ├── pack-smoke.mjs
│   └── render-assets.mjs
├── skills/
│   ├── missionspec/
│   │   └── SKILL.md
│   ├── missionspec-archive/
│   │   └── SKILL.md
│   ├── missionspec-discovery/
│   │   └── SKILL.md
│   ├── missionspec-draft/
│   │   └── SKILL.md
│   ├── missionspec-implement/
│   │   └── SKILL.md
│   ├── missionspec-pause-resume/
│   │   └── SKILL.md
│   ├── missionspec-review/
│   │   └── SKILL.md
│   └── missionspec-task-breakdown/
│       └── SKILL.md
├── src/
│   ├── index.ts
│   ├── cli/
│   │   ├── commands/
│   │   │   ├── adapter.ts
│   │   │   ├── approve.ts
│   │   │   ├── archive.ts
│   │   │   ├── change.ts
│   │   │   ├── check.ts
│   │   │   ├── checkpoint.ts
│   │   │   ├── diagnose.ts
│   │   │   ├── init.ts
│   │   │   ├── pause.ts
│   │   │   ├── recover.ts
│   │   │   ├── resume.ts
│   │   │   ├── skills.ts
│   │   │   ├── spec.ts
│   │   │   ├── status.ts
│   │   │   ├── task.ts
│   │   │   └── validate.ts
│   │   ├── dispatcher.ts
│   │   ├── envelope.ts
│   │   ├── errors.ts
│   │   ├── formatter.ts
│   │   └── terminal.ts
│   ├── core/
│   │   ├── archive.ts
│   │   ├── checkpoint-reconcile.ts
│   │   ├── digest.ts
│   │   ├── evidence.ts
│   │   ├── fault-injection.ts
│   │   ├── git-observer.ts
│   │   ├── handoff-ref.ts
│   │   ├── journal.ts
│   │   ├── json-strict.ts
│   │   ├── locks.ts
│   │   ├── next-steps.ts
│   │   ├── pause-resume.ts
│   │   ├── planner.ts
│   │   ├── reapproval.ts
│   │   ├── record-store.ts
│   │   ├── recovery.ts
│   │   ├── root-resolver.ts
│   │   ├── schemas.ts
│   │   ├── status-engine.ts
│   │   ├── tasks.ts
│   │   ├── types.ts
│   │   └── writer.ts
│   └── hosts/
│       ├── adapter-runtime.ts
│       ├── claude.ts
│       ├── codex.ts
│       ├── copilot.ts
│       ├── installer.ts
│       ├── missionspec-map.ts
│       └── types.ts
├── test/
│   ├── fixtures/
│   │   ├── existing-repo-notes/
│   │   ├── golden-digest/
│   │   ├── schemas/
│   │   │   ├── invalid/
│   │   │   └── valid/
│   │   └── workflows/
│   ├── golden/
│   │   ├── archive-faults.golden.test.ts
│   │   ├── digest-jcs.golden.test.ts
│   │   └── tree-freshness.golden.test.ts
│   ├── integration/
│   │   ├── a01-a04-foundations.test.ts
│   │   ├── a05-a06-removal-nextsteps.test.ts
│   │   ├── a07-a17-writer-handoff-archive.test.ts
│   │   ├── a18-a38-desktop-recovery.test.ts
│   │   ├── a39-a65-reapproval-checkout-races.test.ts
│   │   ├── cli-contracts.test.ts
│   │   └── init-refresh.test.ts
│   └── unit/
│       ├── digest.test.ts
│       ├── git-observer.test.ts
│       ├── json-strict.test.ts
│       ├── locks-journal.test.ts
│       ├── planner.test.ts
│       └── root-resolver.test.ts
├── AGENTS.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── eslint.config.js
├── LICENSE
├── package.json
├── pnpm-lock.yaml
├── README.md
├── SECURITY.md
├── tsconfig.json
└── vitest.config.ts
```

---

## 6. Task List by Phase

Every task is small, independently verifiable, and leaves lint, typecheck, and tests green.

### Phase 0: Foundation and Front Door
*Goal: Working TypeScript/ESM CLI skeleton (`missionspec --version`, `--help`, `--json`), committed design docs, rendered SVG/PNG hero & lifecycle assets, README, docs skeleton, repo governance files, and GitHub Actions CI matrix + `npm pack` smoke test.*

- **`P0-T1`: Commit Design Baseline & Plan Artifacts**
  - **Files:** `docs/design/missionspec-v1-technical-design-v0.32.md`, `docs/design/media/*.png`, `docs/plan/v1-implementation-plan.md`, `docs/plan/acceptance-matrix.md`
  - **Design Sections:** §"MissionSpec v1 Technical Design" (L1–23)
  - **Acceptance IDs:** Setup prerequisite
  - **Tests:** Verify relative image links and markdown integrity.
  - **Done when:** Design doc, 4 media diagrams, implementation plan, and acceptance matrix are committed under `docs/`.

- **`P0-T2`: Thin End-to-End CLI Slice (`missionspec --version`, `--help`, `--json` Envelope)**
  - **Files:** `package.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.js`, `.prettierrc`, `bin/missionspec.js`, `src/index.ts`, `src/cli/dispatcher.ts`, `src/cli/envelope.ts`, `src/cli/errors.ts`, `test/unit/envelope.test.ts`
  - **Design Sections:** §"Installation and project setup" (L24–47), §"CLI and archive contracts" (L186–203), §"Machine-readable outputs and design checks" (L232–247)
  - **Acceptance IDs:** Installation acceptance
  - **Tests:** Unit tests for `--version`, `--help`, unknown flag exit `2`, and `--json` single-object stdout envelope (`{schemaVersion: 1, command, ok, data, errors}`).
  - **Done when:** `pnpm build && node bin/missionspec.js --version --json` outputs valid JSON envelope with exit `0` and `pnpm lint && pnpm typecheck && pnpm test` pass.

- **`P0-T3`: Render Hero Banner, Lifecycle Diagram & Social Preview (`pnpm assets:render`)**
  - **Files:** `assets/fonts/*`, `assets/missionspec-hero.svg`, `assets/missionspec-hero-light.png`, `assets/missionspec-hero-dark.png`, `assets/missionspec-lifecycle.svg`, `assets/missionspec-lifecycle-light.png`, `assets/missionspec-lifecycle-dark.png`, `assets/social-preview.png`, `scripts/render-assets.mjs`, `test/unit/assets.test.ts`
  - **Design Sections:** §"Full developer workflow" (L484–489), Plan Prompt §7
  - **Acceptance IDs:** Visual & contrast verification (WCAG >= 4.5:1)
  - **Tests:** Automated test verifying SVG validity, PNG dimensions (`1280x400` at 2x, `1280x640` social card), non-empty buffers, and deterministic re-render via `@resvg/resvg-js`.
  - **Done when:** `pnpm assets:render` deterministically produces all light/dark PNGs using committed open-licensed fonts (`assets/fonts/`).

- **`P0-T4`: Author README, Docs Skeleton, `AGENTS.md`, and Repo Templates**
  - **Files:** `README.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/bug_report.yml`, `.github/ISSUE_TEMPLATE/feature_request.yml`, `.github/pull_request_template.md`, `docs/getting-started.md`, `docs/concepts.md`, `docs/cli.md`, `docs/skills.md`, `docs/clients.md`
  - **Design Sections:** §"Installation and project setup" (L24–47), §"Eight default agent skills" (L102–127), Plan Prompt §§5–7
  - **Acceptance IDs:** Documentation & front-door readiness
  - **Tests:** Markdown link/asset existence check test.
  - **Done when:** All 11 README sections, `<picture>` dark/light hero, lifecycle diagram, and docs skeleton files are complete and accurate.

- **`P0-T5`: CI Workflow Matrix (Node 22/24 × OS) and `npm pack` Smoke Test**
  - **Files:** `.github/workflows/ci.yml`, `.changeset/config.json`, `scripts/pack-smoke.mjs`
  - **Design Sections:** §"Installation acceptance" (L44–47)
  - **Acceptance IDs:** Installation acceptance
  - **Tests:** `pnpm test:pack` packs the tarball, installs it into an isolated temp prefix (`npm install -g <tarball> --prefix <tmp>`), and invokes `missionspec --version` and `missionspec --help --json`.
  - **Done when:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm test:pack` succeed locally and `.github/workflows/ci.yml` is configured for `{ubuntu-latest, macos-latest, windows-latest} × {22, 24}`.

---

### Phase 1: First Increment (Schemas, Root Resolver, Recoverable `init`, `skills refresh`, `change new`, `status`, `validate`, `spec list/show`)
*Goal: Deliver all v1 JSON Schemas with positive/negative fixtures, strict JSON parsing, Git worktree & path resolution, recoverable `init` (`A14`) + `skills refresh`, bundled 8 skills, `change new`, `status` (list/detail), `validate`, and `spec list/show` (`A41`).*

- **`P1-T1`: Strict JSON Parser & JSON Schema Draft 2020-12 Suite with Fixtures**
  - **Files:** `schemas/v1/*.schema.json`, `src/core/json-strict.ts`, `src/core/schemas.ts`, `src/core/types.ts`, `test/fixtures/schemas/{valid,invalid}/*`, `test/unit/json-strict.test.ts`, `test/unit/schemas.test.ts`
  - **Design Sections:** §"Repository layout and record schemas" (L146–169), §"Approval, progress and verification records" (L170–185), §"Reviewed checks and durable journey links" (L547–561), §"Mixed-version reads, writes and recovery" (`A26`, L1050–1061)
  - **Acceptance IDs:** `A2` (schema leg), `A26` (format version gates)
  - **Tests:** Positive and negative schema fixtures for every record type; duplicate key rejection at root and nested objects; unknown property rejection; unsupported `schemaVersion` / `repositoryFormatVersion` rejection (`SCHEMA_UNSUPPORTED`); legacy local check without `runner` field passes validation without mutating bytes (`D5`).
  - **Done when:** All 20 JSON schemas compile under Ajv 2020-12 and pass 100% of positive/negative fixture tests.

- **`P1-T2`: Git Worktree Root Resolver, Checkout Identity, and Safe Path Guard**
  - **Files:** `src/core/root-resolver.ts`, `src/core/git-observer.ts` (core rev-parse & checkout methods), `test/unit/root-resolver.test.ts`
  - **Design Sections:** §"Repository layout and record schemas" (L146–154), §"Bind a planning save to its original checkout" (`A51`, L1342–1354)
  - **Acceptance IDs:** `A18` (worktree identity leg), `A51` (`sourceCheckout` representation)
  - **Tests:** Nested directory resolution stops at worktree root; linked `git worktree add` directories get distinct `gitAdminDir` paths; `sourceCheckout` resolves symbolic branch refs (including unborn branches) and detached HEAD OIDs; path guard rejects `..`, absolute paths, Windows drive letters/UNC paths, and symlinks pointing outside the worktree.
  - **Done when:** Resolver accurately identifies main and linked worktrees across platforms and blocks all path/symlink escape vectors.

- **`P1-T3`: Ordered OS Locks, Atomic Record Store, and Fault-Injectable Journal Engine**
  - **Files:** `src/core/locks.ts`, `src/core/record-store.ts`, `src/core/journal.ts`, `src/core/fault-injection.ts`, `test/unit/locks-journal.test.ts`
  - **Design Sections:** §"Machine-readable outputs and design checks" (L242–244), §"One implementation writer for the worktree" (L760–771), §"Wait for a live transaction" (`A25`, L1036–1049), §"An unrelated busy lock in status JSON" (`A29`, L1086–1095)
  - **Acceptance IDs:** `A25` (lock liveness mechanics), `A26` (pre-mutation format check), `A29` (transaction lock vs worktree lock)
  - **Tests:** Lock ordering enforcement (`archive → writer → change → transaction`); atomic write & crash simulation via `FaultInjector`; shared vs exclusive lock probing for `A25`/`A29`.
  - **Done when:** Lock ordering violations throw immediately in tests, atomic writes survive mid-write simulated crashes, and `A29` lock probing distinguishes live transactions from unrelated lock holders.

- **`P1-T4`: Canonical Eight Skills, `MISSIONSPEC.md`, Host Adapters, Recoverable `init` (`A14`), and `skills refresh`**
  - **Files:** `skills/*/SKILL.md` (all 8 skills), `src/hosts/types.ts`, `src/hosts/copilot.ts`, `src/hosts/codex.ts`, `src/hosts/claude.ts`, `src/hosts/missionspec-map.ts`, `src/hosts/installer.ts`, `src/cli/commands/init.ts`, `src/cli/commands/skills.ts`, `test/integration/init-refresh.test.ts`
  - **Design Sections:** §"Installation and project setup" (L24–47), §"Eight default agent skills" (L102–127), §"CLI implementation recipes: init and skills refresh" (L296–298), §"Finding specs from desktop chats" (L352–369), §"Recover an interrupted init" (`A14`, L862–873)
  - **Acceptance IDs:** `A14`, `E2E-1` (installer step)
  - **Tests:** Interactive preview + `--agents copilot,codex,claude --yes` non-interactive install; repeat `init` produces zero diff (`exit 0`); unmanaged existing file preserved and reported (`exit 4`); user-edited managed skill preserved and reported on `init` and `skills refresh` (`exit 4`); `A14` crash after first skill file write + user edit to that file → rerun preserves edited file outside managed ownership and completes remaining files with original `sourceWorktreeId` and writer generation `0`.
  - **Done when:** `missionspec init` and `missionspec skills refresh` pass all idempotency, conflict preservation, and `A14` interrupted-install recovery tests.

- **`P1-T5`: `change new` and Read-Only Canonical Lookup (`spec list`, `spec show`, `A41`)**
  - **Files:** `src/cli/commands/change.ts`, `src/cli/commands/spec.ts`, `test/integration/change-and-spec.test.ts`
  - **Design Sections:** §"CLI and archive contracts" (L190), §"CLI implementation recipes: change new, status and validate" (L300), §"Canonical lookup from a fresh session" (`A41`, L1222–1236)
  - **Acceptance IDs:** `A41`
  - **Tests:** Concurrent `change new <id>` calls yield exactly one scaffold and one conflict (`exit 4`); `change new` rejects an ID already in `.missionspec/changes/` or `.missionspec/archive/`; `spec list --json` returns sorted capabilities with `requirementCount`; `spec show <capability|R-id|AC-id> --json` resolves capability, requirement, or criterion with zero repo writes, returns `SPEC_NOT_FOUND` (`exit 1`) for retired/missing IDs, and returns `RECOVERY_REQUIRED` (`exit 4`) if an unresolved canonical Archive write is pending.
  - **Done when:** `change new`, `spec list`, and `spec show` pass all concurrency, lookup, and read-only invariant tests.

- **`P1-T6`: Pure Validation Engine (`validate`) and Read-Only `status` (List & Detail)**
  - **Files:** `src/core/digest.ts`, `src/core/planner.ts`, `src/core/status-engine.ts`, `src/core/next-steps.ts`, `src/cli/commands/validate.ts`, `src/cli/commands/status.ts`, `test/unit/planner.test.ts`, `test/integration/status-validate.test.ts`
  - **Design Sections:** §"Machine-readable outputs and design checks" (L232–241), §"Command design decisions from upstream source" (L248–267), §"CLI implementation recipes: change new, status and validate" (L300)
  - **Acceptance IDs:** `A2` (validation leg), `A5` (validation leg), `A6` (initial status leg)
  - **Tests:** `validate [<id> | --all] --json` catches schema errors, broken `R-`/`AC-`/`T-` links, uncovered changed criteria, disconnected task dependency cycles, invalid `journeyRefs` (`JOURNEY_REF_INVALID`), undeclared criterion removals (`CRITERION_REMOVAL_UNDECLARED` / `CRITERION_REMOVAL_INVALID`), and `expectedDigest` mismatches, with findings deterministically sorted by `(path, relatedId, code)`. `status [<id>] --json` returns list/detail state without crashing on a malformed sibling change and performs zero writes.
  - **Done when:** `validate` and `status` produce deterministic, byte-stable JSON envelopes and pass all structural/graph validation tests.

---

### Phase 2: Second Increment (Revision Digest Golden Fixtures, Review Snapshots, Interactive `approve`, Task Transitions, `A5` & `A6`, First Five Skills)
*Goal: Complete the RFC 8785 digest golden fixtures (`GF1`–`GF3`), interactive terminal `approve` with `history/<revision>/plan/` snapshots, `task` state machine & `progress.json`, `A5` criterion removal in Review/Approve, `A6` `nextSteps` contract, and finalize Router, Discovery, Draft, Task Breakdown, and Review skills.*

- **`P2-T1`: RFC 8785 JCS & Revision Digest Golden Fixtures (`GF1`, `GF2`, `GF3`)**
  - **Files:** `src/core/digest.ts`, `test/fixtures/golden-digest/*`, `test/golden/digest-jcs.golden.test.ts`
  - **Design Sections:** §"Approval, progress and verification records" (L172–176), §"Machine-readable outputs and design checks: Golden fixture tests" (L245)
  - **Acceptance IDs:** `GF1` (key reorder & CRLF stability), `GF2` (criterion/argv/dependency sensitivity), `GF3` (`progress.json` / `evidence` / `discovery.md` / `checkpoint.json` exclusion)
  - **Tests:** RFC 8785 official test vectors (numbers, Unicode surrogate pairs, key sorting); golden fixtures proving identical SHA-256 when JSON keys reorder or Markdown line endings change (`LF` vs `CRLF`), distinct SHA-256 when any criterion text, check `argv`, `removedCriteria` reason, or task dependency changes, and unchanged SHA-256 when `progress.json`, `approval.json`, `discovery.md`, or `checkpoint.json` are written.
  - **Done when:** All RFC 8785 vectors and `GF1`–`GF3` golden tests pass on macOS, Linux, and Windows line-ending modes.

- **`P2-T2`: Interactive `missionspec approve` & Plan History Snapshots**
  - **Files:** `src/cli/terminal.ts`, `src/cli/commands/approve.ts`, `src/core/reapproval.ts` (initial approval path), `test/integration/approve.test.ts`
  - **Design Sections:** §"Approval, progress and verification records" (L170–178), §"CLI implementation recipes: approve and task" (L302), §"Command qualification and delivery order: Second increment" (L312)
  - **Acceptance IDs:** `A4` (approval boundary leg), `A5` (approval rejection on undeclared removal)
  - **Tests:** Refuses non-TTY execution (`exit 2` / `APPROVAL_REQUIRED`); validates entire plan under change lock before prompting; releases lock during developer prompt; re-acquires lock and re-verifies digest after confirmation (rejecting with `REVISION_MISMATCH` exit `3` if a file changed while prompt was open); snapshots `change.json`, `proposal.md`, optional `design.md`, `requirements.json`, `tasks.json` into `history/<revision>/plan/` before atomically writing `approval.json`.
  - **Done when:** `missionspec approve <id> --revision <digest>` passes interactive TTY confirmation, mid-prompt race rejection, and snapshot creation tests.

- **`P2-T3`: Task Transitions (`missionspec task`) & Deterministic Task Cursor (`progress.json`)**
  - **Files:** `src/core/tasks.ts`, `src/cli/commands/task.ts`, `test/integration/tasks.test.ts`
  - **Design Sections:** §"Approval, progress and verification records: Progress and resume & Task transitions" (L178–179), §"CLI and archive contracts: Approve and implement" (L192), §"CLI implementation recipes: approve and task" (L302)
  - **Acceptance IDs:** `GF3` (progress write preserves approval)
  - **Tests:** Enforces writer ownership (`--session`, `--generation`) and matching approved `--revision`; allows at most one `in_progress` task per change; rejects starting a task with unfinished `dependsOn` (`TASK_BLOCKED`, exit `3`); requires `--note` for `block` and `unblock`; idempotent replay of an already-satisfied transition for the same revision returns existing state (`exit 0`); cursor selects `in_progress` task first, else first unblocked `pending` task in declaration order.
  - **Done when:** All task state transitions (`start`, `done`, `block`, `unblock`), cursor selection rules, and idempotency checks pass.

- **`P2-T4`: Explicit Criterion Removal (`A5`) & `nextSteps` State Machine (`A6`)**
  - **Files:** `src/core/planner.ts`, `src/core/next-steps.ts`, `test/integration/a05-a06-removal-nextsteps.test.ts`
  - **Design Sections:** §"Explicit removal of an acceptance criterion" (`A5`, L600–618), §"Next steps in status JSON" (`A6`, L619–639), §"Developer outcomes, examples and security rules" (`A42`–`A44`, L1237–1246)
  - **Acceptance IDs:** `A5` (validation, Review diff, and approval legs), `A6` (Router & wire tests)
  - **Tests:** `A5` fixture with canonical requirement containing criteria `A` and `B` replaced by `A` alone: fails `validate` and `approve` (`exit 1`, `CRITERION_REMOVAL_UNDECLARED`) until `B` is restored or declared in `removedCriteria` with a non-blank reason; rejects fabricated IDs, duplicate IDs, or declarations on `add` (`CRITERION_REMOVAL_INVALID`). `A6` fixture verifying deterministic `nextSteps` ordering and exact `review_and_approve` / `resume_task` / `select_change` / `start_discovery` payloads with zero side effects across repeated reads.
  - **Done when:** `A5` and `A6` automated integration suites pass.

- **`P2-T5`: Finalize Router, Discovery, Draft, Task Breakdown, and Review Skills (`A42`–`A44`)**
  - **Files:** `skills/missionspec/SKILL.md`, `skills/missionspec-discovery/SKILL.md`, `skills/missionspec-draft/SKILL.md`, `skills/missionspec-task-breakdown/SKILL.md`, `skills/missionspec-review/SKILL.md`, `test/unit/skills-contract.test.ts`
  - **Design Sections:** §"Discovery behavior and capture" (L128–145), §"Implementing the eight skill entry points" (L268–291), §"Skill ownership and scope" (L370–405), §"Developer outcomes, examples and security rules" (`A42`–`A44`, L1237–1246)
  - **Acceptance IDs:** `A42`, `A43`, `A44`
  - **Tests:** Contract tests verifying frontmatter (`name`, `description`), exact CLI command invocations, prohibition on running `missionspec approve` from any skill, read-only Discovery defaults, `A42` first developer outcome section in Draft/Review, `A43` worked examples per ambiguous criterion, and `A44` pinned versioned security rule citations (flagging moving `"latest"` links in Review).
  - **Done when:** All first 5 `SKILL.md` files are complete, synced by host adapters, and verified by skill-contract tests.

---

### Phase 3: Third Increment (Worktree Writer Fencing, Claim/Takeover, Checks & Evidence, Archive & Journal Recovery, Pause/Resume, `diagnose`, Remaining Skills)
*Goal: Deliver single-worktree writer fencing (`A1`, `A7`, `A8`), `resume --claim` and `--takeover`, `check run` and `check attest` with ordered attempts (`A3`), `journeyRefs` (`A2`), `diagnose` (`A4`), `archive` and `archive recover` (`A11`, `A17`, `GF5`), `pause` / `resume` / `checkpoint reconcile` (`A9`), and finalize Implement, Archive, and Pause/Resume skills.*

- **`P3-T1`: Worktree Writer Fencing, First Claim (`implementationStarted`), Handoff Claim, and Takeover (`A1`, `A7`, `A8`, `A15`, `A37`)**
  - **Files:** `src/core/writer.ts`, `src/core/handoff-ref.ts`, `src/cli/commands/resume.ts`, `test/integration/a01-a07-a08-writer.test.ts`
  - **Design Sections:** §"Writer ownership and command contracts" (L529–546), §"Discovery permission boundary and acceptance: A1" (L578), §"Exact handoff reference and claim" (L686–706), §"One implementation writer for the worktree" (`A7`, L760–771), §"Durable implementation-started marker" (`A8`, L772–783), §"Named Pause and retrying a claim" (`A15`, L874–890), §"Look up and retain a worktree's grant receipts" (`A37`, L1168–1179)
  - **Acceptance IDs:** `A1`, `A7`, `A8`, `A15`, `A37`
  - **Tests:** Concurrent claim races between changes `A` and `B` (`WRITER_ACTIVE` exit `4`); stale generation fencing (`WRITER_STALE` exit `4`); `A8` crash injection before `implementationStarted` flush, between marker and writer grant, and after grant publication; missing `writer.json` after `implementationStarted` blocks new claims with `RECOVERY_REQUIRED`; `A15` lost claim response idempotent retry for same receiver vs rejection for different receiver; `A37` immutable grant receipt persistence in `<git-dir>/missionspec/grants/<generation>.json`.
  - **Done when:** Writer fencing, first-claim marker, handoff claim, takeover, and grant receipts pass all concurrency and fault-injection tests.

- **`P3-T2`: Two-Layer Git Snapshot, `missionspec pause`, and `checkpoint reconcile` (`A9`, `A12`, `A36`, `A40`, `A48`)**
  - **Files:** `src/core/git-observer.ts`, `src/core/pause-resume.ts`, `src/core/checkpoint-reconcile.ts`, `src/cli/commands/pause.ts`, `src/cli/commands/checkpoint.ts`, `test/integration/pause-reconcile.test.ts`
  - **Design Sections:** §"8. Pause and Resume" (L458–471), §"Pausing Discovery before a named change" (L502–515), §"Git index and working-file preservation" (L721–734), §"Developer reconciliation of paused work" (`A9`, L784–798), §"Reconcile a changed HEAD" (`A12`, L835–849), §"Pause and resume a named change in Draft or Review" (`A36`, L1155–1167), §"Safe retries for a planning Pause" (`A40`, L1207–1221), §"Safe retries before Discovery has a named change" (`A48`, L1291–1305)
  - **Acceptance IDs:** `A9`, `A12`, `A36`, `A40`, `A48`
  - **Tests:** Two-hunk fixture (hunk A staged, hunk B unstaged, tracked deletion, non-ignored untracked file) captured and verified before claim; staging hunk B after preview triggers `HANDOFF_INDEX_DRIFT` (`exit 4`); unstaged byte edit or untracked removal triggers `HANDOFF_WORKTREE_DRIFT` (`exit 4`); commit while paused triggers `HANDOFF_HEAD_DRIFT` (`exit 4`) and resolves via `checkpoint reconcile --accept-head-change` (`A12`); `A9` interactive reconciliation issues fresh `handoffRef` with `parentCheckpointId` and invalidates old ref; `A36`/`A40` Draft/Review planning checkpoints and `A48` unnamed Discovery topic checkpoints with idempotent receipts.
  - **Done when:** All Pause/Resume variants (Implement, Draft/Review planning, Discovery topics) and `checkpoint reconcile` pass unit and integration tests.

- **`P3-T3`: Ordered Check Attempts (`check run`), Manual Attestations (`check attest`), Journey Refs (`A2`), and `diagnose` (`A3`, `A4`, `GF4`)**
  - **Files:** `src/core/evidence.ts`, `src/cli/commands/check.ts`, `src/cli/commands/diagnose.ts`, `test/golden/tree-freshness.golden.test.ts`, `test/integration/a02-a03-a04-evidence.test.ts`
  - **Design Sections:** §"Reviewed checks and durable journey links" (`A2`, L547–561), §"Attempt order and evidence receipts" (`A3`, L562–573), §"Discovery permission boundary and acceptance" (`A4`, L574–587)
  - **Acceptance IDs:** `A2`, `A3`, `A4`, `GF4` (tree freshness)
  - **Tests:** `A3` controllable test runner where attempt 2 finishes (`failed`) before attempt 1 finishes (`passed`) → status reports `failed` from attempt 2 and blocks Archive; timeout and spawn error record `unavailable` (`exit 5`); interrupted check remains `pending` and never records `passed`; `GF4` metadata-only commit under `.missionspec/` preserves `treeDigest` and evidence freshness while application file commit marks evidence `stale`; `A2` durable `journeyRefs` preserved into canonical specs on Archive while plan-local `checkIds` are removed; `A4` `missionspec diagnose --json` preserves dirty worktree and returns `unavailable` (`exit 5`) without an adapter.
  - **Done when:** `check run`, `check attest`, `diagnose`, `A2`, `A3`, `A4`, and `GF4` pass all automated tests.

- **`P3-T4`: Archive Controller, Journaled Publication, Writer Release, and `archive recover` (`A5`, `A11`, `A17`, `GF5`)**
  - **Files:** `src/core/archive.ts`, `src/cli/commands/archive.ts`, `test/golden/archive-faults.golden.test.ts`, `test/integration/archive-and-recover.test.ts`
  - **Design Sections:** §"CLI implementation recipes: archive and archive recover" (L306), §"Command qualification and delivery order: Archive regression fixtures" (L316), §"Writer release during Archive" (`A11`, L823–834), §"Show Archive recovery in status" (`A17`, L906–917)
  - **Acceptance IDs:** `A5` (Archive completion leg), `A6` (archived status leg), `A11`, `A17`, `GF5` (Archive fault injection)
  - **Tests:** Add, replace, rename, and retire canonical requirements; `A5` removed criterion absent from canonical spec and retained with reason in `.missionspec/archive/<id>/`; `GF5` fault injection before/after canonical file replacement, after change directory move (`committed`), and after writer release (`writerReleased`); `archive recover rollback` (before `committed`, refusing rollback if a third-party edited a destination file) and `archive recover finish` (idempotent after `committed`, `A11`); `A17` status views showing `archiveRecovery` and change exactly once during interruption.
  - **Done when:** `archive` and `archive recover` pass all canonical merge, writer-release, and `GF5` fault-injection golden tests.

- **`P3-T5`: Finalize Implement, Archive, and Pause/Resume Skills + Automated E2E Journeys (`E2E-1`, `E2E-2`)**
  - **Files:** `skills/missionspec-implement/SKILL.md`, `skills/missionspec-archive/SKILL.md`, `skills/missionspec-pause-resume/SKILL.md`, `test/fixtures/existing-repo-notes/*`, `test/integration/e2e-setup-journey.test.ts`, `test/integration/e2e-existing-repo.test.ts`
  - **Design Sections:** §"First v1 end-to-end test: MissionSpec setup" (L324–351), §"Second end-to-end test: an existing repository" (L640–655)
  - **Acceptance IDs:** `E2E-1` (automated CLI harness), `E2E-2` (automated CLI harness)
  - **Tests:** End-to-end CLI execution of Journey 1 (`repeat-init` from bootstrap → discovery/draft → review criterion amendment & terminal approve → task 1 done → pause task 2 with staged/unstaged/deleted/untracked edits → fresh session resume → run check → archive) and Journey 2 (`list notes` / `count notes` existing repo adoption with zero changes to `count notes`).
  - **Done when:** All 8 skills are complete and both end-to-end journeys pass in automated integration tests.

---

### Phase 4: Recovery and Handoff Hardening (`A10`–`A65`, `H1`–`H12`, Desktop Adapter & Qualification Runbook)
*Goal: Implement and test all remaining cross-branch, reapproval, multi-step Git-edit recovery, desktop adapter/supervisor, and checkout-serialization scenarios (`A10`–`A65`), automate every scenario via multi-session/multi-worktree/fault-injected harnesses, and author the manual client qualification runbook for `H1`–`H12` and desktop lookup.*

- **`P4-T1`: Paused Edits Protection Across Changes & Git Branches (`A10`, `A13`) and Source Worktree/Checkout Binding (`A47`, `A49`, `A51`, `A52`, `A59`)**
  - **Files:** `src/core/writer.ts`, `src/core/pause-resume.ts`, `src/core/archive.ts`, `test/integration/a10-a13-a47-a59-checkout-bindings.test.ts`
  - **Design Sections:** §§ `A10` (L811), `A13` (L850), `A47` (L1276), `A49` (L1306), `A51` (L1342), `A52` (L1355), `A59` (L1489)
  - **Acceptance IDs:** `A10`, `A13`, `A47`, `A49`, `A51`, `A52`, `A59`
  - **Tests:** Switching from paused change `A` to `B` on the same branch (`A10`) or after switching to a branch where `A` is hidden (`A13`) blocks `B` with `PAUSED_EDITS_PRESENT` (`exit 4`) via `<git-dir>/missionspec/handoffs.json`; worktree-bound and checkout-bound retries in Draft/Review/Discovery (`A47`, `A51`: `PLANNING_WORKTREE_MISMATCH`, `PLANNING_CHECKOUT_MISMATCH`); Implement Resume checkout binding (`A52`: `HANDOFF_CHECKOUT_MISMATCH`); Archive source worktree (`A49`: `ARCHIVE_WORKTREE_MISMATCH`) and source checkout (`A59`: `ARCHIVE_CHECKOUT_MISMATCH`) enforcement.
  - **Done when:** All 7 cross-change, cross-worktree, and cross-branch binding scenarios pass automated tests.

- **`P4-T2`: Transaction Recovery & Multi-Step Git-Edit Consent (`A20`, `A21`, `A23`, `A24`, `A25`, `A28`, `A29`, `A32`, `A33`, `A50`, `A53`, `A56`, `A60`)**
  - **Files:** `src/core/recovery.ts`, `src/cli/commands/recover.ts`, `test/integration/a20-a33-a50-a60-recovery.test.ts`
  - **Design Sections:** §§ `A20` (L960), `A21` (L976), `A23` (L1006), `A24` (L1021), `A25` (L1036), `A28` (L1076), `A29` (L1086), `A32` (L1108), `A33` (L1118), `A50` (L1318), `A53` (L1367), `A56` (L1433), `A60` (L1499)
  - **Acceptance IDs:** `A20`, `A21`, `A23`, `A24`, `A25`, `A28`, `A29`, `A32`, `A33`, `A50`, `A53`, `A56`, `A60`
  - **Tests:** Fault injection at every journal phase boundary for handoff claim (`A20`), reapproval (`A21`), first claim (`A23`), Pause after checkpoint (`A24`) and at `prepared` with base64 checkpoint payload (`A28`), takeover (`A32`), and reconciliation (`A33`); live barrier polling (`A25`) and unrelated worktree lock contention (`A29`); developer staging additional Git edits during interrupted Pause (`A50`), second edit after first recovery consent (`A53`), staging during interrupted reconciliation (`A56`), and staging during interrupted reapproval (`A60`) via `missionspec recover <id> --transaction <uuid> --accept-git-edits`.
  - **Done when:** Every journal phase and multi-decision `--accept-git-edits` state transition is covered by deterministic fault-injection tests.

- **`P4-T3`: Plan Drift, Capture-Release, Restored-Revision Reapproval, and Pending Planning Pause Lifecycle (`A16`, `A35`, `A39`, `A45`, `A46`, `A54`, `A57`, `A61`)**
  - **Files:** `src/core/reapproval.ts`, `src/core/pause-resume.ts`, `test/integration/a16-a35-a39-a45-a46-a54-a57-a61.test.ts`
  - **Design Sections:** §§ `A16` (L891), `A35` (L1142), `A39` (L1194), `A45` (L1247), `A46` (L1261), `A54` (L1389), `A57` (L1455), `A61` (L1521)
  - **Acceptance IDs:** `A16`, `A35`, `A39`, `A45`, `A46`, `A54`, `A57`, `A61`
  - **Tests:** Normal sender Pause after plan drift (`R1` → `R2`) sets `requiresReapproval=true` and `observedDraftDigest` (`A46`); capture-and-release after plan drift and adapter loss (`pause --capture-release`, `A35`); reapproving `R2` (`A16`) vs restoring `R1` byte-for-byte and requiring explicit `approve <id> --revision <R1> --from-checkpoint <C>` before Implement (`A39`) or Archive (`A45`); pre-dispatch registration in `missionspec/pending-planning/<requestId>.json` (`A54`), `pause --retry`, `pause --ack`, `pause --dismiss` for stale unpublished saves (`A57`), and resolving pending planning saves after Archive (`archived_published` vs `archived_unpublished`, `A61`).
  - **Done when:** All reapproval, restored-revision, and pending/stale/archived planning pause tests pass.

- **`P4-T4`: Desktop Adapter Runtime, Checkout-Stopped Grants, and Archive/Git/Planning Serialization (`A18`, `A19`, `A22`, `A26`, `A27`, `A31`, `A38`, `A55`, `A58`, `A62`, `A63`, `A64`, `A65`)**
  - **Files:** `src/hosts/adapter-runtime.ts`, `src/cli/commands/adapter.ts`, `src/core/archive.ts`, `test/integration/a18-a65-adapter-and-races.test.ts`
  - **Design Sections:** §§ `A18` (L918), `A19` (L932), `A22` (L992), `A26` (L1050), `A27` (L1062), `A31` (L1096), `A38` (L1180), `A55` (L1413), `A58` (L1479), `A62` (L1531), `A63` (L1541), `A64` (L1555), `A65` (L1565)
  - **Acceptance IDs:** `A18`, `A19`, `A22`, `A26`, `A27`, `A31`, `A38`, `A55`, `A58`, `A62`, `A63`, `A64`, `A65`
  - **Tests:** Simulated multi-host/adapter harness testing: `A18` permission denial on `.missionspec/` and `.missionspec/.runtime/` (`WORKTREE_PERMISSION_DENIED`); `A22` pre-grant adapter denial challenge (`ADAPTER_NOT_READY`); `A27` mid-grant adapter loss blocking edits; `A31`/`A38` independent supervisor `shutdownProofId` verification; `A55` external branch switch during active grant stopping admission and setting `editState: "checkout_stopped"`; `A58` keeping stopped grant disabled after switching back to source branch (`WRITER_CHECKOUT_STOPPED`); `A62` recovering an interrupted claim after its writer transitions to `checkout_stopped`; `A63` crash window after closing admission before flushing `checkout_stopped`; `A26` two-CLI mixed-version compatibility suite; `A64` concurrent external `git switch` vs `missionspec archive` barrier tests ("Archive wins" & "Switch wins"); `A65` concurrent planning Pause vs `missionspec archive` barrier tests ("Pause wins" & "Archive wins").
  - **Done when:** All 13 adapter, mixed-version, checkout-stop, and barrier-race scenarios pass in automated simulation.

- **`P4-T5`: Six-Client Qualification Runbook & Evidence Capture Harness (`H1`–`H12`, `A30`, `A34`, Desktop Lookup)**
  - **Files:** `docs/clients.md`, `docs/qualification-runbook.md`, `scripts/verify-qualification-bundle.mjs`
  - **Design Sections:** §"Agent qualification and release tests" (L204–231), §"First v1 end-to-end test: Pass criteria for all six coding clients" (L336–351), §"Desktop acceptance in the setup journey" (L360–369), §"Directed six-client handoff qualification" (`H1`–`H12`, `A30`, L735–759), §"Round trip through all three desktop apps" (`A34`, L1130–1141)
  - **Acceptance IDs:** `H1`–`H12`, `A30`, `A34`, Desktop Lookup (`Before Archive`, `After Archive`)
  - **Tests:** Automated verifier script (`scripts/verify-qualification-bundle.mjs`) that validates captured transcripts, file manifests, `handoffRef` transitions, and Git diffs from manual client runs; step-by-step operator runbook for executing `E2E-1`, `E2E-2`, Desktop Lookup, `H1`–`H12` (`A30`), and `A34` across Copilot CLI, Codex CLI, Claude Code CLI, GitHub Copilot app, ChatGPT Desktop, and Claude Desktop.
  - **Done when:** Runbook and evidence verifier script are tested against synthetic evidence bundles and ready for live client execution.

---

### Phase 5: Release (`@msn-control/missionspec`, AI Review Gate, Compatibility Matrix)
*Goal: Qualify the required AI Review Gate on MissionSpec PRs, finalize Changesets & npm provenance publishing workflow, and publish the qualified compatibility matrix.*

- **`P5-T1`: Required AI Review Gate, `rg-starfleet-shared` Model Provisioning & Policy Enforcement**
  - **Files:** `.github/workflows/ai-code-review.yml`, `.github/review-policy/policy.json`, `scripts/ai-code-review.mjs`, `scripts/verify-ai-review-gate.mjs`, `scripts/verify-ai-review-gate.d.mts`, `test/unit/ai-review-gate.test.ts`, `test/unit/ai-review-astra-routing.test.ts`, `test/unit/ai-review-evidence.test.ts`
  - **Azure Target:** Subscription `sub-oneunified-liftoff` (`a9f1c4d5-fea2-4e3c-bedd-1f28d406a2bd`), Resource Group `rg-starfleet-shared` (`koreacentral`), AI Services accounts `aif-starfleet-review` (`koreacentral`) and `aif-starfleet-review-us` (`eastus`) with `disableLocalAuth: true`, model deployments `gpt-6-2-sol` (`gpt-6.2-sol` `2026-11-17`, `DataZoneStandard`, capacity `250`) and `gpt-6-3-astra` (`gpt-6.3-astra` `2026-12-11`, `DataZoneStandard`, capacity `250`), and keyless OIDC managed identity `id-starfleet-ai-review`.
  - **Astra 6.3 rollout:** Both accounts provisioned `gpt-6-3-astra` at capacity `250` and qualified the same model with successful Responses API smoke tests. Sol remains the low/medium primary; Astra 6.3 is the low/medium verifier and high-tier primary/verifier at high effort. Astra 6.2 remains deployed as the manual rollback option; it is never substituted silently when Astra 6.3 is selected and unavailable. Model quotas are distinct and capacity is shared only across deployments of the same model and SKU within a data zone.
  - **Design Sections:** §"Required AI code review" (L86–101), §"Agent qualification and release tests: Publication and AI review" (L224–226)
  - **Acceptance IDs:** AI code review qualification (clean diff, faulty diff, forged/stale artifact, provider failure fallback from `aif-starfleet-review` to `aif-starfleet-review-us`, high-risk path escalation to `gpt-6-3-astra` + accountable human, reviewer-rule modification escalation)
  - **Tests:** Unit and fixture tests verifying binding of review disposition to `(repository, prNumber, headSha, policyVersion)`, blocking on stale/missing/malformed/unavailable results, 3-round automated fix/review cap, qualified fallback routing (`koreacentral` → `eastus`), and mandatory human approval on high-risk paths (`.github/workflows/**`, `.github/review-policy/**`, `package.json` publish config). Paginate exact-head approval and dismissal comments; independently verify high/critical findings against their own file and reported line within the unchanged 120000-character cap. Missing finding evidence remains unavailable rather than refuted; protected policy `2026-12-21.8` sets the primary collection and prompt caps to 950000 and 980000 characters, respectively, including separators between file diffs in the collection cap. The generated `pnpm-lock.yaml` remains omitted from primary diff bodies. The r56 baseline of 899055 filtered characters fits with 50944 additional payload characters plus its separator; a 50945-character file is omitted rather than silently truncated.
  - **Done when:** `rg-starfleet-shared` review models and `id-starfleet-ai-review` are provisioned/qualified and the deterministic merge-gate verifier passes all positive, negative, forged-SHA, provider-fallback, and high-risk routing tests.

- **`P5-T2`: Changesets Release Workflow, npm Provenance, and Compatibility Matrix Publication**
  - **Files:** `.github/workflows/release.yml`, `README.md` (compatibility status update hook), `docs/clients.md`
  - **Design Sections:** §"Installation and project setup" (L24–47), §"Agent qualification and release tests: Publication and AI review" (L224–226)
  - **Acceptance IDs:** Release candidate packaging & provenance gate
  - **Tests:** Dry-run release workflow check (`npm publish --dry-run`), tarball file-list audit (`files` whitelist in `package.json` includes `dist/`, `bin/`, `schemas/`, `skills/`, `README.md`, `LICENSE`), and qualification gate check before moving the `latest` dist-tag.
  - **Done when:** Release workflow and package manifest pass `npm publish --dry-run` and tarball audit checks.

---

## 7. Acceptance Matrix (`A1`–`A65`, `H1`–`H12`, Golden Fixtures, End-to-End Journeys)

*Note: "Automated" means 100% verified in CI via Vitest integration/fault-injection/process-barrier tests. "Automated (Sim) + Manual (Live Client)" means the CLI/adapter state machine, file system, Git layers, and race boundaries are 100% automated in CI, and live desktop/CLI UI runs are additionally executed via the Phase 4 Qualification Runbook before advertising host support.*

| ID | Title / Scenario | Design Section | Phase | Task ID | Verification Mode |
|---|---|---|---|---|---|
| **GF1** | Digest stability under JSON key reorder and CRLF/LF normalization | Machine-readable outputs & design checks (L245) | Phase 2 | `P2-T1` | Automated |
| **GF2** | Digest changes on criterion, check `argv`, `removedCriteria`, or dependency edit | Machine-readable outputs & design checks (L245) | Phase 2 | `P2-T1` | Automated |
| **GF3** | Writing only `progress.json`, `approval.json`, `discovery.md`, or `checkpoint.json` keeps approval | Machine-readable outputs & design checks (L245) | Phase 2 | `P2-T1`, `P2-T3` | Automated |
| **GF4** | Metadata-only `.missionspec/` commit preserves evidence freshness; app tree edit marks evidence stale | Approval, progress & verification (L182); L245 | Phase 3 | `P3-T3` | Automated |
| **GF5** | Archive fault injection after each write (`finish` and eligible `rollback` vs third-party edit) | Machine-readable outputs & design checks (L245); L316 | Phase 3 | `P3-T4` | Automated |
| **E2E-1** | First v1 end-to-end test: MissionSpec setup (`repeat-init`) | First v1 end-to-end test (L324–351) | Phase 3 / 4 | `P3-T5`, `P4-T5` | Automated (CLI) + Manual (6 Clients) |
| **E2E-2** | Second v1 end-to-end test: Existing repository (`list notes` / `count notes`) | Second end-to-end test (L640–655) | Phase 3 / 4 | `P3-T5`, `P4-T5` | Automated (CLI) + Manual (6 Clients) |
| **DL-1** | Desktop spec lookup before and after Archive via `MISSIONSPEC.md` | Finding specs from desktop chats (L352–369) | Phase 1 / 4 | `P1-T4`, `P4-T5` | Automated (CLI) + Manual (3 Desktops) |
| **A1** | Writer fencing (`WRITER_ACTIVE`, `WRITER_STALE`, Pause/Resume generation increment, killed writer takeover) | Discovery permission boundary & acceptance (L578) | Phase 3 | `P3-T1` | Automated |
| **A2** | Durable `journeyRefs` links across Archive, rename, retirement, and standalone unchecked mode | Reviewed checks & durable journey links (L547, L580) | Phase 1 / 3 | `P1-T1`, `P3-T3` | Automated |
| **A3** | Ordered check attempts (attempt 2 fails before attempt 1 passes; timeout/unavailable; no silent fallback) | Attempt order & evidence receipts (L562, L582) | Phase 3 | `P3-T3` | Automated |
| **A4** | Approval boundary & read-only `diagnose` preserving dirty worktree | Discovery permission boundary & acceptance (L574, L584) | Phase 2 / 3 | `P2-T2`, `P3-T3` | Automated |
| **A5** | Explicit removal of an acceptance criterion (`removedCriteria` validation, Review diff, Archive) | Explicit removal of an acceptance criterion (L600–618) | Phase 2 / 3 | `P2-T4`, `P3-T4` | Automated |
| **A6** | Deterministic `nextSteps` in `status --json` across lifecycle states and 6 clients | Next steps in status JSON (L619–639) | Phase 2 / 3 | `P2-T4`, `P3-T4` | Automated (Sim) + Manual (6 Clients) |
| **A7** | Worktree writer race and isolation between changes A and B (same worktree vs separate worktrees) | One implementation writer for the worktree (L760–771) | Phase 3 | `P3-T1` | Automated |
| **A8** | Durable `implementationStarted` marker fault injection and missing `writer.json` detection | Durable implementation-started marker (L772–783) | Phase 3 | `P3-T1` | Automated |
| **A9** | Developer reconciliation of paused work (`checkpoint reconcile` after staging second hunk) | Developer reconciliation of paused work (L784–798) | Phase 3 | `P3-T2` | Automated |
| **A10** | Protect paused edits when switching from change A to change B (`PAUSED_EDITS_PRESENT`) | Protect paused edits when switching changes (L811–822) | Phase 4 | `P4-T1` | Automated |
| **A11** | Recover the Archive writer release (`archive recover finish` after crash between move and release) | Writer release during Archive (L823–834) | Phase 3 | `P3-T4` | Automated |
| **A12** | Reconcile a changed `HEAD` (`HANDOFF_HEAD_DRIFT` and `checkpoint reconcile --accept-head-change`) | Reconcile a changed HEAD (L835–849) | Phase 3 | `P3-T2` | Automated |
| **A13** | Protect paused edits across Git branches via `<git-dir>/missionspec/handoffs.json` | Paused edits across Git branches (L850–861) | Phase 4 | `P4-T1` | Automated |
| **A14** | Recover an interrupted `init` with a developer-edited skill file (`missionspec/init.json`) | Recover an interrupted init (L862–873) | Phase 1 | `P1-T4` | Automated |
| **A15** | Named Pause and retrying a claim after a lost claim response | Named Pause and retrying a claim (L874–890) | Phase 3 | `P3-T1` | Automated |
| **A16** | Resume after reapproval (`R1` → `R2` while paused, preserving Git layers and resetting tasks) | Resume after reapproval (L891–905) | Phase 4 | `P4-T3` | Automated |
| **A17** | Show Archive recovery in project and change `status --json` (`archiveRecovery`) | Show Archive recovery in status (L906–917) | Phase 3 | `P3-T4` | Automated |
| **A18** | Desktop worktree permissions (`WORKTREE_PERMISSION_DENIED` on denied metadata/runtime writes) | Desktop worktree permissions (L918–931) | Phase 4 | `P4-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A19** | Desktop writer shutdown qualification (`H6`–`H8`, drain/cancel child, `WRITER_SHUTDOWN_UNCONFIRMED`) | Desktop writer shutdown (L932–945) | Phase 4 | `P4-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A20** | Interrupted handoff claim recovery (`writer_published` before `reference_consumed`) | Interrupted handoff claim (L960–975) | Phase 4 | `P4-T2` | Automated |
| **A21** | Interrupted reapproval recovery (`reservation_replaced` before `approval_published`) | Interrupted reapproval (L976–991) | Phase 4 | `P4-T2` | Automated |
| **A22** | Check the desktop adapter before granting a writer (`A22a` Copilot, `A22b` ChatGPT, `A22c` Claude) | Check the desktop adapter before granting a writer (L992–1005) | Phase 4 | `P4-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A23** | First-claim recovery without a checkpoint (`marker_published` before `writer_published`) | First-claim recovery without a checkpoint (L1006–1020) | Phase 4 | `P4-T2` | Automated |
| **A24** | Recover an interrupted Pause (`checkpoint_published` / `reservation_recorded` before `writer_released`) | Recover an interrupted Pause (L1021–1035) | Phase 4 | `P4-T2` | Automated |
| **A25** | Wait for a live transaction (`transaction_running` / `wait_transaction` vs `interrupted`) | Wait for a live transaction (L1036–1049) | Phase 4 | `P4-T2` | Automated |
| **A26** | Mixed-version reads, writes, and recovery (`repositoryFormatVersion`, `transactionFormatVersion`) | Mixed-version reads, writes and recovery (L1050–1061) | Phase 1 / 4 | `P1-T1`, `P4-T4` | Automated |
| **A27** | Desktop adapter failure during an active grant (`A27a` Copilot, `A27b` ChatGPT, `A27c` Claude) | Desktop adapter failure during an active grant (L1062–1075) | Phase 4 | `P4-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A28** | Pause recovery before checkpoint publication (`phase: "prepared"`, `checkpointPayloadBase64`) | Pause recovery before checkpoint publication (L1076–1085) | Phase 4 | `P4-T2` | Automated |
| **A29** | Unrelated busy lock in `status --json` (`STATUS_SNAPSHOT_BUSY` exit 4 vs `wait_transaction`) | An unrelated busy lock in status JSON (L1086–1095) | Phase 1 / 4 | `P1-T3`, `P4-T2` | Automated |
| **A30** | Directed desktop-to-desktop handoff qualification (`H6`, `H8`, `H9`–`H12`) | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Manual (3 Desktops) + Automated Verifier |
| **A31** | Independent shutdown proof after adapter loss (`writerSafety`, `verify_writer_shutdown`, `shutdownProofId`) | Independent shutdown proof after adapter loss (L1096–1107) | Phase 4 | `P4-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A32** | Recover an interrupted takeover (`prepared`, `baseline_published`, `writer_published`) | Recover an interrupted takeover (L1108–1117) | Phase 4 | `P4-T2` | Automated |
| **A33** | Recover interrupted checkpoint reconciliation (`checkpoint_published` before `reservation_replaced`) | Recover interrupted checkpoint reconciliation (L1118–1129) | Phase 4 | `P4-T2` | Automated |
| **A34** | Continuous round trip through all three desktop apps (`Copilot → ChatGPT → Claude → Copilot`) | Round trip through all three desktop apps (L1130–1141) | Phase 4 | `P4-T5` | Manual (3 Desktops) + Automated Verifier |
| **A35** | Capture and release after plan drift and adapter loss (`pause --capture-release`) | Capture and release after plan drift and adapter loss (L1142–1154) | Phase 4 | `P4-T3` | Automated |
| **A36** | Pause and resume a named change in Draft or Review (`planning-checkpoint.json`, `draftDigest`) | Pause and resume a named change in Draft or Review (L1155–1167) | Phase 3 | `P3-T2` | Automated |
| **A37** | Look up and retain a worktree's grant receipts (`<git-dir>/missionspec/grants/<generation>.json`) | Look up and retain a worktree's grant receipts (L1168–1179) | Phase 3 | `P3-T1` | Automated |
| **A38** | Desktop shutdown qualification across the three desktop pairings | Desktop shutdown qualification (L1180–1193) | Phase 4 | `P4-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A39** | Reapproval when the original plan is restored (`approve --revision <R1> --from-checkpoint <C>`) | Reapproval when the original plan is restored (L1194–1206) | Phase 4 | `P4-T3` | Automated |
| **A40** | Safe retries for a planning Pause (idempotent `requestId` receipts in `planning-checkpoint.json`) | Safe retries for a planning Pause (L1207–1221) | Phase 3 | `P3-T2` | Automated |
| **A41** | Canonical lookup from a fresh session (`spec list`, `spec show <capability\|R-id\|AC-id>`) | Canonical lookup from a fresh session (L1222–1236) | Phase 1 | `P1-T5` | Automated |
| **A42** | Draft prioritizes the first developer outcome (`proposal.md` structure & Task Breakdown slice) | Developer outcomes, examples and security rules (L1237–1240) | Phase 2 | `P2-T5` | Automated (Contract + Fixture) |
| **A43** | Discovery and Review resolve ambiguity by worked example (staged vs unstaged hunk example) | Developer outcomes, examples and security rules (L1241–1242) | Phase 2 | `P2-T5` | Automated (Contract + Fixture) |
| **A44** | Draft links security criteria to versioned rules (Review flags moving `"latest"` links) | Developer outcomes, examples and security rules (L1243–1246) | Phase 2 | `P2-T5` | Automated (Contract + Fixture) |
| **A45** | Archive blocked until reapproval after original plan is restored (`requiresReapproval: true`) | Archive after the original plan is restored (L1247–1260) | Phase 4 | `P4-T3` | Automated |
| **A46** | Reapproval restriction set on a normal sender Pause after plan drift (`observedDraftDigest`) | Reapproval on a normal Pause after plan drift (L1261–1275) | Phase 4 | `P4-T3` | Automated |
| **A47** | Worktree-bound retries in Draft and Review (`PLANNING_WORKTREE_MISMATCH`) | Worktree-bound retries in Draft and Review (L1276–1290) | Phase 4 | `P4-T1` | Automated |
| **A48** | Safe retries before Discovery has a named change (`pause --discovery` / `--topic <id>`) | Safe retries before Discovery has a named change (L1291–1305) | Phase 3 | `P3-T2` | Automated |
| **A49** | Archive a started change only in its source worktree (`ARCHIVE_WORKTREE_MISMATCH`) | Archive a started change in its source worktree (L1306–1317) | Phase 4 | `P4-T1` | Automated |
| **A50** | Recover Pause after a developer stages more work (`recover --accept-git-edits`) | Recover Pause after a developer stages more work (L1318–1341) | Phase 4 | `P4-T2` | Automated |
| **A51** | Bind a planning save to its original checkout (`PLANNING_CHECKOUT_MISMATCH`) | Bind a planning save to its original checkout (L1342–1354) | Phase 4 | `P4-T1` | Automated |
| **A52** | Bind Implement Resume to its source checkout (`HANDOFF_CHECKOUT_MISMATCH`) | Bind Implement Resume to its source checkout (L1355–1366) | Phase 4 | `P4-T1` | Automated |
| **A53** | Confirm a second edit during Pause recovery (numbered decisions `C → D → E`) | Confirm another edit during Pause recovery (L1367–1388) | Phase 4 | `P4-T2` | Automated |
| **A54** | Find a pending planning Pause in a fresh desktop (`pending-planning/<requestId>.json`, `--retry`, `--ack`) | Find a pending planning Pause in a fresh desktop (L1389–1412) | Phase 4 | `P4-T3` | Automated |
| **A55** | Bind an active writer to its checkout (`WRITER_CHECKOUT_MISMATCH` on external branch switch) | Bind an active writer to its checkout (L1413–1432) | Phase 4 | `P4-T4` | Automated |
| **A56** | Recover staging during checkpoint reconciliation (`review_reconcile_git_edits`) | Recover staging during checkpoint reconciliation (L1433–1454) | Phase 4 | `P4-T2` | Automated |
| **A57** | Resolve pending and stale planning Pauses (`stale_unpublished`, `pause --dismiss`) | Resolve pending and stale planning Pauses (L1455–1478) | Phase 4 | `P4-T3` | Automated |
| **A58** | Keep a stopped grant disabled on return to source checkout (`editState: "checkout_stopped"`) | Keep a stopped grant disabled on return (L1479–1488) | Phase 4 | `P4-T4` | Automated |
| **A59** | Archive a paused change from its source checkout (`ARCHIVE_CHECKOUT_MISMATCH`) | Archive a paused change from its checkout (L1489–1498) | Phase 4 | `P4-T1` | Automated |
| **A60** | Preserve later staging during interrupted reapproval (`review_reapproval_git_edits`) | Preserve later staging during reapproval (L1499–1520) | Phase 4 | `P4-T2` | Automated |
| **A61** | Resolve a planning Pause after Archive (`archived_published` vs `archived_unpublished`) | Resolve a planning Pause after Archive (L1521–1530) | Phase 4 | `P4-T3` | Automated |
| **A62** | Recover a claim after its published writer transitions to `checkout_stopped` | Recover a claim after its writer stops (L1531–1540) | Phase 4 | `P4-T4` | Automated |
| **A63** | Adapter loss before `checkout_stopped` is flushed to disk | Adapter loss before the stop is saved (L1541–1554) | Phase 4 | `P4-T4` | Automated (Sim) + Manual (3 Desktops) |
| **A64** | Serialize Archive with an external `git switch` ("Archive wins" & "Switch wins") | Serialize Archive with a Git branch switch (L1555–1564) | Phase 4 | `P4-T4` | Automated |
| **A65** | Serialize a planning Pause with Archive ("Pause wins" & "Archive wins") | Serialize a planning Pause with Archive (L1565–1575) | Phase 4 | `P4-T4` | Automated |
| **H1** | Handoff: GitHub Copilot CLI → GitHub Copilot app (including live child drain/cancel) | Directed six-client handoff (L735); First live shutdown test (L799) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H2** | Handoff: GitHub Copilot CLI → ChatGPT Desktop | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H3** | Handoff: GitHub Copilot CLI → Claude Desktop | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H4** | Handoff: Codex CLI → Claude Code (CLI) | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H5** | Handoff: Claude Code (CLI) → GitHub Copilot CLI | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H6** | Handoff: GitHub Copilot app → ChatGPT Desktop (with index drift control & A19 shutdown) | Directed six-client handoff (L735); Desktop writer shutdown (L932) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H7** | Handoff: ChatGPT Desktop → Codex CLI (with crash/takeover control & A19 shutdown) | Directed six-client handoff (L735); Desktop writer shutdown (L932) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H8** | Handoff: Claude Desktop → GitHub Copilot app (with background shell control & A19 shutdown) | Directed six-client handoff (L735); Desktop writer shutdown (L932) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H9** | Handoff: GitHub Copilot app → Claude Desktop | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H10** | Handoff: ChatGPT Desktop → GitHub Copilot app | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H11** | Handoff: ChatGPT Desktop → Claude Desktop | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |
| **H12** | Handoff: Claude Desktop → ChatGPT Desktop | Directed six-client handoff qualification (L735–759) | Phase 4 | `P4-T5` | Automated (Sim) + Manual (Live Clients) |

---

## 8. Test Strategy & Risks with Mitigations

### 8.1 Test Strategy
1. **Four Test Layers:**
   - **Unit (`test/unit/`):** Strict JSON duplicate-key scanner, RFC 8785 JCS serializer against official test vectors, schema validators, DAG cycle detection, path/symlink guards, lock hierarchy checks, and `nextSteps` pure state machine.
   - **Golden (`test/golden/`):** Byte-for-byte digest invariance/sensitivity (`GF1`–`GF3`), Git tree-digest evidence freshness (`GF4`), and Archive crash-point state trees (`GF5`).
   - **Integration & Fault-Injection (`test/integration/`):** Real temporary Git repositories and linked `git worktree` checkouts executing `A1`–`A65`. A test-only `FaultInjector` intercepts named journal boundaries (`before_marker_flush`, `after_marker_flush`, `after_writer_published`, `after_checkpoint_published`, `after_reservation_replaced`, `after_archive_committed`, `before_checkout_stopped_flush`, etc.) to either throw a simulated process crash or pause on an async barrier for concurrent-process tests (`A25`, `A29`, `A64`, `A65`).
   - **Packaging & Live Client Qualification (`scripts/pack-smoke.mjs` & `docs/qualification-runbook.md`):** Automated tarball installation smoke test in CI on every push across `{macOS, Linux, Windows} × {Node 22, Node 24}`, plus a reproducible runbook and transcript/manifest verifier for the 6 client surfaces (`H1`–`H12`, `A30`, `A34`, `DL-1`).
2. **Cross-Platform Determinism:**
   - All Git invocations use `execFile('git', [..., '-z'])` and parse NUL-delimited buffers.
   - All paths inside MissionSpec records and outputs are normalized to POSIX forward slashes (`/`).
   - Object keys and array outputs (`validate` findings, `spec list`, `status` changes) are explicitly sorted before output so JSON responses match byte-for-byte across macOS, Linux, and Windows.

### 8.2 Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Windows file locking & atomic rename semantics (`EPERM` / `EACCES` when target is open)** | High — Windows `fs.rename` can transiently fail if antivirus or a reader holds a handle, and advisory `flock` differs from POSIX. | Use atomic lockfiles created with `O_CREAT \| O_EXCL` (`wx` flag) containing holder PID/UUID + OS-level exclusive file handles for `A29` liveness probing, and wrap same-volume atomic renames on Windows with a bounded exponential-backoff retry on `EPERM`/`EACCES` while holding the MissionSpec exclusive lock. |
| **Git index stat-cache refreshes causing false `HANDOFF_INDEX_DRIFT` (`A9`)** | High — `git status` or editor reads can refresh mtime/ctime fields in `.git/index` without changing staged content. | Never hash the raw `.git/index` file bytes. Instead, parse semantic index entries via `git ls-files -z --stage` (recording stage number, mode, OID, and path) plus `git status -z --porcelain=v2` for intent-to-add (`i/N`) and unmerged states, as specified in §"Git index and working-file preservation" (L725). |
| **External `git switch` racing with `missionspec archive` (`A64`)** | Medium — A MissionSpec-only lock file is ignored by external `git` processes. | Acquire Git's native `<git-worktree-admin-dir>/index.lock` (`O_CREAT \| O_EXCL`) during Archive's sub-millisecond final checkout check, canonical file replacement, and directory move window (`D8`), ensuring true mutual exclusion with external `git switch` / `git checkout` commands. |
| **macOS `/var` → `/private/var` symlink differences breaking worktree identity** | Medium — Temporary test repos on macOS live under `/var/folders/...` which resolves to `/private/var/folders/...` in Git. | Always canonicalize `worktreeRoot` and `gitAdminDir` with `fs.realpathSync.native` at resolution time in `root-resolver.ts`. |
| **Desktop host hook surface differences across Copilot, ChatGPT, and Claude builds** | Medium — Desktop apps evolve their hook schemas independently. | Isolate host-specific hook wiring inside `src/hosts/{copilot,codex,claude}.ts` delegating to one shared CLI entrypoint (`missionspec adapter ...`), and keep client qualification statuses marked `"pending qualification"` in `README.md` until live build evidence is recorded. |

---

## 9. README Outline & Image Concepts

### 9.1 README Structure (11 Required Sections in Order)
1. **Hero Image & Tagline:** Centered `<picture>` element switching between `assets/missionspec-hero-dark.png` and `assets/missionspec-hero-light.png` (`width="760"`), linked to the repository, followed by the selected one-line tagline:
   - *Option A (Recommended):* *"Agree on behavior, approve the exact revision, and keep verification honest—inside your Git repository."*
   - *Option B:* *"Spec-driven development for coding agents, with cryptographic plan approval and fenced worktree handoffs."*
   - *Option C:* *"From discovery to archived spec: one approved revision, one fenced writer, and honest project checks."*
2. **Badges:** GitHub Actions CI status, npm version (`@msn-control/missionspec`), Node.js support (`>=22`), and License.
3. **Philosophy (Four-Line Block):**
   - **Agree before you build** — separate user-observable requirements and acceptance criteria from implementation code.
   - **Approve the exact revision** — cryptographically hash the normalized plan (`RFC 8785` + `SHA-256`) and approve it in your own terminal.
   - **The repository is the memory** — store specs, dependency-linked tasks, and two-layer Git checkpoints in `.missionspec/` so any fresh session or client can resume without chat history.
   - **Evidence stays honest** — bind every check attempt to the approved revision and tested Git tree; missing checks stay missing and failed checks stay failed.
4. **See It in Action:** A realistic, copy-accurate transcript showing:
   - Plain-language request (`"Make repeat-init preserve locally edited skills and report conflicts"`) → **Discovery** → **Draft** (`R-…`, `AC-…`, `T-…`) → **Review** displaying `sha256` revision digest → Developer running `missionspec approve repeat-init --revision <sha256>` in their terminal → `"Implement"` in a fresh session claiming `generation 1` → `missionspec check run` recording passing attempt → **Archive** merging into `.missionspec/specs/installer.json`.
5. **What the Records Look Like:** Clean tree view of `.missionspec/` (`config.json`, `managed-skills.json`, `specs/`, `changes/<id>/`, `archive/<id>/`) paired with a concise `requirements.json` + `tasks.json` snippet showing stable `R-`, `AC-`, `T-` IDs and a local `argv` check.
6. **Quick Start:**
   - Interactive: `npm install -g @msn-control/missionspec@latest` → `cd your-project` → `missionspec init` → open coding agent.
   - Non-interactive / CI: `missionspec init --agents copilot,codex,claude --yes` and `missionspec skills refresh --yes`.
7. **How It Works:** Centered `<picture>` element for `assets/missionspec-lifecycle-{light,dark}.png` (`width="760"`) followed by a crisp one-sentence summary of each of the eight skills (`missionspec`, `missionspec-discovery`, `missionspec-draft`, `missionspec-task-breakdown`, `missionspec-review`, `missionspec-implement`, `missionspec-archive`, `missionspec-pause-resume`).
8. **Supported Clients:** Six-row table covering **GitHub Copilot CLI**, **Codex CLI**, **Claude Code (CLI)**, **GitHub Copilot app**, **ChatGPT Desktop**, and **Claude Desktop** with Installer Family (`copilot`, `codex`, `claude`), Skill Path (`.github/skills`, `.agents/skills`, `.claude/skills`), Modes (Local Coding / Read-Only Spec Lookup via `MISSIONSPEC.md`), and Qualification Status (`Pending qualification` until live release evidence is recorded).
9. **CLI at a Glance:** Core command reference table (`init`, `skills refresh`, `change new`, `status`, `validate`, `spec list/show`, `approve`, `task`, `check run/attest`, `pause`, `resume`, `checkpoint reconcile`, `archive`, `recover`, `diagnose`), the `--json` envelope schema (`{schemaVersion, command, ok, data, errors}`), and the `0`–`5` exit-code table, linking to `docs/cli.md`.
10. **Why MissionSpec:** Factual, respectful comparison with **OpenSpec** (lightweight spec workflow & canonical spec merging) and **Spec Kit** (structured clarification, checklists, and task generation), explaining what MissionSpec adds (cryptographic revision approval in the developer's terminal, generation-fenced worktree writers, two-layer Git handoff across CLI/desktop clients, and attempt-ordered verification) and how it connects to **Liftoff** and **Mission Context** later without requiring either in v1.
11. **Docs, Contributing, Acknowledgements & License:** Links to `docs/{getting-started,concepts,cli,skills,clients}.md`, `CONTRIBUTING.md`, `SECURITY.md`, explicit acknowledgements of [OpenSpec](https://github.com/Fission-AI/OpenSpec), [Spec Kit](https://github.com/github/spec-kit), [Matt Pocock's workflow skills](https://github.com/mattpocock/skills), and [pstack](https://github.com/cursor/plugins/tree/main/pstack), and license notice.

### 9.2 Image Concepts (Section 7)

#### Two Visual Directions for the Hero Banner (`assets/missionspec-hero-{light,dark}.png`, 1280×400 @ 2×)
- **Direction 1: "Orbital Telemetry Trajectory" (Alternative)**
  - *Layout & Composition:* Generous margins on a flat technical grid background (subtle hairlines). Upper-left/center displays the geometric **MissionSpec** wordmark in Inter SemiBold and the one-line tagline. Across the lower half runs a crisp, gently arced mission-trajectory flight path connecting five precision nodes left-to-right: **1. Discover** → **2. Draft** → **3. Review** → **4. Implement** → **5. Archive**, with a subtle parallel track below showing **Router · Pause & Resume (`gen 1 → gen 2`)**.
  - *Focal Point (The Approval Seal):* Waypoint 3 (**Review**) is rendered as an octagonal cryptographic gate badge in emerald accent (`#0F766E` light / `#34D399` dark) displaying a lock icon and monospace pill `sha256:3f9a8c… [APPROVED]`.
- **Direction 2: "Split Blueprint & Terminal Gate" (Selected)**
  - *Layout & Composition:* Clean flat technical composition (`1280×400` @ 2×) with generous whitespace, the **MissionSpec** wordmark, and tagline (*"Agree on behavior, approve the exact revision, and keep verification honest—inside your Git repository."*). A structured schematic connects left-to-right through the five lifecycle waypoints (**Discover · Draft · Review · Implement · Archive**): on the left, a blueprint spec card (`.missionspec/changes/repeat-init/` with `R-` / `AC-` / `T-` IDs) feeds into the central **Review** terminal approval seal (`missionspec approve --revision sha256:3f9a… [APPROVED]`), which gates the **Implement** (`writer gen 1`) and **Archive** (`.missionspec/specs/`) waypoints on the right.
  - *Palette & Contrast (WCAG >= 4.5:1):*
    - Light theme: Warm off-white background (`#FAF8F5`), deep ink text (`#111827`, contrast `16.4:1`), slate blueprint lines (`#334155`), emerald approval seal (`#047857` fill with `#FFFFFF` text, contrast `5.4:1`).
    - Dark theme: Near-black carbon background (`#0B0F17`), warm off-white text (`#F3F4F6`, contrast `16.8:1`), steel blueprint lines (`#94A3B8`), vibrant emerald approval seal (`#064E3B` fill / `#10B981` stroke with `#ECFDF5` text, contrast `10.2:1`).

#### Lifecycle Diagram (`assets/missionspec-lifecycle-{light,dark}.png`)
- Restyled from `docs/design/media/developer-workflow.png` using the exact same typography (`Inter` + `JetBrains Mono` in `assets/fonts/`), light/dark color tokens, and emerald approval gate style as the Hero banner.
- Left primary column shows **Direct MissionSpec setup** leading into **1. Router**, **2. Discovery**, **3. Draft**, **4. Task Breakdown**, **5. Review** (highlighted with the terminal approval gate), **6. Implement**, and **7. Archive**, plus the bottom **8. Pause and Resume → Resume through Router** bar.
- Right column renders the optional **Liftoff project setup**, **Liftoff diagnosis**, **Assigned runner (Local project check or Liftoff workflow)**, and **Mission Context · later** boxes with dashed borders and a `"Standalone in v1 · Optional integration"` legend so readers immediately see what ships standalone vs. future extension points.
