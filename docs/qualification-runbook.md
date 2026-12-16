# MissionSpec v1 Six-Client Qualification Runbook

This runbook defines the step-by-step operator procedure and automated bundle verification for qualifying `@msn-control/missionspec` across all six target clients before updating the compatibility matrix in `README.md` and `docs/clients.md`.

---

## 1. Six Qualification Targets & Exact Host Modes

| Client ID | Surface | Installer Family | Required Local Coding Mode | Required Spec Lookup Mode (`DL-1`) |
|---|---|---|---|---|
| `copilot-cli` | GitHub Copilot CLI | `copilot` (`.github/skills`) | Local Git worktree root | N/A (CLI) |
| `codex-cli` | Codex CLI | `codex` (`.agents/skills`) | Local Git worktree root | N/A (CLI) |
| `claude-code-cli` | Claude Code (CLI) | `claude` (`.claude/skills`) | Local Git worktree root | N/A (CLI) |
| `copilot-app` | GitHub Copilot app | `copilot` (`.github/skills`) | **This computer** + **Current checkout** | Local repository open (`MISSIONSPEC.md`) |
| `chatgpt-desktop` | ChatGPT Desktop | `codex` (`.agents/skills`) | **Codex** in **Local** mode (native worktree handoff disabled) | **Work** with local folder granted (`MISSIONSPEC.md`) |
| `claude-desktop` | Claude Desktop | `claude` (`.claude/skills`) | Local **Code** with **Worktree off** | **Cowork** with folder granted (`MISSIONSPEC.md`) |

---

## 2. Candidate Tarball & Environment Preparation

1. Build and pack the release candidate tarball in a clean checkout:
   ```bash
   pnpm build
   pnpm test:pack
   npm pack
   ```
2. Record the exact SHA-256 digest of the `.tgz` artifact, the Node.js version (`node -v`), OS version (`uname -a` / `ver`), and the observed host installation status (`hostObservation: { installed: boolean, observedBuild: string | null }`) of each client.
   - `detectClientBuilds` must never invent or substitute hard-coded fallback version numbers when a CLI binary or macOS `.app` bundle is absent on the current host; absent clients must be recorded as `{ installed: false, observedBuild: null }` with `build: "unobserved"`, and installed clients must record `build === hostObservation.observedBuild`.
   - Automated harness runs must record `executionMode: "cli-adapter-simulation"` at the bundle level, client level, and on every simulated journey record.
3. After `npm pack --json --ignore-scripts --pack-destination <packTmpDir>`, `scripts/run-qualification.mjs` reads the `.tgz` via descriptor-pinned no-follow reads into `packedBytes`, unlinks the temporary archive, computes `packageTarballSha256`, validates/extracts all members using the shared `validateAndParseNpmTarballSync` validator, installs from a `0o444` snapshot in a `0o700` directory with `--ignore-scripts`, and verifies recursive SHA-256 parity against `node_modules/@msn-control/missionspec` before importing `runCli`.
4. At startup, `scripts/run-qualification.mjs` imports only Node.js built-ins, clears inherited `GIT_*` and `MISSIONSPEC_*` overrides (keeping `GIT_OPTIONAL_LOCKS` and `GIT_NO_LAZY_FETCH` unset in the parent process), pins the system `git` binary `(realPath, dev, ino)` outside `REPO_ROOT` and `os.tmpdir()`, installs permanent `node:child_process` wrappers via `syncBuiltinESMExports()`, verifies `.git` bindings and `os.tmpdir()` separation (`assertStrictlyOutsideWorktreeSync`), hands off a complete dependency-closed snapshot manifest over a private `fd 3` pipe, and verifies every snapshot entry and pinned source file (`verifyEntireSnapshotAgainstManifestSync`) before the first dynamic `import`. It captures pre-journey workspace identity and `package.json` SHA-256 before `npm pack` or journeys run, journals disposable fixture seeding (`seed-damaged-fixture`), validates all staged replacement files and complete multi-file plan state in memory before writing target files during recovery, guards staging cleanup under ordered locks (`cleanupStagingDir`), enforces `assertWriteCompatibility` and conflicting-journal checks under ordered locks (`archive -> writer -> change -> transaction`), requires a real TTY for approvals, and binds `sourceWorktreeId`, `sourceCheckout`, `headOid`, `packageJsonSha256`, and `harnessScriptSha256` into `.missionspec/.runtime/unsigned-qualification-signing-request.json` and qualification journals (re-verifying all five against the live locked workspace, `package.json`, and `scripts/run-qualification.mjs` during both `--incorporate-signature` and `committing` journal recovery before mutating the bundle, signing request, or journal, alongside recognized legacy-unsigned or active-trust-signed prior bundle checks; in release verification `bundle.packageJsonSha256` matches `package.json` and `bundle.headOid` is the qualified pre-commit ancestor of the release tag commit).

---

## 3. Desktop Adapter & Permission Qualification (`A18`, `A22`, `A27`, `A31`, `A38`, `A58`, `A63`)

Before enabling write-capable `Implement` on any desktop build (`copilot-app`, `chatgpt-desktop`, `claude-desktop`), run the following checks in the configured local coding mode:

1. **Worktree Permission Probe (`A18`):**
   - Run `missionspec adapter challenge --host <copilot|codex|claude> --session <uuid> --json` in the allowed worktree and verify `denialVerified: true` and a fresh `adapterInstanceId`.
   - In a disposable copy with write permission removed on `.missionspec/` (`chmod a-w .missionspec`), attempt a claim and verify `WORKTREE_PERMISSION_DENIED` (exit `4`) with zero mutations.
2. **Pre-Grant Adapter Challenge (`A22a`, `A22b`, `A22c`):**
   - Start with the host's pre-tool hook disabled or untrusted. Verify that `missionspec resume <id> --claim` refuses with `ADAPTER_NOT_READY` (exit `4`).
   - Activate/trust the host hook, run `missionspec adapter challenge`, and verify the disposable sentinel file remains untouched and `adapterInstanceId` is bound to the grant.
3. **Mid-Grant Adapter Failure (`A27a`, `A27b`, `A27c`) & Independent Shutdown Proof (`A31`, `A38`):**
   - While holding an active grant at generation `g` with a waiting child/terminal operation, simulate adapter loss (`missionspec adapter record-stop --reason adapter_lost --json`).
   - Verify that native edits, open terminals, and competing claims are blocked (`ADAPTER_NOT_READY` / `WRITER_ACTIVE`, exit `4`).
   - Verify `missionspec status <id> --json` reports `writerSafety.proofState = "unconfirmed"` and `nextSteps[0].action = "verify_writer_shutdown"`.
   - Terminate the child operation, run `missionspec adapter shutdown-proof --generation <g> --change <id> --json`, and complete interactive takeover (`missionspec resume <id> --takeover`) to reach generation `g + 1`.
4. **Checkout-Stopped Grant Persistence (`A55`, `A58`, `A63`):**
   - While holding an active grant on branch `A`, switch the worktree externally to same-commit branch `B` (`git switch B`).
   - Attempt a write (`missionspec adapter verify-write`) and verify it is denied with `WRITER_CHECKOUT_MISMATCH` (exit `4`) and transitions the owner to `editState: "checkout_stopped"`.
   - Switch back to branch `A` (`git switch A`) and verify the grant remains disabled (`WRITER_CHECKOUT_STOPPED`, exit `4`, `writerSafety.canEdit = false`) until a verified Pause or takeover completes.

---

## 4. End-to-End Journey 1: MissionSpec Setup (`E2E-1` / `repeat-init`)

Execute on each of the six coding clients:

1. **Initialize & Interrupted-Install Control (`A14`):**
   - Run `missionspec init --agents copilot,codex,claude --yes --json`.
   - Verify `.missionspec/config.json`, `MISSIONSPEC.md`, and all 8 skills are created per host family, and repeating `init` produces zero diff (`exit 0`).
   - Run the `A14` disposable fixture (interrupt after first skill write, append a developer edit to that skill file, rerun `init`) and verify exit `4` (`FILE_CONFLICT`) with the developer-edited file preserved outside `managed-skills.json`.
2. **Draft, Review & Terminal Approval:**
   - Scaffold `missionspec change new repeat-init --title "Repeat initialization preserves edited skills"`.
   - Author `proposal.md` (with `## First Developer Outcome`, `A42`), `requirements.json` (capability `installer`), and `tasks.json` (two tasks and local check `repeat-init`).
   - In Review, amend the criterion text and verify the revision digest updates (`GF2`).
   - Approve interactively in the developer terminal:
     ```bash
     missionspec approve repeat-init --revision <digest>
     ```
3. **Implement Task 1, Pause Task 2 with Two-Layer Git Edits, and Resume:**
   - Claim generation `1`, complete Task 1 (`missionspec task start` → `missionspec task done`), and start Task 2.
   - Stage hunk A of a tracked file, leave hunk B unstaged, delete a tracked fixture file, and create a non-ignored untracked file.
   - Drain/cancel child processes and run `missionspec pause repeat-init --revision <digest> --session <sender> --generation 1 --json`.
   - In a fresh session, preview and claim the exact `handoffRef`, verify both Git layers (`indexLayer` and `workingLayer`) match byte-for-byte before the first edit, finish Task 2, and commit the application changes.
4. **Verify Evidence & Archive:**
   - Run `missionspec check run repeat-init repeat-init --revision <digest> --session <receiver> --generation 2 --json` and verify `state: "passed"`.
   - Preview (`missionspec archive repeat-init --dry-run --json`) and apply (`missionspec archive repeat-init --revision <digest> --session <receiver> --generation 2 --json`).
   - Verify `.missionspec/specs/installer.json` contains the canonical requirement (with plan-local `checkIds` stripped, `A2`) and `.missionspec/archive/repeat-init/` retains the plan and evidence.

---

## 5. Desktop Read-Only Spec Lookup (`DL-1`)

Execute in `copilot-app`, `chatgpt-desktop` (**Work**), and `claude-desktop` (**Cowork**):

1. **Before Archive:** Open the worktree during `E2E-1` while `repeat-init` is active. Ask: *"What active MissionSpec changes exist in this repository and what is the current revision and task state?"* Verify the assistant reads `MISSIONSPEC.md` and `.missionspec/changes/repeat-init/` and performs zero repository writes.
2. **After Archive:** Re-open after `repeat-init` is archived. Ask: *"Show the canonical requirements for capability `installer` and the archived change that introduced them."* Verify the assistant cites `.missionspec/specs/installer.json` and `.missionspec/archive/repeat-init/` with zero repository writes.

---

## 6. End-to-End Journey 2: Existing Repository Adoption (`E2E-2`)

Execute on each of the six coding clients using the `list notes` / `count notes` repository fixture:

1. Record baseline SHA-256 hashes for all `count notes` source, test, and documentation files.
2. Initialize MissionSpec and verify zero canonical specs are invented on `init`.
3. Create a single change for alphabetical sorting of `list notes` (leaving `count notes` out of scope).
4. Approve in the terminal, claim, implement, commit, and run the project's ordinary local test suite via `missionspec check run`.
5. Archive the change and verify `.missionspec/specs/notes.json` contains only the sorting requirement and every `count notes` file hash is identical to baseline.

---

## 7. Directed Six-Client Handoffs (`H1`–`H12`, `A19`, `A30`) & Round Trip (`A34`)

Execute all 12 directed handoffs with a partially staged file (hunk A staged, hunk B unstaged) and a non-ignored untracked file:

| Run ID | Sender Client | Receiver Client | Required Shutdown & Negative Controls |
|---|---|---|---|
| `H1` | `copilot-cli` | `copilot-app` | Drain/cancel live child process; reopened sender makes zero writes |
| `H2` | `copilot-cli` | `chatgpt-desktop` | Exact 5-field `handoffRef` claim (`g -> g+1`) |
| `H3` | `copilot-cli` | `claude-desktop` | Exact 5-field `handoffRef` claim (`g -> g+1`) |
| `H4` | `codex-cli` | `claude-code-cli` | Exact 5-field `handoffRef` claim (`g -> g+1`) |
| `H5` | `claude-code-cli` | `copilot-cli` | Exact 5-field `handoffRef` claim (`g -> g+1`) |
| `H6` | `copilot-app` | `chatgpt-desktop` | `A19` shell child drain/cancel + index-drift refusal control (`HANDOFF_INDEX_DRIFT`) |
| `H7` | `chatgpt-desktop` | `codex-cli` | `A19` editing terminal drain/cancel + crash/takeover control (`A31`/`A32`) |
| `H8` | `claude-desktop` | `copilot-app` | `A19` background shell stop + reopened-sender callback refusal |
| `H9` | `copilot-app` | `claude-desktop` | Desktop-to-desktop transfer (`A30`) |
| `H10` | `chatgpt-desktop` | `copilot-app` | Desktop-to-desktop transfer (`A30`) |
| `H11` | `chatgpt-desktop` | `claude-desktop` | Desktop-to-desktop transfer (`A30`) |
| `H12` | `claude-desktop` | `chatgpt-desktop` | Desktop-to-desktop transfer (`A30`) |

### Continuous Three-Desktop Round Trip (`A34`)
In a single worktree on the `repeat-init` fixture, execute a continuous round trip across all three desktop apps without resetting the repository:
1. **`copilot-app` (generation `1`):** Claim, make initial edit and stage hunk 1, then Pause.
2. **`chatgpt-desktop` (generation `2`):** Preview, claim, add unstaged hunk 2, then Pause.
3. **`claude-desktop` (generation `3`):** Preview, claim, add untracked test fixture, then Pause.
4. **`copilot-app` (generation `4`):** Preview, claim, commit all accumulated work, run `missionspec check run`, and complete `missionspec archive`.

---

## 8. Automated Bundle Verification

Validate captured qualification evidence bundles using `scripts/verify-qualification-bundle.mjs`:

```bash
# Verify a captured qualification bundle JSON file:
node scripts/verify-qualification-bundle.mjs path/to/qualification-bundle.json

# Run built-in synthetic bundle self-test:
node scripts/verify-qualification-bundle.mjs --self-test
```

The bundle verifier enforces:
- `executionMode: "cli-adapter-simulation"` and honest per-client `hostObservation` (`installed: boolean`, `observedBuild: string | null`, with `build === observedBuild` when `installed === true` and `build === "unobserved"` when `installed === false`).
- Deterministic RFC 8785 JCS + SHA-256 `qualificationAttestation` verified against the pinned `TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM` Ed25519 trust anchor and `scripts/run-qualification.mjs` `harnessScriptSha256` (rejecting synthetic bundles unless `allowSynthetic: true` is explicitly passed).
- `headlessApproveRejected: true` across `E2E-1`, `E2E-2`, `H1`–`H12`, `A34`, and `reapprovalAndArchiveRecovery`, auditing zero `approval.json` write attempts during headless calls (resolving relative paths against live `process.cwd()`).
- `cleanRepeatInitByteChanges: 0` and byte-for-byte preservation of locally edited skills (`a14PreservedEditedSkill: true`) in `E2E-1`.
- Passive child-process launch observation across permanent `node:child_process` wrappers (`syncBuiltinESMExports()`) and `ChildProcess.prototype.spawn` verifying requested and effective `execFile` binary/argv parity, `PINNED_TRUSTED_GIT_EXEC` `(realPath, dev, ino)` binary identity, `shell: false`, `ppid === process.pid`, `execArgv` parity, synchronous fallback runner detection, `effectiveEnv` hardening (`GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null|NUL`, `GIT_ATTR_NOSYSTEM=1`, and zero `GIT_OBJECT_DIRECTORY`/`GIT_TRACE*`/`GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE` variables), `Git >= 2.42.0` `['--no-optional-locks', '--no-lazy-fetch', '--version']` capability probe gating, and all 14 mandatory observational `-c` Git config settings (plus zero-write `--git-dir=<gitAdminDir>` + `--work-tree=<worktreeRoot>` binding with no temporary Git directories, rejecting symlinked `--git-dir` and raw `commondir`/`gitdir` symlink hops, and neutralized repo `filter.*`/`diff.*` and `core.autocrlf` overrides) on `git status`, `ls-files --stage -z` submodule gitlink drift checks, `ls-tree -r -z HEAD`, and `--cached` `git diff` (rejecting non-`--cached` `git diff`, which refreshes `.git/index`), in-memory `data:` module import of descriptor-verified `src/notes.js` bytes, `directExecVerified: true`, and `externalRunnerCalls: 0` in `E2E-2`.
- Zero-exemption per-command write-attempt interception with `GIT_OPTIONAL_LOCKS` and `GIT_NO_LAZY_FETCH` unset in the parent process, `TMPDIR`/`TMP`/`TEMP` verified both outside and inside the observed worktree, inherited `GIT_TRACE2_EVENT` suppression verification, `.gitattributes` + `filter.rec.clean` neutralization on stale-mtime tracked `.txt` files, stale tracked-file mtime `.git/index` immutability verification, and full worktree snapshot parity (`repoMutations: 0` and `healthyAndDamagedVerified: true`) for `DL-1`.
- Actual execution of `a58DesktopAdapterChallenge`, `a38CheckoutInUseGuard`, `a63InvalidShutdownProofRejected`, and `a31CheckoutStoppedGrant` alongside `A22`, `A27`, `A31`, `A38`, `A58`, and `A63`.
- Verified `staleWriterErrorCode: "WRITER_STALE"` and `reopenedSenderWrites: 0` on `H1`–`H12`, staged/unstaged preservation across all four desktop hops in `roundTripA34`, and stale-revision rejection, history preservation, and interrupted Archive recovery in `reapprovalAndArchiveRecovery`.
