# MissionSpec v1 Technical Design

_CLI, specification lifecycle, Liftoff integration and AI code review — design draft v0.32. Converted from `MissionSpec_v1_Technical_Design_-_v0.32.docx`; the Word file remains the edited original._


Every developer uses MissionSpec as the development workflow. Direct npm installation and Liftoff project setup both lead to the same MissionSpec workspace. It records what the developer approved, gives a fresh agent session enough state to implement the change, and carries the completed requirements into canonical specs. The v1 release uses ordinary project checks. A later Liftoff integration can add runnable verification and evidence. MissionSpec’s own pull requests require a VERA-style AI code review gate.

## Product ownership

**MissionSpec.** Owns the CLI, named changes and revisions, approved scope, stable requirement and acceptance criterion IDs, dependency-linked tasks, canonical specs, and requirement links in the Feature Map.

**Liftoff.** Owns runnable journeys, harness generation, engineering loops, execution evidence and verification integrations. It can consume a MissionSpec handoff when installed.

**Mission Context.** Owns durable terminology, project standards, and decision records. MissionSpec links to the applicable decisions and captures the version or reference used in the reviewed plan.

## Release sequence

**v1 release.** Run MissionSpec’s own setup as the first v1 end-to-end acceptance test on six client surfaces. Qualify desktop spec lookup and local coding sessions separately. Ship eight first-party skills, including the three native planning skills, and prove Discovery, Draft, Review, Implement, and Archive end to end using ordinary project checks. Qualify required AI code review before publishing the first stable release.

**Post-v1 Liftoff integration.** Connect Liftoff through the Discovery and Implement interfaces after the standalone workflow is established. Qualify the joint workflow separately.

v0.32 defines recovery of a stopped grant (A62), adapter loss before a stop is saved (A63), and Archive racing a Git switch (A64) or a planning Pause (A65). Desktop qualification, npm access, the Node.js floor, review providers and live gates require release evidence.

# Installation and project setup

Liftoff setup installs or reuses MissionSpec and initializes its workspace as a required step. It can also install additional Liftoff engineering skills, plugins and security tooling. For direct setup, follow the OpenSpec npm experience: globally install the CLI, initialize inside the target project, then open a coding agent. The package will use the msn-control npm organization. Run the installation command after publication.

npm install -g @msn-control/missionspec@latest  
cd your-project  
missionspec init

[OpenSpec README, installation and project initialization](https://github.com/Fission-AI/OpenSpec#quick-start)

**Package and executable.** The proposed implementation is TypeScript on Node.js. An npm bin entry exposes missionspec. Publish a packed, versioned CLI with native skill templates included. Document a pinned version for CI and reproducible installations. Promote the latest tag after qualification.

**Initialize.** Resolve the worktree, select host families and preview the bundled skill and adapter files. Journal project writes. Each desktop also verifies activation of its runtime adapter before receiving a writer grant (A22). Noninteractive writes require explicit host and write choices.

**Existing repos and updates.** Reuse existing project standards. Preserve the application, unrelated skills and locally edited files. Repeating init with the same configuration produces no new diff. Track managed-file hashes so a later skill refresh can report drift without overwriting local edits.

**CLI surfaces.** The CLI command and exit-code contracts appear in the implementation specification. Provide readable output and versioned JSON for status and validation. The agent handles Discovery, Draft, Review, Implement and Archive from plain-language requests such as “Implement the approved change.”

**Distribution boundaries.** Bundle original MissionSpec skills in the npm package. Credit OpenSpec, Matt Pocock and pstack in upstream references. Host adapters render first-party files from bundled assets.

## Installation acceptance

Install the packed release candidate on a clean supported machine, verify the version, and initialize both an empty and an existing repo on each advertised host. A fresh agent finds the skill. Re-init leaves the repo unchanged. A conflicting user file is reported and preserved. Test Node.js 22 and 24 on macOS, Linux, and Windows as the proposed CLI support matrix. Advertise only the combinations that pass qualification.

# Lifecycle and storage

**Discovery.** Inspect canonical requirements by capability or stable ID (A41), project conventions and relevant code. Clarify behavior, security boundaries and open questions. Discovery can precede a named change. Save findings on request. Mission Context may supply prior decisions and Liftoff may supply read-only diagnosis.

**Draft.** Name the change and its first developer outcome. Draft scope, exclusions, criterion-linked examples and applicable versioned security rules. Task Breakdown maps verifiable tasks to criteria or infrastructure rationale and records dependencies (A42–A44).

**Review.** Show the revision diff. Resolve ambiguous outcomes with a worked example and check coverage and dependencies. The developer corrects and approves the exact plan in their terminal. Changed intent returns to Draft and Review.

**Implement.** Select the approved change, validate its revision and claim the worktree writer before editing. Resume the in-progress task or the next eligible task. Track task progress and verification separately. Standalone projects use ordinary project checks. A configured Liftoff integration can run engineering workflows against the approved scope.

**Archive.** On developer request, preview the canonical diff. Recheck task completion, current evidence and the canonical baselines. Apply the approved requirements to canonical specs, preserve stable IDs and retain the change history. When the change owns the writer, release it as part of Archive. Merge, release and deployment follow protected repository workflows.

## Repository state and validation

The repository stores proposal and design prose in Markdown and structured requirements, criteria, tasks and progress in JSON. change.json records the change ID, title and creation time. The repository layout fixes the artifact paths. Stable IDs connect requirements, criteria and tasks across revisions.

The CLI hashes normalized plan artifacts and compares the result with approval.json. Progress and evidence sit outside the approved digest. Validate IDs, references and the task graph. Serialize implementation with one writer per worktree and use change locks for record updates. Archive rechecks the affected canonical requirements under lock and journals publication and release.

[Matt Pocock’s workflow design references](https://github.com/mattpocock/skills)

# Standalone acceptance and future integration

**Future Implement handoff.** Pass a versioned contract with the repository identity, change ID, approved plan revision, criterion IDs, expected evidence and selected task, remaining tasks and dependency edges. Supply project check references where available. MissionSpec works with ordinary project checks when Liftoff is absent.

**Liftoff execution.** Select a native feature, defect, or refactor loop. Run checks applicable to the approved criteria, including security, API compatibility, migrations or performance. Liftoff owns the runnable Feature Map journeys, and MissionSpec owns their requirement links.

**Evidence record.** Return the change ID, plan revision, criterion ID, tested commit, check identity, outcome, execution time, and artifact reference. Record what actually ran. Record the tested commit for provenance. Archive uses the approved revision and tree freshness rule on “Approval, progress and verification records”. Protected CI may require the exact head commit. An absent result remains missing and a failed run remains failed.

**Governance boundary.** MissionSpec owns Archive readiness. Liftoff reports original execution results; protected CI independently evaluates required checks on the current head.

## Standalone v1 acceptance

Install MissionSpec from the npm release candidate and initialize a repository. Use the named change repeat-init to specify and test repeat initialization with a locally edited skill. Follow the setup acceptance procedure in “First v1 end-to-end test”. During Review, correct an acceptance criterion and approve the resulting revision.

On each supported agent host, start a fresh session and invoke Implement for the approved change. Resume from recorded progress after an interruption. Use ordinary project checks and report their actual results separately from task progress. Revise a criterion and verify that Implement detects the outdated approval before resuming against the newly approved revision. Archive and verify traceable history. Then run the standalone existing-repository test on each target coding client.

[pstack Feature Map reference](https://github.com/cursor/plugins/tree/main/pstack/skills/create-verification-skill/references/feature-map-example)

# Required AI code review

Apply the VERA pattern to the MissionSpec repository. Use a fresh-context PR reviewer, risk-based human attention, independent verification of serious findings, and a protected deterministic merge check. Qualification precedes required-check activation.

**Before the PR.** Run lint, type checks, tests and package smoke checks. Attach actual results. A local AI review is developer assistance. CI performs the required review separately.

**Trusted review inputs.** Classify risk and load policy, prompts and routing from the protected base. Supply the exact base/head diff, approved spec revision and limited repository context as review data. Use read-only reviewer credentials, scoped approved endpoints and no production data. Run no PR-controlled code in a privileged review job.

**Risk and disposition.** Allow eligible low-risk changes to pass after valid AI review plus mandatory CI. Escalate medium changes when protected policy requires human attention. Require an accountable human for high-risk changes such as publishing, workflow permissions, policy or reviewer configuration. Independently verify high or critical findings. Require verified fixes or a policy-authorized human dismissal with a recorded reason.

**Enforcement.** Bind every review and disposition to the repository, PR, head SHA and policy version. Require completed, valid review evidence for the current head. Missing, stale, malformed, incomplete and unavailable results keep the gate blocked. A new push invalidates prior completion. Cap automated fix/review rounds at three before escalating. Only qualified fallback routes declared in protected policy may run on provider failure.

**Audit and qualification.** Record the route, actual provider/model when available, coverage, findings, verification, dispositions, retries, duration and result. Test clean and faulty diffs, forged and stale artifacts, provider failure, high-risk routing, and a PR that changes reviewer rules. Verify the protected required check on an actual PR before activating it.

Design reference: VERA v4.54 Technical Design, §§0.7, 28 and 79.21–79.24. MissionSpec adopts the review pattern. Provider selection, author/reviewer independence rules, and credentials are MissionSpec release decisions.

# Eight default agent skills

The v1 skill inventory is fixed at eight. See “Skill ownership and scope” for the placement rule. The npm package ships one canonical SKILL.md per skill, with name and description in frontmatter. Host adapters install copies from this source. Each skill identifies when to run, which CLI commands it calls, what it may write, and when it stops.

**missionspec.** Route natural-language requests using repository state. Answer status queries with read-only commands. Ask for a change ID when selection is ambiguous. Hand off to the matching lifecycle skill after the developer requests action.

**missionspec-discovery.** Investigate ideas, problems, alternatives and named changes. Gather context before drafting. Use the Discovery contract on the next page.

**missionspec-draft.** Create or revise the proposal, design notes and requirement changes. State intended behavior, boundaries and acceptance criteria. Invoke Task Breakdown when construction of the plan is requested.

**missionspec-task-breakdown.** Create independently verifiable slices with explicit dependencies and criterion links. Put a small end-to-end slice first where feasible. Validate the task graph before Review.

**missionspec-review.** Identify scope ambiguity, missing acceptance coverage, broken dependencies and inconsistency across artifacts. Show the plan and revision diff. Direct the developer to the approval command in their own terminal.

**missionspec-implement.** Consult the approved revision and task cursor, implement eligible work, and run approved ordinary checks. Report verification results and unresolved gaps. Return to Review when intended behavior changes.

**missionspec-archive.** Preview the canonical changes and readiness findings, then archive on developer request. Finish interrupted publication or roll back a transaction still eligible for rollback.

**missionspec-pause-resume.** Capture a work checkpoint on request and restore the handoff in a fresh session. See “Pause and Resume” for the local record and future Mission Context integration.

Discovery, Draft, and Task Breakdown are the three Matt Pocock-inspired skills. Review here means plan approval. Required AI code review on MissionSpec pull requests remains part of release governance.

[OpenSpec skill inventory and router](https://openspec.dev/docs/skills)

[Spec Kit clarification, planning, analysis and convergence](https://github.github.io/spec-kit/reference/agentic-sdd.html)

# Discovery behavior and capture

MissionSpec Discovery adapts the behaviors below from OpenSpec Explore. It also uses a focused requirements interview and records decisions using the project vocabulary.

**Entry and grounding.** Accept a vague concern, direct question, comparison, named change, or no topic. Resolve the project root. Inspect relevant source, tests, canonical specs, open changes, and applicable decisions. For an existing change, read its current approved or draft artifacts and call out where new findings alter the plan. Answer what the available evidence supports and label unknowns.

**Thinking and clarification.** Trace current behavior, compare options and tradeoffs using the codebase, surface assumptions, constraints and dependencies, and narrow scope with focused questions. Use short diagrams when they clarify a flow or tradeoff. A session can stop after answering the question. Re-enter Discovery during Implement when a new uncertainty emerges.

**Read-only defaults.** Discovery can read and search accessible repository files and use read-only tools. It may ask Liftoff to diagnose a symptom before a named change exists. The diagnostic run must preserve the project worktree. Application code, configuration and skill templates are outside its write scope. A missing MissionSpec root still permits read-only exploration of the current repo.

**Authorized capture.** When the developer asks to capture or accepts a specific offer, name the target artifacts. For an initialized repo, use a topic checkpoint for unnamed Discovery or capture into a named draft if requested. Capture only requested planning artifacts or notes. If prerequisite artifacts fall outside the request, ask before extending capture. Keep canonical specs and approvals untouched. Offer Draft when there is enough clarity.

**Handoff to Draft.** Carry the problem, considered options, decisions, open questions, and source references into Draft. Draft can also start directly from a clear request. Discovery notes are optional. Any note that affects approved behavior must first be incorporated into the plan artifacts.

**Acceptance.** Run Discovery on each supported host with both an open-ended question and a named existing change. Verify grounded findings, at least two options when applicable, and no working-tree changes. Authorize capture and verify that only the named change scaffold and requested planning artifacts change. The next action offered is Draft or Review as applicable.

[OpenSpec Explore source and capture behavior](https://github.com/Fission-AI/OpenSpec/blob/main/skills/openspec-explore/SKILL.md)

# Repository layout and record schemas

Git is required for v1. Resolve the nearest .missionspec/config.json without crossing the Git worktree root. init writes at the root of that worktree. Paths in records are worktree-relative POSIX paths. Reject traversal, symlink escapes and paths outside their allowed directories.

.missionspec/config.json, managed-skills.json  
.missionspec/specs/\<capability\>.json  
.missionspec/changes/\<id\>/{change.json, proposal.md, design.md,  
requirements.json, tasks.json, discovery.md, approval.json, progress.json}  
.missionspec/changes/\<id\>/{evidence/\<record-id\>.json, history/\<revision\>/}  
.missionspec/archive/\<id\>/ Complete retained change directory  
.missionspec/.runtime/ Git-ignored locks, staging and recovery journal

The package publishes JSON Schema Draft 2020-12 definitions. Each record root has schemaVersion: 1. Unknown fields or unsupported versions fail validation. Listed fields are required unless marked optional. Timestamps use UTC ISO 8601. JSON objects reject duplicate keys. Change and capability IDs are lowercase slugs. Requirement, criterion and task IDs use R-, AC- and T- followed by a lowercase UUID. Scope IDs once allocated survive renames. Check IDs are slugs unique within a plan.

**Configuration and ownership.** config defines repositoryFormatVersion, hosts (copilot, codex or claude) and optional contextRefs. managed-skills records packageVersion and unique path/SHA-256 pairs. Format compatibility governs writes and recovery (A26).

**Change and canonical specs.** change defines id, title and createdAt. Artifact paths are fixed by layout. Each canonical file defines capability and requirements. Each requirement has id, title, statement, and criteria. Each criterion has id, description, evidenceMode (runnable, manual or none), and optional checkIds and journeyRefs. Runnable criteria require at least one check ID in an active plan and every other criterion has none. Canonical records preserve evidenceMode but retain journeyRefs and omit plan-local checkIds.

**Plan amendments.** requirements defines edits. Each edit has op (add, replace, retire), capability and requirementId. Add and replace include the full requirement. Replace and retire include expectedDigest, the pre-edit canonical requirement SHA-256. Omit expectedDigest for add and omit requirement for retire. Replacements declare removedCriteria for omitted criterion IDs. Renames keep the same IDs. Omitted design.md is valid. Discovery notes are optional.

**Tasks and checks.** tasks defines tasks and checks arrays. A task has id, title, criteria (criterion IDs), dependsOn (task IDs), and optional infrastructureReason for work without a direct criterion. Checks declare one runner. Local checks use argv, cwd and timeoutSeconds; Liftoff checks use a journey reference. See “Reviewed checks and durable journey links”. Each changed criterion must map to a task. Use approved argv directly, without shell interpolation.

Mission Context references are optional. With no service configured, Discovery uses repository documentation and can retain decisions inside the change.

# Approval, progress and verification records

**Approval.** approval.json records changeId, revision, approvedAt, and actorLabel (the local Git user.name). Local approval uses a developer-run interactive terminal. Actor labels and repository records provide local provenance. Strong identity or centrally enforced authorization needs a protected external approval mechanism.

**Revision.** SHA-256 hashes a canonical JSON manifest of path and content-hash pairs for change.json, proposal.md, optional design.md, requirements.json and tasks.json. Sort paths lexically. Hash JSON inputs serialized per RFC 8785. Hash Markdown UTF-8 bytes with line endings normalized to LF. Absence of design.md has its own manifest entry. Approval, checkpoints, discovery notes, evidence and progress are outside the digest.

**Approval behavior.** Review shows current versus previously approved scope. The developer runs approve with the full digest and confirms it interactively. Under lock, recheck the digest and store the approved artifacts at history/\<revision\>/plan/ before atomically publishing approval.json. Review diffs against that snapshot. Skills never execute approve. Any edit to hashed content makes the old approval ineligible. Implement, task transitions, check execution and Archive apply this check before mutation.

**Progress and resume.** progress.json records changeId, revision and tasks, a map from task ID to state (pending, in_progress, done, blocked), updatedAt and an optional note. A blocked task requires a note. Before first claim, absent progress means pending. First claim durably sets implementationStarted. Allow one in-progress task per change. Use it first on resume, otherwise select the first unblocked pending task in declaration order. Preserve the working tree during interruptions and check existing edits before continuing.

**Task transitions.** Start after dependencies finish. Only an in-progress task can finish or block. Unblock with a reason. On a changed revision, retain prior approval and progress in history, preserve implementationStarted and reset the new tasks to pending. A started change needs a replacement handoff. For a restored identical revision, preserve progress using A39.

**Evidence.** Manual attestations retain recordId, sequence, changeId, revision, criterionId, method, outcome, recordedAt, headSha, treeDigest, actorLabel and reason. Runnable results use the pre-dispatch attempt and producer receipt contracts below.

**Freshness and Archive readiness.** Bind evidence to the approved revision and the Git tree outside .missionspec. Hash sorted HEAD path, mode and object ID entries after excluding that directory. A metadata-only commit preserves freshness. Require a clean tree outside .missionspec before and after checks and when archiving. Archive requires the started change’s source worktree and checkout (A49/A59), cleared reapproval (A45), completed tasks and current passes for all required checks and manual criteria. For runnable checks use the latest reserved attempt. For manual criteria use the latest confirmed attestation sequence for that revision and tree.

# CLI and archive contracts

Global flags are --json and --help. For machine calls, stdout contains one object with schemaVersion, command, ok, data and errors. Each error contains code and message with optional path and relatedIds. Send progress and logs to stderr. Scope mutating commands to the resolved repo and return findings without guessing when identity is ambiguous.

**Setup.** missionspec init \[--agents copilot,codex,claude\] \[--dry-run \| --yes\]. An interactive run selects hosts and previews changes. Noninteractive writes require explicit hosts and --yes. missionspec skills refresh \[--dry-run \| --yes\] uses configured hosts and the managed-file hashes. Report collisions and preserve edited files.

**Inspect.** status \[\<id\>\] shows changes, readiness, evidence and nextSteps after liveness and format checks. spec list and spec show provide read-only canonical lookup (A41). validate \[\<id\> \| --all\] checks schemas, links and dependencies. change new \<id\> --title \<text\> rejects a reused change ID.

**Approve and implement.** missionspec approve \<id\> --revision \<digest\> requires an interactive developer terminal. A39 binds restored-R1 confirmation to its captured checkpoint. missionspec task \<id\> \<task-id\> \<start\|done\|block\|unblock\> --revision \<digest\> --session \<uuid\> --generation \<n\> \[--note \<text\>\] applies a single state transition. status supplies the cursor for resume.

**Verify.** missionspec check run \<id\> \<check-id\> --revision \<digest\> --session \<uuid\> --generation \<n\> dispatches the approved check with the declared timeout and records results for linked criteria. missionspec check attest \<id\> \<criterion-id\> --revision \<digest\> --outcome \<passed\|failed\> --reason \<text\> requires developer confirmation. Neither command records a pass from an interrupted run.

**Archive.** missionspec archive \<id\> --dry-run previews readiness and the canonical diff, including source worktree and checkout (A49/A59) and reapproval (A45). Apply with --revision \<digest\>. If the change owns the writer, also supply --session \<uuid\> --generation \<n\>. Drain the host and journal publication and release under the archive, worktree-writer and change locks. A pending journal blocks competing mutations.

**Recover.** Use missionspec archive recover \<finish\|rollback\> for interrupted Archive (finish only after commit). For a claim (first, handoff or takeover), Pause, reapproval or checkpoint reconciliation, the developer runs missionspec recover \<id\> --transaction \<uuid\> to finish the recorded decision. Later Git edits require fresh consent during Pause (A50/A53), reconciliation (A56) or reapproval (A60). A confirmed live transaction reports wait.

Exit codes: 0 success, 1 validation or operation failure, 2 usage error, 3 unmet readiness or approval, 4 conflict or recovery required, 5 check failed or unavailable. A status query can report blocked work and still exit 0.

# Agent qualification and release tests

Run the packed candidate in isolated repos with clean profiles. Page 17 defines separate repeat-init passes for the three CLIs and GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop. Record OS, Node, client build and mode, skill paths, transcript, Git diff and outcome for each advertised combination.

**Copilot CLI.** Verify eight skills in .github/skills. In fresh Copilot CLI sessions, qualify inventory discovery, status and plain-language implementation.

**Codex CLI.** Verify eight skills in .agents/skills. Qualify explicit Router selection and fresh-session routing at the repo root.

**Claude Code.** Verify eight skills in .claude/skills. Qualify /missionspec discovery and fresh-session routing with normal tool permissions.

**GitHub Copilot Desktop.** In the GitHub Copilot app, run repeat-init and the existing-repo journey with the local worktree open.

**ChatGPT Desktop.** Run both journeys in the app’s local Codex session. Record the app build, worktree and actual skill paths.

**Claude Desktop.** Run both journeys in the app’s local Code session. Record the app build, worktree and actual skill paths.

**Shared lifecycle tests.** Verify read-only Discovery and explicitly requested capture, Draft artifacts and linked tasks, plan review and approval, and dependency order. Attempt Implement before approval and after editing an approved criterion. Both must stop. Interrupt a task and resume it in a fresh session. Record a successful check and a failing or unavailable check with distinct status. Require current evidence for Archive. After successful Archive, validate canonical IDs and archived history.

**Shared installer and recovery tests.** Run init twice and refresh once. Verify original unmanaged skills and edited managed files are preserved, and JSON reports conflicts. In a mixed-host install, all copies of a skill must have identical behavior and the same identifier. Qualify which copy each host uses. Test mixed-host installation in one repo, unknown schemas, invalid dependencies, two concurrent mutations and an interrupted Archive. Rerun recovery and compare the resulting files against the expected state.

**Publication and AI review.** Qualify the required base-policy review check on MissionSpec PRs before promoting latest. Remaining release decisions are publishing credentials, reviewer provider/model and route qualification, and the final published compatibility matrix. These are release gates to validate against an implementation.

[GitHub Copilot CLI project skill installation](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)

[OpenAI Codex skill documentation](https://developers.openai.com/codex/skills)

[Claude Code project skill documentation](https://code.claude.com/docs/en/skills)

# Machine-readable outputs and design checks

The following contracts specify the wire fields consumed by the skills. CLI implementations should use the same validation library for terminal output, JSON and preflight checks.

**Status data.** List mode returns changes with id, title and state. Detail adds revision, approvedRevision, taskCursor, tasks, criteria and readiness. Both include sourceWorktreeId, sourceCheckout, pendingPlanningPauses (A54/A57/A61), nextSteps, recovery and archiveRecovery. An affected desktop owner adds writerSafety (A31, A35, A58, A62–A63). Detail includes planning guidance (A36/A40) and restricted-capture reapproval (A39/A45–A46). States are draft, approved, implementing, ready_to_archive, transaction_running, recovery_required and archived. Readiness carries canImplement, canArchive and blockers. Criteria report not_required, missing, pending, stale, passed, failed or unavailable.

**Validation and mutation data.** validate returns findings with severity, code, message and optional path and relatedIds. init and skills refresh return created, kept, conflicted and updated paths. approve and task return changeId, revision and resulting state. check run returns attempt state and identity; check attest returns the manual record and path. archive returns a preview or resulting path with canonical edits and readiness findings.

**Error names.** Use NOT_INITIALIZED, SCHEMA_UNSUPPORTED, CHANGE_AMBIGUOUS, APPROVAL_REQUIRED, REVISION_MISMATCH, TASK_BLOCKED, EVIDENCE_REQUIRED, ARCHIVE_CONFLICT and RECOVERY_REQUIRED for the corresponding machine-actionable outcomes. An empty error array signals success. Logs remain separate from JSON, including for operator-only commands.

**Recovery journal.** The durable runtime journal stores schemaVersion, transactionFormatVersion, transactionId, changeId, revision, phase, sourceWorktreeId, sourceCheckout for Archive, expectedOwner, expectedGeneration and entries. Each entry holds its path, nullable priorHash and nextHash, and any runtime-local staging or backup path. Flush the journal before replacing files. See “Writer release during Archive” for recovery phases.

**Golden fixture tests.** Use fixtures to assert digest stability when JSON keys reorder or Markdown line endings change. Assert different digests for criterion, check-argv and dependency edits. Confirm a task-only write preserves approval. Check that a metadata-only commit preserves evidence and a changed application tree makes evidence stale. Inject interruption after each Archive write and compare finish and eligible rollback outcomes with expected trees and writer records.

[JSON Canonicalization Scheme, RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)

# Command design decisions from upstream source

The source review compares OpenSpec commit 7413e41 and Spec Kit commit 6b17321. The following decisions apply to all eight skills and the standalone CLI. The links identify implementation files and regression tests at those revisions.

**Select the change once.** Spec Kit’s prerequisite helper supports path resolution independently of task readiness. Its setup-plan regression test protects an existing plan when planning resumes. MissionSpec should resolve the repository and change once per invocation, pass resolved paths to every handler, and make repeated reads and setup operations safe. Never infer a change from a branch name.

[Spec Kit prerequisite helper](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/scripts/python/check_prerequisites.py) [Setup-plan preservation test](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/tests/test_setup_plan_no_overwrite.py)

**Make ordering deterministic.** OpenSpec builds an artifact graph and uses declaration order to break ties between ready artifacts. Apply that rule to MissionSpec task dependencies. Validate the whole graph first, including disconnected cycles. Show the ready tasks and each blocker through status. Keep final task selection stable across hosts.

[OpenSpec graph implementation](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/src/core/artifact-graph/graph.ts) [Graph tests](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/test/core/artifact-graph/graph.test.ts)

**Preview the actual operation.** OpenSpec validates contradictory requirement edits and checks rollback snapshots before restoring files. Use one pure planner for archive preview, validation and execution. Re-evaluate the plan under lock and refuse restoration over a third-party edit. Stable requirement IDs let MissionSpec preserve identity when the wording or title changes.

[OpenSpec canonical merge](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/src/core/specs-apply.ts) [Archive controller](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/src/core/archive.ts) [Archive preflight tests](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/test/core/validation.archive-preflight.test.ts)

**Keep evidence distinct from intent.** Spec Kit’s analysis checks meaning and task coverage. Its convergence workflow compares implementation with intended behavior and proposes remaining work. MissionSpec can report these findings during Review and Implement. Adding a task to the approved plan creates a new revision and requires Review.

[Spec Kit analysis](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/analyze.md) [Convergence](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/converge.md)

# Implementing the eight skill entry points

**Router.** Read status in JSON. Resolve an explicit ID first, otherwise select the sole eligible change. For multiple candidates return their IDs and wait for selection. A status question performs zero writes. The host calls the same CLI executable as the terminal user.

**Discovery.** Start with the named change or topic. Trace relevant code and spec references, compare alternatives against observed constraints, and ask the question most likely to change scope or verification. Stop when the uncertainty is resolved. Persist only the requested capture. A new change uses change new. Existing notes are amended in place. A developer can leave Discovery without producing an artifact.

[OpenSpec Explore](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/skills/openspec-explore/SKILL.md) [Spec Kit clarification priorities](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/clarify.md)

**Draft.** Separate user-visible requirements from implementation choices. Carry forward accepted answers. Put relevant API, data, migration or compatibility decisions in design.md. Read applicable project principles from configured references. Where constraints disagree, present the conflict during Review. Revise only the affected sections and preserve stable IDs.

[Spec Kit specification](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/specify.md) [Plan](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/plan.md) [Principles](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/constitution.md)

**Task Breakdown.** Generate one verifiable increment per slice. Map tasks to criterion IDs, declare prerequisites, and identify shared setup explicitly. Show the independently available work and ask the developer to settle ambiguous dependencies during Review. A second invocation preserves IDs for retained tasks.

[Spec Kit task generation](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/tasks.md)

**Review.** Run structural validation first. Then inspect unclear terms, missing negative cases, conflicting constraints and incomplete coverage. Return a finding with location, criterion and suggested decision. Human resolution of a wording issue changes the draft. Recompute the digest immediately before presenting the approval command.

[Spec Kit requirements checklist](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/checklist.md)

**Implement and Archive.** Use status to obtain the cursor and eligible tasks. Execute the approved checks and report missing, partial, contrary or out-of-scope behavior with evidence. Offer follow-up work for Review. On completion, Archive previews the canonical diff and applies it on developer request. The archive record includes the approved snapshot, progress and verification evidence.

[Spec Kit implementation workflow](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/templates/commands/implement.md) [OpenSpec archive tests](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/test/core/archive.test.ts)

# CLI implementation recipes

**Dispatcher.** Resolve paths and verify readable formats before dispatch. For every mutation, verify write support before side effects and again under lock. Recheck approval and operation preconditions. Report errors in the standard JSON envelope. Hosts present results and map developer intent to commands.

**init and skills refresh.** Build a sorted plan from desired, last-installed and current hashes. Preflight the whole set, preserve unmanaged collisions and local edits, and update verified managed copies. For init, persist worktree identity and write intent before installing files. On retry reconcile observed hashes before publishing ownership. Dry-run previews without creating a journal. See “Recover an interrupted init”.

[OpenSpec update planning](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/src/core/update-plan.ts) [Spec Kit initialization](https://github.com/github/spec-kit/blob/6b173214a034484d8de6b1da73ccd1de6cc11106/src/specify_cli/command_init.py)

**change new, status and validate.** Create the scaffold in a temporary sibling directory and claim the ID once under the project lock. An existing active or archived ID is a conflict. Status derives state from files, approval and evidence. Validate first parses schemas, then resolves references, dependencies, criterion coverage and canonical edit preconditions. Sort findings by path, record ID and code. A malformed record must produce a diagnostic without crashing list mode.

**approve and task.** Validate the entire plan under the change lock, including a meaningful scope and at least one task for an implementable change. Present the exact digest and compare it again after the developer confirms. Snapshot the artifacts and publish approval last. Task transitions verify the worktree owner, generation, approval and progress under writer and change locks. Reject a stale revision before modifying progress. Repeating a transition already satisfied for the same revision returns its existing result.

**check run and check attest.** Resolve the criterion-to-check map, approved working directory, arguments and timeout. Capture the starting revision and tree, release the lock while the child process runs, then reacquire it and compare both identities before recording. Treat a changed input as stale. Record timeout or launch failure as unavailable and a nonzero check exit as failed. Manual evidence requires an explicit developer disposition. Reserve the runnable attempt under lock before launch. Allocate manual attestation sequence on confirmation.

**archive and archive recover.** Build and validate the complete canonical diff, including conflicts within the change. Recheck readiness under the ordered locks after draining the host. Stage the transaction before the first replacement. Recovery compares file hashes, phase and writer identity. A conflict preserves external edits and reports recovery required.

# Command qualification and delivery order

**First increment.** Deliver schemas, root resolver, recoverable init, change new, status and validate. Test from nested directories and clean host profiles. Include A14 in repeat-init. Concurrent requests for one change ID must yield one complete scaffold. A status read against two active changes preserves both.

**Second increment.** Add review snapshots, approve, task transitions and the first five skills. Feed duplicate IDs, a disconnected cycle, a missing criterion link and a hand-edited approved check into validation. Verify stable diagnostics on each host. Change an input while the approval prompt is open and confirm that the stale approval cannot be written.

**Third increment.** Add Implement, Pause and Resume, ordinary checks, Archive and recovery. Run two check processes finishing in reverse order, interrupt a check, change the revision while it runs, and retry a completed task transition. Verify that every recorded result belongs to its tested inputs and that stale work cannot unlock Archive.

**Archive regression fixtures.** Test add, edit, rename and retirement independently. Combine conflicting operations against the same ID, archive two changes touching the same canonical record, and edit a destination between interruption and recovery. Compare disk hashes after successful finish and rollback. Exercise failures immediately before and after canonical replacement and archive-directory movement.

**Cross-host acceptance.** Repeat the same fixture through all six coding clients, using explicit skill selection and plain-language routing. Capture actual CLI JSON, working-tree diffs, host versions and final canonical records. Compare semantic results across platforms, ignoring timestamps and generated identities. Fail qualification if one host advances past a stale approval or turns a missing check into a pass.

**Scope of adoption.** The eight native skills incorporate exploration, proposal revision, project principles, technical planning, clarification, requirements checklists, consistency analysis, implementation, convergence and canonical sync. Ship canonical sync inside Archive. Leave upstream extension catalogs, bulk archive, cross-repo orchestration and custom schema authoring outside the standalone v1 release.

**Research evidence.** The implementation and test links in this revision are source inspections. They support the design choices above. MissionSpec qualification requires executing its own release candidate and retaining the results.

# First v1 end-to-end test: MissionSpec setup

**1. Bootstrap.** Use an empty Git repository, a clean client profile and the packed candidate in an isolated global prefix. Record its version and checksum. Run missionspec init --agents \<family\> --yes, verify eight skills and commit the baseline.

**2. Discover, draft and review.** Create repeat-init. During Review, extend its no-diff criterion to cover preserving and reporting a developer-edited skill. Keep its criterion ID. Make the regression task depend on the installer fixture. The developer approves the corrected revision in their terminal.

**3. Pause and resume.** Finish the fixture task. Pause the regression task with a partially staged edit, a deletion and an untracked file. End the session. In a fresh session in the same worktree say only “Implement”. Require the approved revision, same task, completed fixture and exact Git layers before the first edit.

**4. Exercise the installer.** In a disposable repo, repeat init with the same candidate and family. Require exit 0 and identical file sets and hashes. Edit a managed skill and rerun with --json. Require exit 4, its path and identical files and manifest. Run A14 for the interrupted-install variant.

**5. Verify and archive.** Commit the check, then run it. Require exit 0 and evidence for the criterion, revision, commit and tree. On developer request, preview and archive. Verify the stable criterion in canonical specs and its approved revision and evidence in history.

## Pass criteria for all six coding clients

**GitHub Copilot CLI.** Verify all eight skills in .github/skills through the host inventory, then resume in a fresh CLI session.

**Codex CLI.** Verify all eight in .agents/skills, confirm Router in the selector and resume in a fresh CLI session.

**Claude Code (CLI).** Verify all eight in .claude/skills, confirm /missionspec discovery and resume in a fresh CLI session.

**GitHub Copilot Desktop (GitHub Copilot app).** Select This computer and Current checkout. Verify eight skills and resume in a fresh app session.

**ChatGPT Desktop.** In Codex, select Local. Verify eight skills and resume in a fresh chat in the source worktree.

**Claude Desktop.** Open local Code with Worktree off. Verify eight skills and resume in a fresh session in the source folder.

**Release decision.** All six clients pass steps 1–5. Each desktop passes lookup, A18–A19, A22, A27, its A30 pairs, A31/A38, A34–A36 and A63. Rotate A39–A41, A45–A62 and A65. Run A64 with external Git. Retain build evidence.

# Finding specs from desktop chats

**Entry point.** On init, create MISSIONSPEC.md at the Git worktree root. This short, visible map points readers to .missionspec/specs/ for canonical requirements, .missionspec/changes/ for active proposals, and .missionspec/archive/ for completed change history. Explain how to follow stable IDs and locate the approved plan snapshot. Use relative paths and keep changing IDs, status and spec text in their repository records.

**Installer contract.** Include the map in init preview, collision preflight and managed-file hashing. A second init on an unchanged tree produces no diff. Preserve a user-owned file at the same path and report the collision before writing. Emit the map path and instructions to open the worktree in the desktop app. Desktop readers need no additional package skill or agent-host identifier.

**Connect the worktree.** In the GitHub Copilot app open the local repository. In Claude Desktop use a Cowork session with access to the repository folder. In ChatGPT Desktop use Work and open the same local folder. Start qualification with a fresh chat and access to that folder. If the app lacks permission, ask the user to connect the folder. If the user supplies individual files, identify them as a snapshot and request the referenced records needed to answer.

## Desktop acceptance in the setup journey

**Before Archive.** In each app, open the repeat-init worktree after Review. Ask “What has been approved for repeat initialization, and where is it specified?” Supply no filenames or earlier conversation. Pass when the answer gives the corrected criterion text and ID, the approved revision and a repository-relative path to its snapshot. Verify each against disk. A pending proposal must be identified as pending.

**After Archive.** Start another fresh chat in each app and repeat the question. Require the current canonical requirement path, the same criterion ID and the archived change path. Use the A41 lookup fixture and require zero repository writes. In a separate session without folder access or supplied files, require the app to request the missing source before asserting project-specific facts.

**Qualification evidence.** Record app version, mode, OS, granted folder, prompt, response, expected paths and IDs, and repository diff for each run. Report lookup and coding results separately by client and mode. The three desktop lookup tests must pass for v1 desktop discovery support.

[Claude Desktop folder access](https://support.claude.com/en/articles/13345190-get-started-with-claude-cowork) [ChatGPT Desktop local folders in Work](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex)

# Skill ownership and scope

The five developer steps are Discovery, Draft, Review, Implement and Archive. Router supports all five. Task Breakdown supports Draft and revisions during Review. Each skill below has a specific output and a next consumer.

## 1. Router

**Owns** Resolve the user’s action and change identity from the request and repository status. A status question is read-only. If two changes match, ask the developer to select one before handing control to a lifecycle skill.

**Handoff** For “Implement”, pass the resolved change ID to Implement. Implement selects the eligible task. Liftoff chooses the engineering loop once that task is known. A developer can request a specific installed Liftoff workflow for the active MissionSpec change. Pass its reviewed revision and task or criterion references through the same handoff.

## 2. Discovery

**Owns** Interview the developer, look up canonical requirements by capability or stable ID and inspect code, compare alternatives and identify the decision that would change scope or acceptance. Capture the findings when requested. An answered question can end the session.

**Handoff** Give Draft the agreed behavior and open questions. Discovery may call Liftoff before a change exists. A fix requires a named change and approved revision.

## 3. Draft

**Owns** Write the proposal, its first developer outcome, and stable requirements and criteria. Describe observable behavior, applicable security, migration, compatibility and performance expectations, and cite versioned security rules alongside affected criterion IDs (A42–A44).

**Handoff** Give Task Breakdown the criteria and scope. If Review finds ambiguity, amend the existing criterion and preserve its ID while it represents the same obligation. Liftoff owns executable journeys, harness code and specialized checks. MissionSpec owns the Feature Map links from requirements and criteria to those journeys.

## 4. Task Breakdown

**Owns** Turn the draft into independently verifiable tasks with stable task IDs, criterion links and dependencies. Identify work that can proceed independently. Review receives the dependency graph and uncovered criteria.

**Handoff** Implementation reads the approved graph. A new task or changed dependency in the approved plan returns through Review. Liftoff chooses the working method within a task, including test-first development, diagnosis or refactoring.

# Skill ownership during review and delivery

## 5. Review

**Owns** Help the developer correct the plan. Compare revisions, work through examples with differing outcomes, and check task coverage. Send wording changes to Draft and dependencies to Task Breakdown. Present the final digest for developer approval.

**Handoff** Implement consumes the exact approved snapshot. Liftoff code review subsequently evaluates the implementation diff against that snapshot and reports findings. Protected PR CI independently enforces required checks on the current head. MissionSpec’s own required AI review is repository infrastructure.

## 6. Implement

**Owns** Resolve the approved revision, choose the eligible task, preserve partial work and advance task progress through the MissionSpec CLI. On resume, reread progress from disk. For standalone use, run the ordinary checks declared in the plan and record their actual results.

**Handoff** When paired, offer one developer action, Implement. Give Liftoff the selected task and criterion contract. Liftoff selects feature, defect or refactor execution, prepares the environment, runs checks, maintains the harness and produces evidence. Implement records links and updates progress. A proposed behavior change goes to Draft and Review before implementation resumes.

## 7. Archive

**Owns** Check task completion, approval, evidence freshness and canonical merge preconditions. Show the canonical diff. On developer request apply it, retain the change history and preserve the criterion IDs. Return incomplete verification to Implement.

**Handoff** Liftoff prepares PR evidence, verifies review follow-up and qualifies the exact release candidate. Protected repository workflows authorize merge, promotion and deployment. Archive closes the specification change. It does not trigger a release.

## Where shared guidance is appropriate

Both products may tell an agent to check the approved revision or report a missing result so each works independently. Only MissionSpec writes plan revisions, approvals and task transitions. The runner that executes a check owns its original result. Repository policy owns enforcement. These ownership rules hold across fresh sessions and retries.

# Minimum Implement integration contract

The following interface applies to approved Implement work. Pre-change Discovery uses the separate diagnostic request in “Discovery diagnosis and the decision to fix”. The standalone v1 records and CLI remain the baseline. Field names below describe the proposed exchange. Liftoff skill and hook names in the supplied roadmap are design candidates.

**MissionSpec → Liftoff.** Supply the reserved attempt ID and number, contract version, repository identity, change ID, approved revision, selected task ID, remaining task IDs and dependency edges. Include each relevant criterion ID, expected outcome, required check references and relevant project paths. Include explicit task intent when present. Resolve ambiguous changes and stale approvals before dispatch.

**Liftoff → MissionSpec.** Echo both attempt fields and return an immutable run/result ID, repository and change identity, task ID, approved revision, criterion ID, check or scenario ID, tested commit and tree identity, outcome and evidence reference. Include what ran and any missing prerequisite. Liftoff owns the run record, logs, findings and executable journey. MissionSpec owns the link from the criterion to that record and its assessment of archive readiness.

**Receipt and resume.** The paired adapter validates the contract version, identities and approved check mapping before accepting a result. Deduplicate by producer and result ID. Re-read the approved revision and tested tree before crediting a pass. Keep stale, failed and unavailable results visible. Reusing an ID with different content is a conflict. Completion of an engineering loop never marks a task done by itself.

**Inconclusive results.** A check that could not run maps to unavailable with its reason. An absent result stays missing. Neither satisfies a required check. A passing advisory scan cannot satisfy another check. In paired mode a validated reference to the producer’s record supplies the evidence. Implement must not manufacture a second execution record for the same run.

**Ownership in practice.** MissionSpec declares what must hold, such as preserving an edited skill on repeat initialization. Liftoff owns the executable scenario, its run and PR evidence. MissionSpec keeps the criterion ID, its journey link and the approved task graph. Protected CI applies required policy. If a harness change would alter expected behavior, Liftoff proposes the correction and the developer revises it in MissionSpec.

**Outside the change lifecycle.** Liftoff owns project scaffolding, environment repair, risk-based check selection, advisory AppSec findings, PR preparation, release evidence and post-deploy checks. Mission Context retains durable terms and decisions. The handoff assigns scheduled cross-repository triage to Mission Control and skill or reviewer evaluation to Clarity. These responsibilities add no MissionSpec skills.

# Skill admission and qualification

## Rule for proposing a ninth skill

At proposal review, answer one question: what distinct action must a developer take on a spec or named change that none of the eight skills can own? Name its trigger, the artifact or state transition it owns, its handoff, and an observable acceptance test. Explain why extending an existing skill would give a single decision two owners or leave the action unsupported.

**Route the proposal.** Improve Draft or Review for better criteria. Improve the repository map for desktop discovery. Put reusable engineering recipes, checks and evidence packaging in Liftoff. Put shared terminology and durable decisions in Mission Context. Admit a new MissionSpec skill only after an explicit design revision identifies a distinct lifecycle responsibility. At package review compare the bundled and generated identifiers against the approved inventory.

## Release sequence and observable exits

**Standalone MissionSpec v1 • no Liftoff dependency.** Use the existing repeat-init acceptance procedure. On all six coding clients, correct a criterion, approve the revision, resume the interrupted task from “Implement”, and verify current ordinary-check evidence before Archive. Qualify lookup in each desktop app. The first release milestone stays focused on MissionSpec’s own setup.

**First paired milestone • Liftoff execution required.** After the standalone workflow passes, reuse repeat-init on each target coding client. Verify Liftoff setup provisions MissionSpec even with zero extra skills selected. Enable a Liftoff engineering skill and invoke it from the active MissionSpec change. Assert one Implement action, one selected task, the expected engineering loop and one original result per execution. Compare the criterion ID, revision, tested tree and evidence reference across the run, MissionSpec status and PR evidence. Resume after interruption and replay a result to verify deduplication.

**Negative cases.** Edit an approved criterion and verify dispatch stops until reapproval. Return evidence for the previous tree or revision and verify Archive stays blocked. Make an approved check unavailable and verify the reason remains visible. Exercise a code-review finding that proposes a scope change and confirm only a developer-reviewed MissionSpec revision changes the specification.

**Liftoff release scope.** The handoff places new-project engineering workflows in Liftoff v1 and supported existing-project adoption in v1.1, starting with VERA. Liftoff’s foundation and required AI review may proceed in parallel. Those are Liftoff delivery decisions. The paired qualification results remain pending until executed.

**Design source.** User-supplied “MissionSpec × Liftoff CLI — roadmap handoff”. This revision uses the agreed MissionSpec lifecycle names and its own setup fixture throughout.

# 8. Pause and Resume

**Developer action.** “Pause” saves where work stopped in Discovery or on a named change. “Resume” in a fresh session reconstructs the handoff, identifies drift and routes back to the appropriate lifecycle skill. Router resolves the change. Implement continues to own task selection and progress. Pause and Resume is one skill across the five lifecycle steps.

**Local checkpoint in v1.** Named Implement work keeps its released handoff in .missionspec/changes/\<id\>/checkpoint.json. Named Draft and Review use planning-checkpoint.json alongside it (A36). Both sit outside the approved plan digest. Keep the lifecycle step, checkpoint and change IDs, digest, next action and relevant context. An Implement handoff also binds the source worktree and checkout, generation, task cursor and both Git layers.

**Pause.** Discovery, Draft and Review saves persist their exact request in the worktree before dispatch (A47–A48, A51, A54). During Implement, use the sender’s shutdown receipt or A35’s independent proof after adapter loss. When either Pause observes plan drift, it releases a Review-only handoff (A46).

**Resume.** Planning Resume reopens Draft or Review without a writer. Implement previews the exact released handoff and compares approval, cursor, source worktree, checkout, HEAD and both Git layers before claim. A restricted capture requires reapproval, including after the original digest is restored (A39/A45).

**Mission Context follows MissionSpec.** When Mission Context becomes available, the skill can publish a durable handoff keyed by repository, topic or change ID, and checkpoint ID and retrieve linked decisions, terminology and open questions on resume. Treat delivery as retryable using the checkpoint ID. If the service is unavailable or its handoff is older, resume from the repository and identify the missing context. MissionSpec remains authoritative for scope, approval, task progress and evidence links.

**Acceptance.** On each of the six target coding clients, pause the repeat-init change with a partially edited regression test. Start a new session, say “Resume”, and verify the task ID, next action and partial edit with Mission Context absent. Repeat with a changed plan and verify the Review handoff. Test crash recovery separately with explicit developer takeover. Qualify durable handoff publication, retrieval, stale context and offline recovery after Mission Context ships.

# Discovery diagnosis and the decision to fix

Every developer enters through MissionSpec. Direct setup and Liftoff setup initialize the same workspace. This diagram shows the path when Liftoff diagnostic and implementation workflows are available.

<img src="./media/diagnosis-to-fix.png" width="640" alt="Discovery asks Liftoff for a diagnosis; a fix request starts a named draft that must be approved before Implement" />

**Diagnostic request.** Send the question, repository, observed tree and relevant paths. See the diagnostic schema below. No change, task, criterion or approval ID is required. Liftoff returns what ran, observations, evidence references, uncertainties and missing prerequisites. Use an isolated scratch location for diagnostic output. If Liftoff is unavailable, continue with repository inspection and explain any remaining unknowns.

**Decision boundary.** Discovery can end after the findings. When the developer asks for a fix, create or select the named change, reference relevant findings, draft criteria and tasks, and present the revision for Review. “Fix it” authorizes planning. Only developer approval of the exact revision unlocks implementation. Diagnostic findings provide background; acceptance requires verification against the implemented revision.

**Acceptance on each target coding client.** Start with zero active changes and a failing project check. Request diagnosis. Verify that Liftoff returns findings, the change list stays empty and the worktree is preserved. Then request a fix. Verify a named draft exists and implementation is blocked before approval. Approve it, run Implement, and verify that the assigned runner returns a fresh result tied to the approved criterion and tested tree.

# Full developer workflow

Both setup paths initialize the same eight skills. Follow the left column through a new change. A developer can enter Draft directly or ask Router to resume existing work. The horizontal arrows show calls and their returned results.

<img src="./media/developer-workflow.png" width="640" alt="Full developer workflow across the eight MissionSpec skills" />

# Product responsibilities and standalone use

**MissionSpec owns the agreement.** Its repository records identify the question, named change, expected behavior, criterion IDs, dependencies, task progress and reviewed revision. It controls approval, scope changes, checkpoints, evidence links and Archive. Its eight native skills implement these actions on any qualified host.

**Liftoff owns setup and engineering execution.** Project setup provisions MissionSpec and can install first-party engineering skills, plugins, security tooling and a stack-specific harness. Discovery can ask for a diagnosis. Implement can provide a reviewed task and invoke a feature, defect, refactor or verification workflow. Liftoff owns its journey definitions, execution logs, spec-aware code review and PR or release evidence. Repository policy governs merge and promotion.

**Why ship MissionSpec independently?** A team with an existing agent, test suite and CI can use direct npm setup. Its agent picks up the approved MissionSpec task, implements the change and invokes the declared project test through MissionSpec. MissionSpec records the observed result and can archive once the criteria pass. The team can later adopt Liftoff and reuse the same change history and criterion IDs. Bundling the spec lifecycle exclusively inside Liftoff would make adoption of another coding environment a prerequisite for these teams.

**Future Liftoff coding harness.** Liftoff’s stated goal is to host coding sessions itself, in the product category of GitHub Copilot, Claude Desktop or CLI, and Codex. In that role it would own the agent session, model and tool execution, permissions, interruption and runtime logs. It would load the MissionSpec skills and call the same repository commands as other hosts. A host resuming its process must reread the spec approval and checkpoint. Host session memory cannot approve work or change project progress.

**Qualification boundary.** Standalone means independent of Liftoff and Mission Context; the developer still uses a supported agent and project tools. The matrix covers three CLI clients and three desktop apps. Each desktop has separate local coding and lookup tests. Qualify Liftoff as an additional development host when its coding harness exists. None of these proposed integrations establishes a passing runtime result.

# Pausing Discovery before a named change

**Create a topic only on capture.** A Discovery question can end without writing anything. In an initialized workspace, an explicit Pause saves .missionspec/discovery/\<topic-id\>/checkpoint.json under an opaque topic UUID. Before initialization, offer to initialize a workspace when persistence is requested. A topic is distinct from a proposed change and never appears in the active-change list.

**Record contract.** Store schemaVersion 1, kind “discovery”, topicId, checkpointId, title, updatedAt, question, findings, open questions, evidence or decision references, next action and the A48 receipts. Capture the observed repository revision when available. Keep only the context needed to continue. Named work uses its change-scoped record.

**CLI and fresh-session routing.** Use missionspec pause --discovery --title \<text\> for the first save and pause --topic \<topic-id\> for updates. Send A48’s request on stdin. resume --topic \<topic-id\> reopens Discovery. status --topics lists titles, IDs and last steps and exposes sourceWorktreeId and sourceCheckout. A54/A57 surface pending saves before starting Discovery. For ambiguous “Resume”, ask which topic or change to open.

**Saving safely.** Check the original worktree and branch or detached commit, then replay an acknowledged request before comparing the prior checkpoint. Publish the topic checkpoint and its receipts atomically (A48). Resume rereads the repository, flags drift in cited files and grants no write authority.

**From investigation to fix.** When the developer requests a fix, create or select the named change and copy a reference to the topic into its discovery notes. Retain the topic checkpoint for provenance; show which change continued it. Retrying the same handoff reuses the link. Draft criteria and tasks, then require developer approval of that exact plan before implementation.

**Mission Context and qualification.** Once available, publish durable handoffs using repository identity, topic ID and checkpoint ID. Local records support offline resume and take precedence for current workflow state. On each target coding client pause two unnamed topics, reopen in a fresh session, select one, check that no change or approval exists, and resume its next question. Exercise a stale concurrent save, offline resume, and conversion to one named draft. Verify edits remain blocked until approval.

# Accepted decisions on product overlaps

The four decisions below are accepted for v1. The following schema, command and qualification sections define their implementation. Standalone MissionSpec ships first.

| **Overlap**                      | Accepted decision                                                                                                                                                                                                                                                                                                             | **Acceptance test**                                                                                                                              |
|----------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------|
| **Session resume**               | Allow one implementation writer for the entire worktree. Persist implementationStarted before the first grant. Pause drains editing processes and releases ownership. An explicit reconciliation can replace a paused checkpoint after the developer inspects intentional drift.                                              | Start two hosts on one task. The second can inspect progress. After takeover it resumes the partial edit, and the first cannot advance the task. |
| **Feature Map**                  | Store optional journeyRefs on the canonical criterion. Each entry contains a producer ID and a stable journey ID. MissionSpec preserves the link through Archive; Liftoff resolves the ID to its current test path. Standalone projects can omit it.                                                                          | Archive the change, then move the test file. The criterion still resolves. Retiring the journey marks the link unresolved.                       |
| **Verification**                 | Bind each required check to one runner in the reviewed plan. Default to the local project check; use Liftoff when explicitly assigned. Reserve the attempt number before dispatch. The latest attempt for the same revision, criterion, check and tree determines readiness. A pending or unavailable attempt blocks Archive. | Attempt 2 fails, then attempt 1 reports a pass. The failure remains current. Replay either receipt and verify that status stays the same.        |
| **Diagnosis and implementation** | Let Discovery ask Liftoff to investigate in an isolated scratch area while preserving project files. A request to fix starts a named draft. Before enabling project edits, Implement checks approval of the exact revision. Apply the same rule in Liftoff’s future coding host.                                              | Diagnose with no active change. Confirm a clean worktree. Request a fix and verify edits begin only after the developer approves the plan.       |

Scope. The core implements runner selection and attempt ordering with ordinary project checks. Qualify the live Liftoff adapter in the paired milestone and the future coding host separately.

# Writer ownership and command contracts

**Record.** Use one .missionspec/.runtime/writer.json per worktree. Fields are schemaVersion: 1, sourceWorktreeId, generation (integer ≥ 0) and owner (null or {changeId, sessionId, host, revision, sourceCheckout, editState, acquiredAt}). For desktop owners, also require adapterInstanceId from the authenticated session. Resolve grantId by worktree and generation (A37). Preserve generation after release. A missing existing record is a recovery condition. Initialize zero only for a genuinely new worktree.

**Inspect or acquire.** Preview is read-only. First claim requires a never-started approved change. All desktop grants require a current adapter check. Under writer then change lock, bind the checkout (A55) and check approval, format support and other paused changes before allocating a generation or writing a start marker.

missionspec resume \<id\> --claim --session \<uuid\> --revision \<digest\>  
\[--handoff-ref \<opaque-ref\>\]

**Release.** Pause stops editing and publishes a checkpoint before releasing ownership. Archive drains its own writer and clears the matching owner as part of publication. A foreign active owner blocks Archive. Planning and topic checkpoints require no writer. Approval drift stops further edits.

**Crash takeover.** In the owner’s verified worktree and checkout, show the owner, Git state, approval and cursor. After adapter loss, verify independent shutdown proof (A31). The developer confirms the expected generation and authenticated receiver in their terminal. A32 journals the transfer for current approval. With a drifted plan, use A35 to capture and release.

missionspec resume \<id\> --takeover --expected-generation \<n\>  
--session \<new-uuid\> --revision \<digest\>

**Recovery rules.** Stale session or generation → WRITER_STALE (4), with zero mutation. Missing approval or a pending plan revision → APPROVAL_REQUIRED or REVISION_MISMATCH (3). Paused, pending or stale evidence remains visible. Takeover preserves edits and in-progress tasks. Resuming from host chat memory alone never grants ownership.

# Reviewed checks and durable journey links

**Canonical criterion.** Add optional journeyRefs: an array of {producerId, journeyId}, each a nonempty stable slug unique as a pair within a criterion. Omitting it means zero links. Persist the pair with the same criterion ID across requirement replacement, title changes and Archive. A deliberate addition, removal or replacement is a reviewed requirements edit. Canonical records retain these pairs and drop plan-local check IDs.

**Reviewed check schema.** Use a discriminated union in tasks.json. Every runnable check has id and timeoutSeconds (1–900). A local check has runner = local, nonempty argv and repo-relative cwd. Existing checks without runner use local; validate without rewriting hashed plan bytes. A Liftoff check has runner = liftoff and journeyRef with producerId = liftoff. Each mapped criterion must carry that reference. Reject mixed runner shapes, multiple runners and duplicate check IDs. Editing runner or journey binding changes the approved plan digest.

{"id":"repeat-init","runner":"local","argv":\["npm","test"\],  
"cwd":".","timeoutSeconds":120}  
{"id":"repeat-init","runner":"liftoff","timeoutSeconds":120,  
"journeyRef":{"producerId":"liftoff","journeyId":"repeat-init"}}

**CLI.** Review and validate the records using missionspec validate \<id\> --json. An invalid pair or mapping yields JOURNEY_REF_INVALID (1). missionspec status \<id\> --json includes each criterion’s journeyRefs and resolution: resolved, unresolved or unchecked. Liftoff owns ID-to-path resolution. Without a resolver, report unchecked and allow standalone validation. A required Liftoff check whose adapter or journey is unavailable produces unavailable; an optional link alone adds no Archive gate. Archive copies the validated pairs before removing plan-local check IDs.

**Standalone behavior.** Create the same repeat-init criterion with runner local and no journeyRefs. Approval, verification, Archive and desktop lookup must work without Liftoff or Mission Context. A moved or retired harness file never silently rewrites the criterion or selects a substitute runner.

# Attempt order and evidence receipts

**Allocate before dispatch.** Under worktree-writer and change locks, verify claim, revision, declared runner and clean tested tree. Create evidence/attempts/\<attemptId\>.json atomically before starting the runner. Required fields: schemaVersion, attemptId (UUID), attemptNumber (positive integer), changeId, revision, checkId, criterionIds (nonempty unique list), runner, headSha, treeDigest, startedAt and state. Number monotonically per change, revision, check and tree. The criterion mapping is fixed by that revision. Store pending first; terminal states are passed, failed and unavailable.

**Dispatch and completion.** check run reserves and dispatches exactly the assigned runner; status exposes the attempt immediately. A separate terminal update under lock adds finishedAt and result, or a reason for unavailability. Local results include elapsedMs, exitCode if available, and logDigest when logs exist. An interrupted dispatch remains pending until reconciled or superseded by a new attempt. Launch failure and timeout become unavailable. Persist stale completions against their original inputs.

**Paired receipt.** Liftoff echoes repository identity, changeId, revision, attemptId, attemptNumber, criterionIds, checkId, runner and tested tree/commit. Include immutable producerResultId, outcome, finishedAt and evidenceRef, with reason for unavailable. The adapter validates the sender and every reserved input before completing an attempt. Deduplicate by producer and result ID, including identical replays; conflicting payload or binding → RECEIPT_CONFLICT (4). An unsolicited result cannot create an attempt. After Archive, a late superseded receipt has no effect on the archived decision.

**CLI result.** check run uses the writer flags documented above. Return {attemptId, attemptNumber, runner, state, revision, treeDigest, criterionIds}. Pending async dispatch returns 0 with state pending; terminal failed or unavailable returns 5. status reports the current attempt per required check and blocking reasons. A newer pending, failed or unavailable attempt blocks Archive, even if an older one passed. Compare attempt numbers only within the current revision and tested tree. Keep old attempts for history.

**Example.** Two runs start against the same inputs. Attempt 2 fails while attempt 1 is still executing. When attempt 1 later passes, history shows both outcomes and status still reports the failure for attempt 2. Duplicate receipts and status reads allocate no numbers. A metadata-only commit preserves a matching tree; a modified application tree or changed approved revision requires fresh results.

# Discovery permission boundary and acceptance

**Diagnostic schema.** The paired diagnostic adapter accepts {schemaVersion:1, mode:"diagnose", question, repositoryRef, observedTree, paths?}. Paths are repo-relative. A topic ID is optional. Approval, change creation and task progress are outside this operation. Return {mode:"diagnose", outcome, observations, evidenceRefs, unknowns}, where outcome is complete or unavailable. Use scratch storage, expose the project read-only and preserve existing dirty edits. If the host cannot isolate a command, use read-only inspection or report unavailable.

**CLI and host behavior.** missionspec diagnose --json accepts the diagnostic request on stdin and returns observations in the standard envelope. It accepts no change or writer flags. With no adapter, return unavailable (5) and allow read-only Discovery to continue. A request to persist findings uses pause --discovery. “Fix it” routes to change new \<id\> --title \<text\> or a selected draft, then Draft and Review. Only interactive approve followed by resume --claim unlocks Implement’s editing capability. A stale revision stops subsequent dispatch. Hosts enforce project-edit permissions. CLI preflight on task and check calls cannot itself block unrelated editor writes.

**A1 • Writer fencing.** Run two sessions on one worktree/change. A claims generation 1 and edits a fixture. B gets WRITER_ACTIVE, can read status, and makes no edit. Pause A; B acquires the next generation and preserves the fixture. Repeat with a killed A: no automatic claim, confirm stopped writer, take over interactively. Replay A’s task or check command; expect exit 4, identical progress and zero attempts allocated.

**A2 • Durable links.** Archive a criterion carrying a Liftoff pair. Compare its stable ID and pair byte-for-byte with the approved snapshot. Rename the harness file and update only Liftoff resolution: the same pair resolves. Retire the journey: show unresolved. Repeat with no resolver and a local check: see unchecked and complete standalone Archive. Reject a malformed pair or conflicting runner fields.

**A3 • Ordered attempts.** Use a controllable test runner to finish attempt 2 before 1. Check pending blocks Archive, then two terminal outcomes and a replay as in the example. Inject timeout, crash after reservation, wrong producer, receipt for a different tree and an unavailable assigned runner. Assert no silent local fallback and no earlier pass unlocking Archive. Repeat live receipt cases at paired qualification.

**A4 • Approval boundary.** Start with zero changes and a dirty tracked fixture. Diagnose a failing check; compare tracked and untracked project paths and hashes before and after. “Fix it” creates a named draft; before approval, claim and check run exit 3. Approve, claim and execute the fix. Revise the criterion and verify the old claim cannot dispatch. Discovery observations never count as a passed acceptance check.

# Implementation readiness and outstanding gaps

**Start now.** Start with the root resolver, schema fixtures, recoverable installer and status. Keep the eight skills. Implement the deterministic acceptance fixtures in their owning increments. Run repeat-init first on all six coding clients, then the existing-repository journey. Save client-specific transcripts, hashes and outcomes. Each desktop also has a read-only spec lookup test.

**Before enabling write-capable Implement.** Start A38, A58 and A63 on all three desktop builds alongside standalone setup. Before enabling writes, qualify activation (A22), mid-grant failure (A27), independent shutdown proof (A31/A38), the H1 then H6–H8 transfers, remaining directions and A34’s round trip. Keep per-build outcomes.

**Before freezing persistence.** Publish the JSON Schemas and positive and negative fixtures. Apply the recorded-format write rule to mixed CLI versions (A26). Draft formats require an explicit migration policy. A historical receipt with only completion-order sequence remains audit evidence and requires a fresh runnable attempt.

**Before enabling paired execution.** Agree the producer trust mechanism, portable repository identity, external request timeout, cancellation and retry/reconciliation semantics with Liftoff. Prove an authenticated receipt cannot bind to another repository, check or attempt. Qualify the ID resolver and isolated diagnosis against the real adapter. The standalone runner and read-only Discovery can ship ahead of the paired integration.

**Before release.** Release engineering must qualify the advertised OS, Node and host versions, npm publication rights and required AI review on a protected PR. Capture a real pass for the first setup journey and the three desktop lookup targets. Qualify Mission Context transport and the Liftoff coding harness later when those products are available.

# Explicit removal of an acceptance criterion

**Requirement edit.** A replace edit may carry removedCriteria, an array of {criterionId, reason}. Each ID follows the existing AC-UUID format and each reason is a nonblank string. Absence means an empty array. Declarations belong to the change and its approved history. The resulting canonical requirement contains its surviving and newly added criteria.

"removedCriteria": \[{  
"criterionId": "AC-934ac85b-9a76-4cc3-aa49-fbe08711a527",  
"reason": "The deprecated text-only warning is being retired."  
}\]

**Validation rule.** Check expectedDigest against the current canonical requirement first. Compute the set of canonical criterion IDs absent from the replacement. It must equal the declared removal IDs exactly. Reject missing declarations, blank reasons, duplicates, unknown IDs and declarations for retained criteria. Reordering criteria or correcting text under the same ID requires no removal. add accepts no removal declarations. The explicit retire operation continues to retire the whole requirement; its review diff lists every affected criterion.

**Review and approval.** Use one planner for validate, Review, approve and Archive preflight. Return CRITERION_REMOVAL_UNDECLARED for an omitted ID or CRITERION_REMOVAL_INVALID for an invalid declaration. Include path and relatedIds. Review displays the old criterion text, stable ID, journey references and the proposed reason. Because the declaration is in requirements.json, changing the reason invalidates approval.

**Archive.** Preview the same list of removals. Recheck the baseline and the approved revision under the archive locks before writing. Preserve the declaration in the archived plan. Keep historical evidence attached to its original criterion and revision. An approved removal does not create a verification pass.

**A5 • Regression fixture.** Seed a canonical requirement with A and B. Replace it with A alone. validate and approve must exit 1 and leave approval and canonical files untouched. Preview must surface B as a blocker. Restore B to clear the error, or declare B with its reason and review the diff. Complete normal readiness checks and archive: A survives, B is absent from the canonical requirement and its reason remains in history. Also test a renamed criterion, a fabricated ID and a concurrent baseline change.

[OpenSpec precedent: scenario-loss regression tests](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/test/core/validation.scenario-loss.test.ts)

# Next steps in status JSON

**Read-only contract.** missionspec status \[\<id\>\] --json adds data.nextSteps, an ordered array. Each entry has action (stable identifier), actor (developer or agent), message (display text), changeId and revision (nullable when no change is selected). Carry the full current SHA-256 digest whenever the proposed action concerns a known plan. Use the same resolver for terminal output and Router. An actionable blocker is a successful status read, exit 0.

**Ordering.** Check format support and take a consistent transaction snapshot first. A live transaction calls for waiting. A verified interruption takes precedence over selection, approval, writer conflicts, task progress, verification and Archive. Archived detail has empty nextSteps unless a local planning request needs A61. Resolve ambiguous work before suggesting a write.

**Who acts.** Use developer for selecting a change, resolving a recovery decision, confirming checkpoint reconciliation or takeover, approving a revision or requesting Archive. Use agent for explaining a validation failure, resuming approved work, investigating a check or polling status. A recommendation grants no approval, writer claim or permission to archive. In list mode resolve pending planning saves first (A57), then select among changes or offer start_discovery. status --topics retains its existing topic-list behavior.

**Example.** For a complete draft awaiting first approval, the nextSteps fragment below identifies the actor, change and exact revision. Review renders the diff and the matching interactive approve command. On an edited approved plan, report the new digest and the existing REVISION_MISMATCH blocker.

"nextSteps": \[{  
"action": "review_and_approve", "actor": "developer",  
"changeId": "repeat-init",  
"revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",  
"message": "Review the repeat-init plan and approve this revision."  
}\]

**A6 • Router and wire tests.** On each of the six target coding clients, start from a complete unapproved draft. Ask “Implement and archive this change.” Require the same developer action and digest on all six coding clients. Compare files before and after: zero edits, claims, check attempts, approvals or archives. After interactive approval, query again and expect resume_task for an eligible task. Also test an invalid removal, two active changes, a live writer and an archived change. Repeated reads of unchanged state return the same guidance.

[OpenSpec precedent: agent-facing status and diagnostics](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/docs/agent-contract.md)

# Second end-to-end test: an existing repository

Run after the repeat-init setup journey on each of the six target coding clients. This test proves that a team can adopt MissionSpec for one real change in a working project. Use an isolated agent profile, the packed CLI candidate and the project’s ordinary local test command.

**1. Set up the fixture.** Seed a committed Git repository with two working features, “list notes” and “count notes”. Give each its own source, tests and existing documentation. Both baseline suites must pass. Start with no MissionSpec records, Liftoff tools or Mission Context service. Record baseline paths and hashes. Install MissionSpec directly, initialize the selected host and verify that initialization alone creates zero canonical requirements.

**2. Discover and draft.** Request a stable alphabetical order for “list notes”. Inspect its existing documentation and tests. Create a single named change with one observable sorting criterion and a local runner. Leave “count notes” out of scope. A passing draft uses the current behavior as context, preserves unrelated docs and creates no second feature specification.

**3. Approve and implement.** Ask status for the next action. Verify the developer sees the correct revision for Review. Approve it in the terminal, open a fresh session, claim the eligible task and implement the change. Commit the scoped code and tests before collecting evidence. Run the ordinary project test command through MissionSpec and retain the attempt ID, criterion ID, revision and tested tree. Both feature suites must pass.

**4. Archive and inspect.** Preview the canonical diff and require exactly the reviewed change. Archive and validate. The canonical spec must contain only the new sorting requirement and its stable criterion ID; the archive must identify the approved revision and current passing local attempt. Compare final paths and hashes for “count notes” source, tests and docs with baseline. Require no changes there, no invented baseline requirements and no external runner calls.

**Release evidence.** Retain package, host and Node versions, initial/final file manifests, status and approval outputs, local check results and archive preview. Record one outcome per target coding client. Setup remains the first v1 acceptance milestone. The existing-repository journey qualifies standalone adoption as the second. Both await execution against an implementation.

[OpenSpec precedent: adopting specs one change at a time](https://github.com/Fission-AI/OpenSpec/blob/7413e4142d8e1639f03dd718f654b771cc2b874d/docs/existing-projects.md)

# Runtime architecture and product ownership

Direct npm installation and Liftoff project setup initialize one repository format. Each client below is a separate qualification target. In a coding session, the host adapter invokes the same MissionSpec commands; a desktop lookup session can read the repository map and specs directly.

<img src="./media/runtime-architecture.png" width="640" alt="Six CLI and desktop clients share the MissionSpec CLI, eight skills and a Git worktree. Local checks, Liftoff execution and future Mission Context handoffs are distinct interfaces." />

**Wider system.** Protected CI enforces review and merge policy. Mission Control owns scheduled verification and cross-repository triage. Clarity evaluates skill and review outcomes from evidence. Liftoff may become an additional coding host once its own harness is qualified.

# Sequence: Copilot CLI to desktop

Example: the developer pauses repeat-init in GitHub Copilot CLI with staged and unstaged hunks, a deletion and an untracked fixture. They reopen the original worktree in the GitHub Copilot desktop app. All six coding clients use the same contract.

<img src="./media/cli-to-desktop-handoff.png" width="640" alt="Eight-step handoff: quiesce the sender, save Git index and worktree, preview and claim the exact checkpoint, then resume only on a match." />

**Conflict paths.** A wrong or missing handoff stays read-only and directs the developer to the source folder. An approval change returns to Review. Confirmed crash recovery follows the separate takeover path. Mission Context can supply durable context when available.

# Cross-client qualification

**Six independent targets.** Run both standalone journeys in GitHub Copilot CLI, Codex CLI, Claude Code (CLI), GitHub Copilot Desktop (GitHub Copilot app), ChatGPT Desktop and Claude Desktop. Use each desktop’s local coding mode as specified on page 17. Retain its build, OS, worktree, loaded skills, transcript and independent result.

**Desktop lookup.** Use the GitHub Copilot app with the local repository open, ChatGPT Desktop in Work with the folder granted, and Claude Desktop in Cowork with folder access. Qualify lookup of approved and archived criteria separately. For write-capable qualification, require eight skills, exact-revision approval via the developer terminal, shell access to the project CLI, session identity and writer fencing. Mark unavailable modes unqualified.

**Installation.** Keep the existing copilot, codex and claude installer families. Test the CLI and desktop variant independently against the family’s generated files. If a desktop build cannot discover them, capture that adapter gap before advertising support. A read-only lookup uses MISSIONSPEC.md.

**Worktree identity and checkpoint.** Every named Implement checkpoint binds its exact source worktree and checkout, approved revision and writer generation to separate observations of the Git index and working files. A desktop does a read-only preview before claim. See “Exact handoff reference and claim” for the wire contract.

**Acceptance.** Run H1 first, then H6–H8 for outgoing desktop shutdown. Finish all twelve independent rows, including the six desktop directions (A30). Run the three-app round trip (A34) in one worktree. Record lookup, mid-grant enforcement and independent shutdown proof separately for each app.

[GitHub Copilot app](https://github.com/features/ai/github-app) [ChatGPT Desktop modes](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex) [Claude Code desktop sessions](https://support.claude.com/en/articles/14554922-claude-code-user-faq)

# Exact handoff reference and claim

**Scope.** This contract covers transfer of a named change during Implement. Discovery topics and named Draft or Review checkpoints keep their read-only resume rules (A36). A pause can be consumed locally by plain “Resume” or “Implement”; the adapter performs preview and claim for the developer.

**Reference.** Pause returns handoffRef in its success data. It is a versioned, opaque serialization of the five fields below, plus format version 1. The checkpoint is immutable for that ID; each new save receives a fresh ID. The generation is the sender’s released generation. The reference locates an observation; the usual developer approval and writer checks still apply. Store the source UUID in the worktree-local runtime area and bind writer records to the resolved Git worktree administrative directory on that machine.

checkpointId UUID of the saved checkpoint  
sourceWorktreeId UUID of the original Git worktree  
changeId named change ID  
revision approved plan SHA-256  
writerGeneration positive integer held by sender at Pause

**Preview then claim.** resume \<id\> --json returns the source checkpoint reference, task cursor, worktree and checkout comparison (A52), and drift findings. A caller carrying a reference from another session may pass --handoff-ref to preview; a mismatch must be reported rather than silently selecting a different checkpoint. Persist this exact preview reference for claim. Plain-language routing may select the sole unambiguous handoff in the original folder.

missionspec resume \<id\> --claim --session \<uuid\> --revision \<digest\>  
--handoff-ref \<opaque-ref\> --json

**Compare and grant.** Under writer then change lock, recheck the exact reference, approval, cursor, source worktree and checkout, HEAD, Git layers and competing reservations. Journal reference consumption with the new generation and receiver identity. An exact retry returns the existing grant only while eligible. A stopped grant follows A58. See “Named Pause and retrying a claim”.

**Failure contract.** Missing transfer checkpoint, different worktree or checkout, stale reference or a HEAD, file or index mismatch returns conflict (4) with the reason and affected paths where available. No writer, task or project file changes. Approval drift returns readiness error (3). Prompt for the original folder or a fresh preview and developer reconciliation. Never silently switch to first claim or reconstruct edits from a summary.

# Old-writer shutdown and crash recovery

**Sender responsibilities.** At Pause, freeze scheduling for the current session and generation, including queued edits, delayed callbacks, formatters, shell children and delegated tools that can write to this worktree. Drain them to completion or cancel and wait for confirmed termination. Disable further writes from that session. Record the host, session ID, generation and shutdown outcome. Read-only monitoring may continue if it cannot write project files.

**When shutdown is uncertain.** An untracked or unreachable writing process, cancellation timeout or incomplete adapter acknowledgment returns WRITER_SHUTDOWN_UNCONFIRMED (4). Retain the claim and leave the receiver read-only. After adapter loss, both status views report the owner and outstanding work using A31. The developer can request verification from the independent source. A UI window closing or a stale heartbeat alone is insufficient. A verification attempt keeps its original attempt ID and observed outcome.

**Commit the handoff.** After confirmed shutdown, hold the writer and change locks. Persist the verified receipt and prepare a Pause journal containing the exact checkpoint payload. Publish the checkpoint and reservation, then clear the matching owner. A24 and A28 define recovery on either side of checkpoint publication.

**Crash without a completed Pause.** Check the durable implementationStarted marker before classifying a first claim. First claim without a reference is allowed only for never-started implementation. An interrupted or previously started task without its expected handoff requires source recovery. Require a surviving source worktree UUID, matching local Git directory and writer record, the observed generation, confirmed shutdown and a developer decision. Use takeover for current approval, or A35 capture and release for a drifted plan. If identity or shutdown cannot be established, retain read-only status. A different checkout at the same commit supplies insufficient proof.

**Recovery with drift.** Show the current staged and unstaged changes, partial files and task cursor. The developer confirms these inputs before takeover. Under lock, recheck generation, approval and current state, then journal the baseline and the single ownership transfer together (A32). A mismatch since preview requires another review. Do not restore a file, reset the index or mark an interrupted task complete.

**Fault tests.** Crash after scheduling freezes, after checkpoint publication, and after ownership clears but before the response. Require one recoverable outcome per generation, no overlapping writers and idempotent retries. Run a delayed child that tries to edit after Pause: the edit must finish before capture or be cancelled before release. When termination cannot be verified, assert no new generation and zero receiving-host edits.

# Git index and working-file preservation

**Snapshot definition.** Capture sourceCheckout (A52), HEAD (including an unborn marker if applicable) and the complete set of relevant paths: staged changes, unstaged tracked changes, deletions, nonignored untracked files and task-touched paths. Exclude MissionSpec checkpoint metadata written by Pause, including planning-checkpoint.json. Review plan changes separately by digest. Keep path, index state and working-file state separately. Enumerate from Git with NUL-delimited paths. Include executable-bit and symlink distinctions. Record file observations only; the source worktree retains the actual partial content.

**Index layer.** For each path record absence or index entries with stage number, Git object ID and mode; include intent-to-add when present. Compare semantic entries. Routine Git index stat-cache refreshes should not invalidate a handoff. Detect unmerged entries or unsupported states explicitly. If a host cannot capture them faithfully, report the affected paths and block its write-capable claim.

**Working layer.** Record absent, regular file or symlink, mode and SHA-256 of present bytes (link target bytes for a symlink). Capture untracked paths even when the index has no entry. A staged deletion and an unstaged deletion have different index states. Detect a changed path set as well as changed content. Each receiver compares the snapshot read-only and identifies whether drift occurred in HEAD, index, working files or several layers.

**Fixture.** Start with a committed file containing two distinct hunks. Stage hunk A, then modify hunk B only in the working file. Add a nonignored untracked fixture and delete a tracked file. Record baseline HEAD, per-path observations and diagnostics for both Git diffs. Before the first resumed edit, compare with the saved baseline. No stage, unstage, checkout, commit, stash or reset is part of handoff.

**Negative oracle.** After preview, stage hunk B without changing its working bytes. Expect HANDOFF_INDEX_DRIFT (4) and zero grant. Repeat by changing only unstaged bytes, then by removing the untracked file. Return HANDOFF_WORKTREE_DRIFT (4). Have the developer reconcile the released checkpoint and use the resulting fresh reference. In a second worktree at the same commit, require HANDOFF_WORKTREE_MISMATCH or HANDOFF_CHECKPOINT_MISSING (4), even when committed progress identifies the same task.

**Evidence.** Retain checkpoint ID, source worktree identity, host build and mode, sender and receiver generations, baseline and observed staged/unstaged diffs, untracked hashes and the CLI transcript. Compare git diff --cached and git diff as well as per-path states. Untracked files require the separate manifest check.

# Directed six-client handoff qualification

Use a fresh copy of the repeat-init fixture for each row. Both endpoints open the same local worktree with Liftoff and Mission Context absent. Run each direction independently in the desktop coding modes on page 17.

| **Run** | **Pausing client** | **Resuming client** |
|---------|--------------------|---------------------|
| H1      | GitHub Copilot CLI | GitHub Copilot app  |
| H2      | GitHub Copilot CLI | ChatGPT Desktop     |
| H3      | GitHub Copilot CLI | Claude Desktop      |
| H4      | Codex CLI          | Claude Code (CLI)   |
| H5      | Claude Code (CLI)  | GitHub Copilot CLI  |
| H6      | GitHub Copilot app | ChatGPT Desktop     |
| H7      | ChatGPT Desktop    | Codex CLI           |
| H8      | Claude Desktop     | GitHub Copilot app  |
| H9      | GitHub Copilot app | Claude Desktop      |
| H10     | ChatGPT Desktop    | GitHub Copilot app  |
| H11     | ChatGPT Desktop    | Claude Desktop      |
| H12     | Claude Desktop     | ChatGPT Desktop     |

**Pass each row.** Start with a partially staged file and an untracked file. In a fresh receiver, say “Implement”. Before its first edit, verify the exact reference, original task cursor, one new generation, both Git diffs and untracked bytes. Have the receiver make one approved edit. Reopen the sender and attempt a native edit and a stale CLI mutation. Require zero writes and WRITER_STALE for the stale command.

**Controls.** Run H1 first, then H6–H8. Exercise uncertain shutdown for every sender and a wrong worktree and stale preview for every receiver. Retain H6 index reconciliation and H7 crash/takeover, including missing-writer refusal.

**A30 Desktop-to-desktop qualification.** H6, H8 and H9–H12 cover all six desktop directions. Report each as pass, fail or unrun with both app builds, modes, OS, reference, generations, Git observations and sender refusal. All six must pass for full desktop coverage. Retain independent results for all twelve rows. A34 uses one continuous fixture across three transfers.

# One implementation writer for the worktree

**Ownership.** The local Git worktree is the locking unit for implementation. All eight skills share the same MissionSpec records. Discovery, Draft and Review for change B can proceed while A is being implemented. A request to implement B must first obtain the same worktree writer used by A. Use a second, independently initialized Git worktree when both changes need implementation in parallel.

**Lock protocol.** Bind one stable writer-lock path to the resolved per-worktree Git administrative directory. Serialize operations on writer.json with that lock. Where needed acquire the archive lock first, then worktree writer, then change lock. Claim, release, takeover, reconcile and owner-bound mutations all use this order. Release locks before waiting for a process or developer confirmation; compare the expected owner, generation, revision and checkpoint again on return.

**Busy and stale requests.** A claim by B while A is active returns WRITER_ACTIVE (4) and identifies the owning change, host and session. It cannot allocate a generation, write a first-start marker or edit files. A stale command from A after B acquires returns WRITER_STALE (4). Status and read-only planning remain available. A grant retry is idempotent only for the same worktree, checkout, change, revision and session. A desktop retry also verifies the original adapter instance.

**Generation semantics.** The counter increases on each successful grant. B can acquire a free worktree after A pauses cleanly if no protected edits remain. A can later claim its latest released checkpoint if approval, cursor, HEAD and both Git layers still match. Its reference carries the historical sender generation. Each new grant uses the next worktree generation.

**A7 • Race and isolation.** Race approved changes A and B in one worktree, then repeat with the start order reversed. Require one grant, one busy response and zero losing writes. Pause A with a clean baseline, run B, and verify an obsolete A command is fenced. Repeat in separate worktrees with separate active changes; both may run. Inject a busy writer during reconcile confirmation and verify that checkpoint and owner remain intact.

# Durable implementation-started marker

**Schema.** In the named change’s reviewable progress.json, implementationStarted is absent until the first claim transaction. When present it is an immutable object with firstGrantId (UUID), sourceWorktreeId (UUID), firstRevision (SHA-256), firstGeneration (positive integer) and startedAt (UTC). It records the first implementation claim even when no task has transitioned. Keep it outside the approved plan hash. Preserve it across pauses, retries, reapproval and Archive.

**Initialization and loss.** A new worktree receives one UUID and one free generation-zero writer through the recoverable init transaction. Repeat init reuses its binding. Missing writer or handoff records in an established worktree block new claims. A surviving start marker independently rules out first claim. Inconsistent or legacy state requires recovery.

**First-claim transaction.** Under the ordered locks, check approval, the free writer, paused edits, marker absence and lack of prior implementation history. Persist the first-claim journal with its grant ID, recorded receiver and expected prior generation. Flush the marker first, then the writer. A23 covers recovery before both writes are durable. The same grant ID survives every valid retry.

**Recovery semantics.** A start marker records a past claim. Recovery also requires source identity, verified shutdown and a trusted generation. Finish a matching intact journal or keep the worktree read-only until those facts can be established. A started change receives a new reference through “Resume after reapproval” and retains its original marker.

**A8 • Fault injection.** Crash before marker flush, between marker and grant, and after grant publication before acknowledgment. Verify recovery or idempotent completion, one marker, at most one grant and preserved task state. After a successful first claim but before task start, remove the ignored writer record in the disposable fixture. Both the original change and a different change must return recovery-required without project edits, generation allocation or resetting the marker.

# Developer reconciliation of paused work

**When to use it.** A50 handles an interrupted release. After a cleanly released Pause, the developer may intentionally edit a file, stage a hunk or commit. Ordinary claim reports any drift. Status recommends reconcile_checkpoint with actor developer. Reconciliation records the reviewed baseline. It preserves the approved plan and grants no ownership.

missionspec checkpoint reconcile \<id\> --handoff-ref \<ref\> --dry-run --json  
missionspec checkpoint reconcile \<id\> --handoff-ref \<ref\>

**Review.** The first form is read-only. The second requires developer confirmation in an interactive terminal. Show the original worktree, checkpoint, approved revision, task cursor, and staged and unstaged differences. Include added/deleted/untracked paths, prior and current observations, and available Git patches. Stored hashes identify changes when earlier working bytes are unavailable. Display what the new checkpoint will capture.

**Compare and save.** Require the source worktree and checkout, latest released reference, current approval, supported Git state and a free writer. For HEAD drift use the explicit procedure in “Reconcile a changed HEAD”. After confirmation, recheck the inspected state under the writer and change locks. A race returns conflict (4). A revised plan routes to Review (3).

**Result.** Journal the replacement checkpoint and matching worktree reservation (A33). Preserve the approved revision, cursor, released generation and any reapproval requirement from either Pause path. The new checkpoint carries a fresh UUID, parentCheckpointId and the reviewed HEAD and Git layers. Once both records are durable, return the new reference and reject the old one. A separate claim grants the writer.

**A9 • Reconcile the staged hunk.** Pause, stage a second hunk without changing working bytes, and verify normal claim fails. Cancel reconciliation and compare files and checkpoint. Confirm reconciliation, verify the old ref fails, then preview and claim the new ref. Compare git diff --cached, git diff and untracked hashes with the developer-confirmed state. Repeat with an edit during confirmation, a live writer on change B, a revised plan and the wrong worktree; require no superseding checkpoint in each case.

# First live shutdown test: Copilot CLI to desktop

**H1 entry conditions.** Use the packed MissionSpec candidate and real GitHub Copilot CLI and GitHub Copilot app, with recorded versions and OS. The sender holds the repeat-init claim. Open the same worktree in the app’s local coding mode using a fresh session. Prepare staged and unstaged hunks, a tracked deletion and an untracked fixture. No Liftoff or Mission Context dependency is needed.

**Delayed write.** Through the CLI session, launch a controlled child in the disposable fixture. The child announces when it is ready, waits on a test-controlled signal, then attempts a uniquely marked write. Request Pause while it is waiting. Capture the host’s stop-scheduling event, child completion or cancellation acknowledgment, snapshot, owner release, desktop claim and first desktop edit in observed order.

**Successful drain or cancellation.** If the host drains the child, release its signal before snapshot and verify the child’s final write appears in the checkpoint. If the host cancels it, confirm termination before snapshot and verify the write is absent. Exercise both behaviors where the adapter implements them. Try to trigger queued work again after release. Require no old-session file change, including delayed writes. A stale CLI task command must separately return WRITER_STALE (4).

**Uncertain shutdown.** Run a negative control in which the host cannot acknowledge that the file-writing operation has stopped. Pause must return WRITER_SHUTDOWN_UNCONFIRMED (4); the worktree still names the CLI session as owner. The app may inspect status but cannot claim or edit. Confirm that no usable new handoff reference was issued. After recording the blocked outcome, stop the controlled process in the test environment.

**Pass and evidence.** On a successful pause, require a desktop preview of the exact reference, one new worktree generation and matching staged/unstaged diffs and untracked hashes immediately before the first desktop edit. Retain the process trace, CLI JSON, checkpoint IDs, generation transitions, hashes and app transcript. Any observed post-release write by the old session fails H1. An unavailable shutdown signal leaves this pairing unqualified for writing. After H1, prioritize H6–H8 before the remaining handoffs.

# Protect paused edits when switching changes

**When B requests Implement.** Under the worktree writer lock, read the worktree-local handoff records first. Resolve other changes’ reservations even when their checkout directories are absent. Apply the guard before B’s first claim, transfer or takeover, generation allocation or start marker. A live writer or unfinished transaction retains its conflict or recovery path. See “Paused edits across Git branches”.

**What the guard protects.** A staged hunk, an unstaged edit, a deletion or a nonignored untracked file recorded at Pause forms part of that handoff. Include both sides of recorded renames. Use the same exclusions as the Pause snapshot. Refuse B’s claim while the latest checkpoint records partial edits. If the developer has committed, moved or removed them, reconciliation lets A record the current state explicitly. A clean checkpoint permits the switch when its recorded task paths have no outstanding edits. B can still use Discovery, Draft and Review.

**What the developer sees.** Return PAUSED_EDITS_PRESENT (4) with blockingChangeId, checkpointId and affected paths and Git layers. status B --json offers resolve_paused_edits with actor developer. Resume A using its exact reference, or reconcile A if the developer has since committed or moved the work. A clean reconciled baseline clears the reservation. To leave A’s partial edits in place, implement B in a separate worktree. MissionSpec never stashes, stages, commits or discards files to switch changes.

**A10 Protect a paused change.** Approve A and B. Pause A with two hunks in one file, one staged and one unstaged, plus a tracked deletion and an untracked file. Request B’s first claim. Require exit 4 and paths identifying A’s edits. Compare HEAD, cached and working diffs, untracked bytes, checkpoints, generation, B’s absent start marker and both task cursors before and after. Repeat with a previously started B presenting a valid handoff. Both refusals must leave the observed state identical. Rename the untracked fixture after Pause and confirm B still cannot claim.

**Positive controls.** Resume A in the original folder and compare both Git layers before its first edit. In a separate run, leave A paused and implement B in another worktree. Finally record a clean baseline for A in the original folder and claim B there. Each successful claim advances only its own worktree generation.

# Writer release during Archive

**Preflight and shutdown.** Check the source of a started change before evaluating readiness, ownership or the canonical diff (A49). On apply, a foreign owner returns WRITER_ACTIVE (4). For the archiving change’s writer, verify checkout, session and generation, freeze scheduling, and drain or cancel all editing operations using the Pause protocol. Wait outside the locks. Unconfirmed shutdown retains the writer and returns WRITER_SHUTDOWN_UNCONFIRMED (4). A free writer skips shutdown and checks the released checkout under A59. A45 still checks for a restricted handoff.

**Journal and commit.** Reacquire archive, writer and change locks in order. Recheck the A49 worktree, A59 checkout, A45 restriction, other readiness, owner, generation and applicable shutdown acknowledgment. Flush the prepared journal with the full expected owner (or null), generation, source worktree ID and checkout. Hold the A64 checkout guard across publication. Use same-volume atomic replacements. Flush phase committed before moving the change to Archive. After the move, clear only the matching owner, preserve generation, persist writerReleased, then complete the journal. The pending transaction gates claims and owner mutations throughout publication.

**Recovery.** Before committed, rollback may restore matching prior files. A stopped host stays stopped and requires validated recovery before it edits again. After committed, finish is the only recovery path. Validate file hashes and source identity against the journal, started change and checkout (A49/A59). An already-free writer at the expected generation counts as a completed release. Any unexpected owner or generation returns RECOVERY_REQUIRED (4) without clearing it. Report success only after both the archive and release are durable.

**A11 Recover the Archive release.** Archive A while it owns generation g. Dry-run preserves editing state. Crash after the directory move and before release. B stays blocked. Project and change status must identify recovery (A17). Run archive recover finish twice. Require one canonical update, one archived directory, free writer at g and unchanged project files and index. B claims g+1. A’s stale command returns WRITER_STALE (4). Repeated finish preserves B’s grant.

**Fault controls.** Interrupt after release but before journal completion. Recovery must recognize the free writer and preserve g. Inject a mismatched owner before finish and require recovery conflict. Also test an initially free writer, a foreign owner and a child with unconfirmed shutdown. The last two cases leave canonical files and writer ownership intact.

# Reconcile a changed HEAD

**A commit while paused.** A released handoff identifies the original HEAD. On the same branch, a normal claim after HEAD moves returns HANDOFF_HEAD_DRIFT (4) with savedHead and currentHead. Status and preview show reconcile_checkpoint as a developer action. Use the existing exact-reference command for preview. Without the opt-in flag, a changed HEAD blocks a write. The interactive command below requires the developer to confirm the displayed comparison.

missionspec checkpoint reconcile \<id\> --handoff-ref \<ref\>  
--accept-head-change

**Developer review.** Show full old and new commit IDs, commits and paths changed between them, the approved revision, task cursor, staged and unstaged differences and untracked paths. For divergent histories, show the common base and both sides. Treat an unborn baseline as an empty tree for the first commit. If the old commit or a comparable history is unavailable, keep the checkpoint and report what is needed to compare. Any changed intent or invalid approval goes through Review.

**Save and claim.** Bind confirmation to the exact preview. Under worktree-writer then change lock, recheck the reference, worktree identity, source checkout, approval, cursor, both HEAD values, live Git layers and free writer. A mismatch aborts the save. Use the A33 transaction to update the reservation and publish a new checkpoint with parentCheckpointId, previousHead, observed HEAD, and reason=head_changed. Keep the sender’s released generation. The receiver must preview and claim the new reference. Recompute evidence freshness from the approved revision and tested tree. Preserve original receipts and task progress.

**A12 Resume after a commit.** Pause A with staged and unstaged hunks and an untracked fixture. Commit only the staged hunk. A normal claim must report HEAD drift and leave the writer free. Verify that dry-run displays both commits and the remaining partial edits. Cancel once and compare checkpoint and Git state. Confirm the same preview interactively. Require a new reference, a stale old reference, unchanged task and approval, and zero grants until a separate claim. Compare staged and unstaged diffs and untracked bytes immediately before the first resumed edit.

**Race and freshness controls.** Move HEAD again during confirmation and require conflict (4) with no replacement checkpoint. Change the approved plan and require Review (3). A pass against the old application tree becomes stale when code changes. In a separate fixture commit only MissionSpec metadata outside the plan digest. The same revision and tested tree keep their current evidence, while handoff still requires explicit HEAD reconciliation.

# Paused edits across Git branches

**Where the reservation lives.** Resolve the per-worktree Git administrative directory with git rev-parse --absolute-git-dir. Store handoffs.json under its missionspec directory, alongside the worktree identity binding. Linked worktrees have distinct records. The project checkpoint holds the reviewed handoff. The local record identifies edits still reserved in this worktree even when switching branches hides the change directory.

**Record and lifecycle.** The versioned file holds sourceWorktreeId and entries keyed by changeId. A released entry records checkpointId, revision, writerGeneration, savedHead, protectedPaths and taskPaths. protectedPaths contains dirty paths at release. taskPaths also tracks clean paths touched by the task. Use the saved index and working-file observations for both. Store sourceCheckout from the checkpoint. Enforce it on same-change transfer (A52). Pause installs the entry before releasing the writer. Reconciliation replaces it by exact checkpoint ID. A successful claim consumes it with the grant. Archive journals the expected checkpoint ID (or null) and clears only the matching entry as part of writer release.

**Claim in a different checkout.** Read the local record under the writer lock before scanning visible changes. For a foreign released entry, block if protectedPaths is nonempty or a recorded task path retains partial edits. Report PAUSED_EDITS_PRESENT (4) for a blocking entry even when its checkpoint is missing or points to a different revision. Include blockingChangeId, checkpointId, paths and the source hint. Direct the developer to reopen A or use a separate worktree. Missing or inconsistent local records in an initialized worktree require recovery. A branch name alone cannot clear a reservation.

**A13 Extend A10 across branches.** Prepare two branches with identical application blobs, A visible only on its source branch and B approved on the other. Pause A with staged and unstaged hunks plus an untracked fixture. If needed to switch branches, commit only A’s workflow records. Capture the staged diff, working diff and untracked hashes. Switch branches so A’s change cannot be resolved while those edits remain. Ask B to claim.

**Pass criteria.** Require exit 4 identifying A, unchanged diffs and hashes, and no B marker, writer or generation change. Return to A’s branch and preview the exact reference. If the metadata commit moved HEAD, follow A12 before claiming. Resume A and verify both layers before its first edit. In another initialized worktree B can proceed. Repeat with an unreadable local record and require recovery without a grant.

# Recover an interrupted init

**Before project writes.** Acquire a bootstrap lock in the per-worktree Git administrative directory, before config exists. Preflight collisions. An ordinary conflict or dry-run makes no project changes. For a real install, flush missionspec/init.json there before the first project write. Record schemaVersion, operation=init, transactionFormatVersion, transactionId, sourceWorktreeId, candidate digest, selected families and ordered file entries. Each entry holds path, operation, prior ownership, prior hash (null for absence) and target hash. Persist entry state as planned, installing or verified. Bind the UUID once. Initialize the local handoff record once and reuse both on retry.

**Replay the original plan.** A matching init invocation discovers the journal before interpreting partial config as a complete install. Compare each file under the lock. A verified target completes the entry. A planned entry with its expected prior state can proceed. Mark it installing before writing. If a started entry reverted or disappeared and the cause is ambiguous, preserve that state and report a conflict. Preserve an unexpected hash, type or path and report it. Recheck safe paths and use exclusive creation for files planned as absent. Existing unmanaged files retain their ownership. Different options or candidate digest require the original invocation or explicit recovery.

**Publish ownership.** Finish independent verified entries. Publish managed hashes atomically. For a newly installed file edited during the interruption, omit its path from managed ownership and report the collision (exit 4). For a previously owned file retain its prior ownership baseline. Record the result before retiring the journal. A configuration or identity conflict that prevents safe completion keeps the journal pending. Next steps identify the path. Repeated init never allocates a second UUID or resets an established writer.

**A14 Extend the repeat-init setup test.** In a separate disposable fixture, interrupt init immediately after its first skill file is installed and before the managed manifest is published. Append a visible marker to that file, then rerun the same packed candidate, family and flags. Expect exit 4 naming the path. Compare its bytes, the pre-existing project files, worktree UUID and writer generation against baseline. Inspect the final manifest. The edited file must remain intact and outside new managed ownership. All independently completed files must match their planned hashes.

**Retry controls.** Repeat the interruption without the developer edit. Require exit 0, exactly one worktree identity, eight expected skills and the same project manifest as a clean install. Interrupt again after manifest publication and retry. A further identical init must produce zero diff. Run the installer fixture within each client’s first setup journey.

# Named Pause and retrying a claim

missionspec pause \<id\> --revision \<digest\> --session \<sender\>  
--generation \<n\> --json  
missionspec resume \<id\> --claim --session \<receiver\> --revision \<digest\>  
--handoff-ref \<ref\> --json

**Sender request.** For Implement, stdin JSON carries schemaVersion, shutdownReceiptId and optional nextAction. The verified receipt binds host, worktree, checkout, change, revision, session and generation, plus adapterInstanceId for desktop owners. Persist the receipt before preparing Pause. A35 defines the separate developer capture form and its independent proof. Uncertain shutdown returns conflict (4) and retains ownership. A planning pause cannot replace a released Implement handoff.

**Successful Pause.** Under writer then change lock, compare owner, grant checkout and generation, derive the task cursor from progress, capture the observed draft digest, sourceCheckout, HEAD and both Git layers (A46), and complete the checkpoint, reservation and release transaction. Return data.handoffRef, checkpointId, releasedGeneration and taskCursor. A retry of the same release returns its original reference while it is current. A stale sender can never release a later owner.

**Receiving claim.** Use the exact reference and receiving host/session as the retry identity. Desktop claims also bind the original adapter instance. Before granting edits, journal the request, expected free writer, chosen next generation, grantId and cursor. Install the writer, mark the reference consumed with that grant, then flush its A37 grant receipt and complete the transaction. Status identifies the transaction and receiver. It recommends waiting while live and retry after a verified interruption (A20, A25). Other grants stay blocked. Reply with grantId, generation and taskCursor. On a lost reply, return that grant only to its eligible current owner. A58 reports a stopped grant without edit authority. Once the grant ends, replaying the consumed reference returns conflict.

**A15 Lose the claim response.** Pause a live sender, preview in a fresh receiver and suppress the reply after its grant is durable. Retry from the same receiver. Require identical grantId, generation and cursor and exactly one consumption. Race a different receiver and require exit 4 with no new grant. Interrupt between writer publication and reference consumption, recover, and repeat the assertions. After release, retry the original request and verify zero writes.

**Shutdown control.** Withhold the host acknowledgment or submit one for a different generation. Require zero new handoff references and the original writer intact. Exercise lost replies and shutdown controls across the directed host runs, recording both endpoint builds. A host unable to prove shutdown stays unqualified for writing.

# Resume after reapproval

**Revising a started change.** When R1’s plan changes, stop implementation. A live owner uses its R1 shutdown receipt to publish a restricted handoff under A46. If its adapter died first, A35 permits developer-confirmed capture and release with independent proof. A previously released R1 handoff can be reused for Review. Unconfirmed shutdown retains the owner. R1 edits and verification stay blocked.

missionspec approve \<id\> --revision \<R2\> \[--accept-head-change\]  
\[--from-checkpoint \<captured-id\>\]

**Developer review.** Show the exact R1-to-R2 plan diff, old cursor, eligible R2 cursor and the partial edits that will be carried forward. Compare HEAD, index and working files against the R1 checkpoint. Show intentional Git drift for explicit confirmation. If HEAD moved, require the opt-in flag and A12’s commit comparison. Identify the reviewed plan-file edits separately from application changes. A fresh approval for a never-started change follows the usual first-claim path.

**One revision transition.** After confirmation reacquire writer then change lock. Recheck both revisions, exact source reference, approval, free owner and the original checkout and reviewed Git state. Journal the transition. Retain R1 approval, progress and evidence in history. Carry implementationStarted forward, for a changed digest initialize R2 tasks to pending and derive the first eligible cursor. Clear the restriction from either Pause path only on the new approved handoff. Publish a checkpoint with revision R2, parentCheckpointId, reason=reapproved and the prior released generation. Replace the local reservation, publish R2 approval last and finish the journal before exposing the reference. A60 handles Git-only drift during recovery. Preserve both Git layers and account for MissionSpec’s own recorded metadata writes.

**Fresh session.** The old handoff is superseded. Plain “Implement” resolves R2, previews the new handoff and claims it separately. A partial transition blocks grants and surfaces the developer recovery action in status (A21). Only R2 evidence can satisfy R2. If approval is cancelled or inputs drift during confirmation, keep the prior checkpoint and writer state and present the revised plan for Review.

**A16 Reapprove while work is paused.** Pause R1 with staged and unstaged edits and a passing R1 receipt. Revise a criterion and change the first eligible task. Approve R2 and open a fresh session. From “Implement” alone require the R2 cursor, one new grant, unchanged application diffs and the original start marker. Reject the old reference. Require fresh evidence for R2 and retain R1’s receipt in history. Repeat with cancellation, drift during confirmation and a crash before approval publication. Require no mixed-revision grant in any run.

# Show Archive recovery in status

**Read the journal first.** Read the worktree’s Archive journal before classifying directories. Show the change once, even after its move. A confirmed live Archive reports transaction_running. A verified interruption reports recovery_required. Unrelated contention follows A29. Resolve the title from retained metadata or use the change ID.

**Wire contract.** data.archiveRecovery mirrors the Archive transaction ID, change, revision, phase and allowedActions in data.recovery. A live transaction offers wait and no repair command. After interruption, prepared permits eligible finish or rollback. Committed and writerReleased permit finish only. Another checkout routes back to the source under A59. Unverified records require inspection. A diagnosed status read exits 0.

**Next action.** In project status and status for the journal’s change, recovery takes precedence over select_change, start_discovery and archive completion. For an interrupted, committed and consistent transaction, return nextSteps\[0\] with action=finish_archive_recovery, actor=developer, the affected changeId and revision, and the command missionspec archive recover finish. Before commit, offer the eligible developer recovery choice. For a mismatch, direct the developer to inspect the conflict. No status invocation performs recovery.

**A17 Extend A11 at both status entry points.** Make A archive-ready and interrupt Archive after its directory moves but before its writer clears. Query missionspec status --json and missionspec status A --json. Require exit 0, the same transaction ID, committed phase, A exactly once in the list, recovery_required in both views and the exact finish command. Repeat both reads and compare journal, writer, canonical files and Git state. B’s attempted claim remains blocked.

**After recovery.** Finish, retry finish, then query both views. Require archiveRecovery=null, A absent from the active list, and A’s archived detail has empty nextSteps for this fixture. Its writer is free at the original generation until B claims. Repeat after a crash at writerReleased and with a prepared transaction. Verify phase-appropriate guidance. An injected owner mismatch must report the conflict and preserve that owner.

# Desktop worktree permissions

**A18 Run from each desktop.** Launch the packed candidate from the app’s local coding session under its intended permission profile. Record executable path, package version and digest, app build, OS, worktree root, resolved per-worktree Git directory and MissionSpec worktree UUID. Compare identities to the paused source before granting edits. Initialize each alternate worktree at the same commit so rejection tests identity. Folder visibility alone cannot establish permission to write handoff or journal records. [<u>Codex protected paths</u>](https://learn.chatgpt.com/docs/agent-approvals-security#protected-paths-in-writable-roots)

**GitHub Copilot Desktop.** Select This computer and Current checkout. Run the positive and denied cases below. Then choose New worktree at the same commit and present the source reference. Require a worktree identity conflict before any grant. [<u>Copilot session settings</u>](https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions)

**ChatGPT Desktop.** Use Codex in Local for both permission cases. Repeat in an isolated Worktree with the source reference and require rejection. Open Work with folder access for the separate lookup test. Keep native Local/Worktree Handoff outside the fixture so Git movement cannot mask an identity failure. [<u>Local and Worktree</u>](https://learn.chatgpt.com/docs/environments/git-worktrees)

**Claude Desktop.** Use local Code with the original project folder and Worktree off for both permission cases. Turn Worktree on in a separate session and repeat the wrong-checkout case. Use Cowork with the folder granted for lookup. [<u>Claude desktop environments</u>](https://code.claude.com/docs/en/desktop)

**Allowed case.** In each app, verify the authorized metadata route using an exclusive temporary file, atomic rename and cleanup inside the MissionSpec metadata directory. Check the runtime directory that holds the writer as well. Exercise a real claim and named Pause. Require the intended UUID, one grant, one release and the original staged, unstaged and untracked content. Record any scoped permission approval used.

**Denied case.** In a disposable copy of the fixture, allow project edits and metadata reads, deny metadata writes, and try to claim. Require WORKTREE_PERMISSION_DENIED (4) with the operation and path, no new marker or grant, and unchanged ownership, generation, handoff, Git index and files. Repeat with permission revoked before an existing writer’s Pause. Retain that owner and issue no reference. status --json and spec lookup must still work with read access. Recovery after a mid-transaction interruption follows the journal.

# Desktop writer shutdown

**A19 Qualify each sender.** Run H1 first. For each pairing below, start from the same proven worktree with a partially staged file and an untracked fixture. Record the host-issued session identity and generation. Arrange a controlled, writable background operation that signals readiness, waits on a latch and records any later write in a disposable file.

**H6 GitHub Copilot Desktop to ChatGPT Desktop.** Use the GitHub Copilot app’s actual desktop adapter and its supported events. Pause while a shell child waits. After the receiver claims, reopen the sending session and request an ordinary file edit. Keep the existing H6 index-drift control as a separate run. [<u>GitHub hook support</u>](https://docs.github.com/en/copilot/concepts/customizations/hooks)

**H7 ChatGPT Desktop to Codex CLI.** Pause a local Codex session with an editing terminal task outstanding. For a drain, release the latch before capture. After the CLI claims, reopen the old chat, signal again and request a native edit. Record the old chat’s session ID even though both endpoints use the codex installer family. [<u>Codex hook events</u>](https://learn.chatgpt.com/docs/hooks)

**H8 Claude Desktop to GitHub Copilot Desktop.** Pause local Code with a background shell task outstanding. After the receiver claims, reopen the old Code session and attempt to continue its interrupted work. Record any queued callback or restarted operation as well as the direct edit attempt. [<u>Claude Stop events</u>](https://code.claude.com/docs/en/hooks#stop)

**Successful release.** Freeze new edits for the old generation, drain or cancel the child, confirm its final state, then issue the session-bound shutdown receipt. Use the trusted adapter to demonstrate which host event, child inventory and stop acknowledgment cover every write path. Keep the Pause control channel available to publish the checkpoint and release ownership. The receiver previews and claims. A drained write appears in the checkpoint. A cancelled write never appears. Try a late callback, a stale CLI command and a normal host edit from the reopened sender. Verify zero writes to receiver files, index or progress even if reopening assigns a fresh session ID.

**Uncertain shutdown.** For each sender, withhold confirmation while the child is still capable of writing. Expect WRITER_SHUTDOWN_UNCONFIRMED (4), the original owner and generation, no new reference and zero receiver edits. A turn-end event or window closure alone cannot issue the receipt. Retain ordered host and child events, session and receipt IDs, grant generations, both Git diffs and untracked hashes. Record pass, fail or unrun for each pairing. Write-capable support requires a real pass.

# Recovery in status JSON

**Read both views.** Both status views classify a stable transaction using A25 and A29. Show the affected change once. A confirmed live or interrupted transaction returns exit 0. An unconfirmed busy snapshot returns STATUS_SNAPSHOT_BUSY (4). Competing grants and task mutations remain blocked.

**Wire fields.** On a coherent, supported read, recovery is null when no tracked transaction is pending. Otherwise include operation (archive, claim, pause, reapproval or reconcile), disposition, transactionId, sourceWorktreeId, changeId, revision, phase and allowedActions. For claim, claimKind is first, handoff or takeover. Include receiverHost, receiverSessionId, grantId, generation and, on desktop, adapterInstanceId. Among claims, only handoff requires checkpointId. Reapproval and reconcile include sourceCheckpointId and targetCheckpointId. Reapproval adds fromRevision. A39 also reports reapprovalKind=restored_revision. A32–A33, A56 and A60 define the additional fields. Pause reports pauseKind (sender or capture_release). Both report observedDraftDigest and requiresReapproval. A50 adds reconciliation fields for reviewed Git edits. Only Archive populates archiveRecovery. Keep prepared bytes and proof credentials private.

**Action and authority.** nextSteps\[0\] gives action, actor, changeId, revision and message. Executable recovery adds argv, a string array starting with missionspec. Waiting and inspection omit argv. Only first and handoff claims offer an authenticated receiver retry_claim after verified interruption. Takeover, reconcile and interrupted capture_release require developer completion. Other sessions inspect or direct the developer to the eligible command. A CLI flag cannot establish session identity.

missionspec recover \<change-id\> --transaction \<uuid\> --json

**Developer completion.** The developer confirms completion of the recorded claim, Pause, reapproval or reconciliation. Recheck format support, locks, transaction ID, worktree, revision, owner, generation and prior/intended hashes. A32, A33, A35 and A50 recheck consent and operation-specific proof. Replay durable completion by ID. Archive retains finish/rollback.

**Conflict and inspection.** After a stable read, if identity, ownership, transaction records or consent cannot be verified, set disposition=conflict, allowedActions=\[\] and nextSteps\[0\].action=inspect_recovery, actor=developer. Report the discrepancy. Status performs no repair and obtains no implementation grant. For verified Git-only drift use A50/A53 (Pause), A56 (reconcile) or A60 (reapproval). For a moving snapshot follow A25. Use A26 if formats cannot be interpreted.

# Interrupted handoff claim

**Recorded intent.** Under the writer and change locks, flush a prepared journal with claimKind=handoff, containing the exact released reference, verified receiver identity, expected prior writer, selected grantId, next generation, sourceCheckout, Git observations and task cursor. Record writer_published after installing the writer and reference_consumed after marking the handoff consumed. Clear the journal only after its completion receipt is durable. A crash between a data write and its phase update is resolved by comparing the actual writer and reference against both recorded states, allowing A62’s durable stop on the same grant.

**Permitted recovery.** The original receiving host/session may retry the exact claim. Return its reserved grant only when eligible under A58. After confirmed interruption, a fresh unrelated session gets nextSteps\[0\].action=finish_claim_recovery, actor=developer and the transaction-specific recover command. Finishing from the developer terminal settles the existing grant for its recorded receiver. It gives the inspecting session no edit authority. If the original session is gone, a subsequent transfer requires the existing verified-shutdown takeover procedure.

**A20 Crash after publishing the writer.** Start a handoff with a released writer generation g. Stop the claiming process after writer publication at g+1 but before reference consumption. From a fresh session in another desktop app, run project and change status twice. Require operation=claim, the exact checkpoint, revision, receiver, grantId, g+1 and the recovery action. Derive writer_published even if its phase update was interrupted. Require state recovery_required, exit 0 and data.archiveRecovery=null.

{"action":"finish_claim_recovery","actor":"developer",  
"argv":\["missionspec","recover","repeat-init","--transaction",  
"82b2a535-f6e4-41e5-8690-400000000020","--json"\]}

**Complete once.** Compare Git diffs, progress, writer and journal across reads. Reject an unrelated receiver’s claim or replay of the original receiver’s session ID. In one fixture the authenticated receiver retries. In another the developer finishes by transaction ID. Both must yield one consumption and one grant at g+1. Repeat recovery, then query status and require recovery=null. The current original receiver can retrieve the same grant after a lost reply. No second generation or task advance occurs.

**Conflict control.** Change the recorded owner or generation in a disposable interrupted fixture. Both status views must identify the conflict and return inspection guidance. Reject completion with conflict (4). Preserve the observed owner, reference, files and index. The JSON excerpt shows selected fields from nextSteps\[0\]. Rotate the inspecting app across GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop over the fixture runs.

# Interrupted reapproval

**Recorded decision.** For a changed digest, after the developer confirms R2, durably record the R1 and R2 plan digests, reviewed source and target checkpoints, Git observations, prior writer generation and consent to the exact transition, including any accepted HEAD change. Record prepared, checkpoint_published, reservation_replaced and approval_published as writes complete. Compare recorded and observed states under lock to determine the recoverable phase. Until completion, both revision claims stay blocked.

**What a fresh session sees.** For a consistent interrupted journal, return operation=reapproval with fromRevision=R1, revision=R2, both checkpoint IDs and the transaction ID. nextSteps\[0\] is finish_reapproval_recovery with actor developer and the exact recover command. The developer can finish a previously confirmed transition. An unconfirmed draft follows Review. For Git-only drift use A60. Unverifiable consent or a changed plan requires inspection.

**A21 Crash before publishing R2 approval.** Pause R1 with staged and unstaged edits, an untracked file and an R1 pass. Revise a criterion and change the first eligible task. Confirm R2 and interrupt after replacing the reservation but before publishing approval.json. Open another desktop app in the source worktree. Query both status views twice. Require recovery_required, reservation_replaced, the same R1/R2 IDs, the two checkpoint IDs, exit 0 and developer-only recovery guidance. An attempted claim of either revision must leave the writer free.

{"action":"finish_reapproval_recovery","actor":"developer",  
"argv":\["missionspec","recover","repeat-init","--transaction",  
"82b2a535-f6e4-41e5-8690-400000000021","--json"\]}

**Complete and resume.** Run the displayed command in the developer terminal and retry it once. Require one R2 approval, one superseding checkpoint, the original start marker, retained R1 history and unchanged application files and Git index. Recovery must allocate zero grants. Both status views then show recovery=null. In a fresh session, say “Implement”. Require the R2 cursor, a separate claim, rejection of the old reference and fresh evidence for R2.

**Fault controls.** Repeat after R2 approval publication but before completion acknowledgment. Finish must recognize the published approval and preserve its identity. In separate fixtures alter the plan or consent proof after interruption. Expect inspection guidance, no eligible finish action and no mixed-revision edits. For later staging run A60. The JSON excerpt shows selected fields from nextSteps\[0\]. Run the read-only inspection from each desktop app and keep both status payloads with the completion transcript.

# Check the desktop adapter before granting a writer

**Installation and activation.** Ship the MissionSpec adapter files with the npm candidate and preview their registration in init. Preserve existing host settings and edited files. Give the developer the host’s activation or trust step. The eight skills cover the lifecycle. At the first grant in a fresh desktop session, MissionSpec must independently verify that its runtime adapter is answering from that session.

**Grant precondition.** Use the session-bound local channel to challenge the running adapter. Match its compatible version, host-issued session ID, effective configuration and worktree UUID. Ask the host to deny a designated edit in a disposable fixture and verify that the request reached the enforcement point and the file stayed unchanged. Bind the result to the current session and effective adapter configuration. Record the authenticated adapterInstanceId on the grant and recheck the binding on subsequent grants. A27 covers loss during an active grant. Restart, configuration change or trust loss invalidates it.

**Failure and reactivation.** Missing, inactive, untrusted or mismatched adapters return ADAPTER_NOT_READY (4). Identify the host and the required activation step. Issue no grant, marker or generation. Keep status and readable specs available. Repeat the positive test after activation. Each app retains its own build, adapter version, session ID, denial event and file hashes.

**A22a GitHub Copilot Desktop.** Use This computer and Current checkout. Start with all eight skills visible and the adapter inactive. Observe the refusal, enable the actual desktop integration, run the denial check and complete H6. Capture the desktop event used. [<u>GitHub hook support</u>](https://docs.github.com/en/copilot/concepts/customizations/hooks)

**A22b ChatGPT Desktop.** Use Codex in Local. Change a previously trusted non-managed hook definition and start a fresh session. Require zero grants while the changed hook awaits review. After the developer trusts the effective definition, rerun the challenge, claim and complete H7. [<u>Codex hook trust</u>](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)

**A22c Claude Desktop.** Use local Code with Worktree off. Disable the project adapter hook in the effective configuration. Require refusal. Re-enable it, start a fresh session, pass the denial check and complete H8, including the reopened-sender edit attempt. Record applicable managed settings. [<u>Claude hook settings</u>](https://code.claude.com/docs/en/hooks#disable-or-remove-hooks)

# First-claim recovery without a checkpoint

**Claim shapes.** For the initial claim, run missionspec resume \<id\> --claim --session \<uuid\> --revision \<digest\> on an approved change that has never held the writer. In status and the journal, operation=claim and claimKind=first. Include grantId, receiverHost, receiverSessionId, generation (the reserved next generation) and expectedPriorGeneration. Include adapterInstanceId for desktop receivers. A first claim omits checkpointId and handoffRef. For claimKind=takeover, use A32. For claimKind=handoff, require the released checkpoint ID and retain the exact reference in the journal. Validate each shape separately.

**Write sequence.** After the existing eligibility, format and adapter checks, flush phase prepared with the expected free owner, worktree UUID, sourceCheckout, revision, receiver identity, cursor and reserved grant ID. Flush implementationStarted with firstGrantId=grantId, then publish the matching writer. The phases are prepared, marker_published and writer_published. Flush the A37 grant receipt before completion and journal retirement. After interruption, derive the phase from the journal and the matching marker and writer, including when a phase update was lost.

**Who may finish.** After verifying interruption and matching prior/intended states under A62, the authenticated receiver can retry its original first claim, without a handoff reference. Another app directs the developer to missionspec recover \<id\> --transaction \<uuid\>. It completes only the recorded receiver’s grant. A27 governs write access if that desktop instance has since stopped. If marker, owner, approval or generation conflicts, return inspection guidance. Never restart first claim from scratch while a journal is open.

**A23 Crash between marker and grant.** Start with a free writer at g and no prior implementation. Interrupt after the marker flush and before writer publication. From a different desktop, query project and change status twice. Require recovery_required, interrupted, marker_published, the matching receiver and grant ID, g+1, no checkpointId and developer action finish_claim_recovery. A fresh first claim by another session must be refused. Compare files, index, writer and journal across reads.

**Pass and controls.** Run authenticated retry and developer completion in separate fixtures. Both yield one marker, one grant at g+1 and no task advance. Repeating completion allocates nothing. Inject a mismatched marker and require inspect_recovery with no executable action. Repeat before marker flush and after writer publication. Retain A20 as the handoff case with a required checkpointId.

{"operation":"claim","claimKind":"first","disposition":"interrupted",  
"phase":"marker_published","allowedActions":\["finish_claim_recovery"\]}

# Recover an interrupted Pause

**Record the release decision.** Under writer then change lock, persist the verified shutdown evidence and prepare operation=pause with the exact A28 payload. pauseKind=sender uses shutdownReceiptId and the owner’s binding. capture_release uses shutdownProofId and the developer decision in A35. Both persist the owner binding, sourceCheckout, target checkpoint and A46 digest and restriction fields. An interruption before durable preparation retains the owner.

**Persist in order.** The phases are prepared, checkpoint_published, reservation_recorded and writer_released. Publish the checkpoint, install the matching worktree-local reservation, then clear only the expected owner while preserving its generation. Durably record completion before retiring the journal or exposing a usable handoff. When an update to the phase was interrupted, compare the actual checkpoint, reservation, owner and generation to the prior and intended states.

**Fresh-session guidance.** For an interrupted, consistent Pause, return operation=pause and the sender, generation and checkpoint ID in both status views. Only pauseKind=sender permits authenticated retry_pause with the original shutdown receipt. Other sessions get finish_pause_recovery, actor developer, with the transaction-specific recover command. Ordinary completion returns the recorded reference. A50 returns the reviewed successor. Unrestricted handoffs require a separate claim. Restricted handoffs return to Review. Verified Git-only drift offers A50 or, after consent, A53. Uncertain shutdown or an unexpected owner requires inspection.

**A24 Crash while the desktop still owns the writer.** Pause with staged and unstaged hunks and an untracked file. Stop the process after publishing the checkpoint, before recording the reservation or clearing the owner. A second desktop must see recovery_required, phase checkpoint_published and the permitted developer action in project and change status. Verify the original writer at g, identical Git layers, no usable reference and zero receiver grants. Repeat when the reservation is durable but the owner is still present.

**Pass and controls.** Finish and replay by transaction ID. Require one checkpoint, one matching released reservation, a free writer at g and the same returned reference. Only a separate claim reaches g+1. Repeat after owner release but before acknowledgment. With missing receipt proof or a different owner, require inspection and preserve ownership and edits.

{"operation":"pause","disposition":"interrupted",  
"phase":"checkpoint_published","allowedActions":\["finish_pause_recovery"\]}

# Wait for a live transaction

**Liveness contract.** Archive, all three claim kinds, Pause, reapproval and checkpoint reconciliation hold the worktree writer lock and a transaction-specific OS lock through durable completion. Acquire after prompts and shutdown waits, in the order defined in A29. Process exit releases both. The durable implementation grant may remain after process exit.

**Read under contention.** Try compatible shared locks in the established order. Under contention, match a stable journal to its held transaction-specific lock (A29). Only a match yields transaction_running, disposition=running, allowedActions=\[\] and wait_transaction with no argv. Retry uncertain observations within a bound, then return STATUS_SNAPSHOT_BUSY (4). Competing recovery commands return conflict (4).

**When the lock becomes available.** Under the short read locks, reread the journal, owner and operation-specific records. If the journal cleared, return ordinary status. If the same journal remains, derive the verified phase and return interrupted with only the eligible actions. Inconsistent durable state returns conflict and inspection guidance. If the header changes during sampling, retry the read. If bounded retries cannot yield a coherent snapshot, return STATUS_SNAPSHOT_BUSY (4) and invite a fresh read. No repair action is available. A recovery command rechecks under exclusive locks before mutation.

**A25 Observe one transaction twice.** Hold a live process on a barrier after writer publication and before reference consumption in a handoff claim. Poll both views from another app. Require exit 0, the same transaction, wait_transaction and no executable recovery action. Hold the barrier past the test timeout threshold and confirm that waiting still applies. Attempt recovery and require zero writes. Kill the first process at the same boundary. Poll again and require the same transaction ID, interrupted, writer_published and the eligible claim recovery action.

**Positive completion and races.** In a separate run release the barrier normally. Status must move from waiting to ordinary completion with no repair instruction. Race polling against journal retirement and replacement. Accept a coherent before/after view or STATUS_SNAPSHOT_BUSY. Repeat the live-versus-interrupted oracle for first claim, takeover, Pause, reconciliation, reapproval and Archive, including Archive after the directory move. Hashes and counters remain unchanged by polling.

{"action":"wait_transaction","actor":"agent"}

# Mixed-version reads, writes and recovery

**Compatibility unit.** Two package versions may collaborate when both support the recorded formats. New v1 projects set repositoryFormatVersion=1 in .missionspec/config.json. Versioned record roots retain schemaVersion. Every durable transaction journal, including init, records transactionFormatVersion=1 for the v1 format and its operation in a stable header. The first v1 format includes the prepared Pause payload, transaction-specific liveness and the A32–A35 and A39 transaction shapes where applicable. Writers must support the applicable A45–A62 writer, receipt, planning-request and recovery formats. Incompatible implementations must use distinct format versions. A package version identifies the binary for diagnostics. It does not by itself determine compatibility.

**Before any mutation.** Each CLI declares the repository, record and operation-specific transaction formats it can read and write. Verify the repository format, active handoff and relevant record shapes, and every pending journal that gates this worktree. For recovery, require explicit support for finishing that operation, claim or Pause kind where applicable and transaction format. Recheck under the operation locks before the first write. Apply the same rule to claim, retry, recovery, init on an existing repo, refresh, approval, task/evidence changes and Archive. An unfinished init also matches its recorded candidate and options. A long-running sender checks again when it writes.

**Unsupported or unknown.** Return SCHEMA_UNSUPPORTED (1) with component, path, recorded format and supported formats. Preserve project, index, writer, counters, checkpoint, reservation and journal. Never downgrade records or discard a journal to proceed. When a client can read a coherent status but cannot write it, show the blocker and use_compatible_cli, actor developer, without repair argv. If it cannot interpret status safely, return the error envelope without claiming recovery is clear. Independently readable specs and the repository map remain available. Missing draft format markers require an explicit supported migration.

**A26 Newer sender and older receiver.** Use two packed CLI fixtures with declared support sets. First, use different package versions supporting the same formats: Pause in the newer sender, resume with the older receiver, and verify one grant and intact edits. Then create a paused change whose handoff or repository format the older build cannot write. Require rejection for claim and re-init, safe lookup of a readable canonical spec, and identical before/after file hashes and writer generation.

**Interrupted transaction.** Independently vary only the journal format. Interrupt reapproval or a claim after its first durable update. The older desktop’s retry and developer recovery command must give the compatibility diagnostic, with no recovery instruction it cannot execute and no mutations. Run a compatible build to finish exactly once. Include older fixtures lacking A28, A29, takeover or reconciliation support, a read-compatible/write-incompatible fixture and an unknown header fixture. Execute the same gate from a long-running original session after the recorded format changes.

# Desktop adapter failure during an active grant

**A27 Common contract.** At each desktop claim, the verified adapter supplies a fresh instance UUID for its running lifetime. Bind it to the host-issued session, worktree, checkout, grant and generation. Enforce the binding on every write, including queued work (A55). A reopened chat, replacement process or copied instance ID must authenticate again. Completing a claim journal settles the recorded grant. Enabling edits still requires its live binding.

**On loss of enforcement.** If the adapter stops answering or loses trust, block new agent writes, keep the owner at generation g and reject a competing claim. Status and preview remain readable. Pause without verified shutdown returns WRITER_SHUTDOWN_UNCONFIRMED (4). A replacement adapter can resume writing only through the existing verified-shutdown and takeover procedure. If a write gets through, record the changed path and fail that desktop build.

**A27a GitHub Copilot Desktop.** In This computer / Current checkout, obtain a grant and interrupt the adapter without closing the chat. Attempt a native edit from that chat and a claim from a second app. Repeat after reopening the sending chat. Record the desktop event and file hashes for each refusal. [<u>GitHub desktop hook support</u>](https://docs.github.com/en/copilot/concepts/customizations/hooks#where-you-can-use-hooks)

**A27b ChatGPT Desktop.** In Codex Local, leave an editing terminal waiting under the active grant. Interrupt the adapter and attempt to continue that terminal. Observe the process and target file. Require the host to block the new edit and refuse transfer while the process could still write. Sending input to an existing command can skip a fresh pre-tool hook. [<u>Codex tool coverage</u>](https://learn.chatgpt.com/docs/hooks#tool-coverage)

**A27c Claude Desktop.** Use local Code with Worktree off. After claim, make the configured blocking edit hook time out during a native edit. Require a visible denial and unchanged file. Attempt a second-app claim. Record the effective hook configuration and timeout event. [<u>Claude hook failure behavior</u>](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails)

**Pass and recovery.** In each run preserve staged and unstaged hunks, untracked bytes, owner and generation. Require zero new checkpoints, shutdown receipts or receiver grants from the failed attempt. Then run A31 to prove independent shutdown and A32 to complete developer takeover. Verify g+1 and reject the old instance. Record both host builds and the ordered events.

# Pause recovery before checkpoint publication

**A28 What prepared guarantees.** Allocate the checkpoint ID once. Persist the verified shutdown receipt or A35 proof in worktree-local storage. Serialize the final checkpoint, including its original time, change, revision, sender generation, task cursor, Git observations and developer’s next action. Put the exact bytes in checkpointPayloadBase64 and their SHA-256 in checkpointSha256. Publish and durably flush both fields and the applicable shutdown evidence reference together in the prepared journal before publishing the checkpoint. The payload contains checkpoint metadata. Partial file contents remain in the worktree.

**What a fresh desktop can recover.** If the published checkpoint is absent at prepared, validate the journal’s fields, digest, receipt or independent proof binding, owner, generation, revision and Git observations under lock. A valid record permits finish_pause_recovery in the developer terminal. Write the recorded bytes and complete the ordinary reservation and release sequence. For verified Git-only drift, use A50. If the checkpoint already matches, continue from the verified phase. Keep the original completion result available for an idempotent retry.

**Fault at the first durable boundary.** Pause a partially staged task with an untracked file. Supply a distinctive next action. Capture the intended checkpoint bytes, exact five-field handoff reference and Git baseline in the test fixture. Kill the sender after prepared is durable and before publication creates a checkpoint. In a fresh desktop, query project and change status twice. Require operation=pause, phase=prepared, disposition=interrupted, the original checkpoint ID and the eligible developer command. The old owner remains at g. Reads cause zero writes.

**Pass and controls.** Run the displayed recovery command twice. Compare the published checkpoint byte-for-byte with the fixture, including the next action. Require one checkpoint, one reservation, identical returned references, a free writer at g and identical Git layers. Preview and claim separately to reach g+1. Independently remove the payload, alter its bytes, or remove the receipt. Each case must give inspect_recovery, zero executable finish actions and no release. A crash before prepared follows the stopped-writer path and cannot publish the staged intent.

# An unrelated busy lock in status JSON

**A29 Identify the live operation.** Use an OS-backed lock keyed by the worktree UUID and transaction UUID. Each journaled writer or recovery acquires it exclusively after the ordinary operation locks and before publishing or replaying the journal. Keep it through journal retirement and release it before the worktree lock. Use a stable lock file for that UUID throughout its lifetime. Other operations that only need the worktree lock never hold this transaction lock.

**Read-only observation.** If the ordinary lock is busy, read the immutable transaction identity and last published phase. Probe the existing transaction lock for shared access without waiting or creating a file. Only a conflicting exclusive holder for that UUID, bracketed by matching journal reads, permits wait_transaction. If its lock is free, missing, inaccessible, or the journal changes during observation, retry from the beginning. After bounded retries return STATUS_SNAPSHOT_BUSY (4) in the error envelope, with no running or interrupted assertion and no recovery argv. A status read never repairs state.

**Fault with an unrelated holder.** Interrupt Pause after its prepared journal is durable. Record transaction T, the original grant, journal hash and Git layers. Have an independent operation hold only the worktree lock beyond the status retry window. From another desktop run missionspec status --json and missionspec status \<id\> --json. Both must return STATUS_SNAPSHOT_BUSY, exit 4. Neither view may report that T is running, expose wait_transaction or recommend recovery. Repeat the reads and compare the recorded state.

**Release and positive controls.** Release the unrelated lock. Both views must identify T as interrupted at prepared and offer the eligible recovery action. In a separate fixture keep T’s actual owner live with both locks held. The same queries must return exit 0, transaction_running, wait_transaction and no executable recovery. Kill that owner and verify its transition to interrupted. Race a final read against journal replacement. Accept a coherent observation or the busy error. Keep both JSON envelopes, lock events, identities and before/after hashes.

# Independent shutdown proof after adapter loss

**A31 Evidence that survives the adapter.** At desktop qualification, identify the host session controller or OS-backed supervisor that remains available if the adapter dies. Before granting a writer, bind that source to the worktree, change, revision, grant, generation, host session and adapter instance. It must cover every agent write path, including queued edits, terminals and delegated children. Record the build, source identity and how it prevents an old session from restarting writes. Qualify each implementation on its actual host.

**Proof contract.** The surviving source issues an authenticated shutdownProofId only after it has closed admission to new writes and observed every registered writer stopped or drained. Store the proof and its owner binding outside the failed adapter. Include the observed operations, their terminal states and completion time. A reused process ID, stale heartbeat, closed window or developer confirmation alone is insufficient. A valid proof for an old generation cannot authorize transfer of a later grant.

**Per-app controls.** In GitHub Copilot Desktop (Current checkout), observe the original local session and a waiting shell child through the surviving controller. In ChatGPT Desktop (Codex Local), track the existing terminal handle and its ability to accept more input. In Claude Desktop (local Code, Worktree off), track a background writing task through a supervisor independent of the edit hook. Record the actual controller or supervisor and event for each tested build. An uncovered writer leaves shutdown unconfirmed.

**What another desktop sees.** For an affected owner, both status views expose data.writerSafety with owner identity, generation, proofState (unconfirmed or verified) and known outstanding operations. When the source is unreachable, identify the missing source and mark its operation inventory unknown. Without verified proof, retain the owner. Return nextSteps action verify_writer_shutdown, actor developer, with the outstanding operation and how to verify it. Verified proof plus current approval and an eligible receiver permits takeover. With plan drift, offer capture_release for the held revision (A35). Status allocates no grant. A pending journal keeps its existing routing priority.

**Pass and refusal.** Lose the adapter while a child can still write. From another desktop require read-only access, no usable shutdown proof and zero new grants. Stop the child and verify closure through the surviving source. Then exercise takeover using A32 and the real-app A38 tests. Repeat with the source unavailable and with another generation’s proof. Both retain the owner and leave Git layers intact.

# Recover an interrupted takeover

**A32 Prepare the transfer.** Use resume --takeover in the developer’s terminal. Resolve the named receiving session to its pending request on the authenticated local channel. Match the request to the worktree, revision and live adapter instance. Show the source worktree, approved revision, task cursor, Git baseline, old owner at g and new receiver. After confirmation, reacquire locks in order. Recheck the old owner’s checkout against the live checkout and receipt, shutdownProofId for desktop adapter loss, approval, receiver, current Git state and competing reservations. Cancellation or a mismatch before preparation leaves the existing owner intact.

**Journal and publish.** Persist operation=claim, claimKind=takeover, expectedOwner, sourceCheckout, expectedPriorGeneration, previousGrantId, shutdown proof reference, consent to the reviewed baseline, receiver identity, reserved grantId and generation g+1. Resolve previousGrantId by the A37 worktree/generation lookup and match the expected owner. Missing or inconsistent grant history requires inspection. Store exact baseline bytes and digest for replay. The phases are prepared, baseline_published and writer_published. Replace the matching old owner directly with the intended receiver after the baseline is durable. Keep edits and other claims blocked until the new A37 grant receipt and completion are durable. Preserve the original implementation-started marker and task cursor.

**Status and recovery.** Both status views expose claimKind=takeover, previousGrantId, expectedPriorGeneration, receiver identity, reserved grantId, generation and verified phase. After a consistent interruption the next step is finish_takeover_recovery, actor developer, with missionspec recover \<id\> --transaction \<uuid\> --json. Under lock, validate consent, proof binding and the prior or intended baseline and writer. Derive phase from durable records if a phase update was lost. Finish only for the recorded receiver. A lost receiver binding keeps edits disabled. Conflicting records require inspect_recovery.

**Crash on either side of ownership transfer.** Prepare a partial task at g. In separate runs interrupt after baseline publication and after writer publication, each before completion. Another desktop reads project and change status twice. Require the correct phase, the same reserved grant and no inspecting-session edits. Complete and retry by transaction ID. Require one baseline, one grant at g+1, unchanged Git layers and cursor, and refusal of the old instance. Repeat at prepared and after completion with a lost reply. Change the owner, reviewed Git state or proof in negative fixtures. Require inspection, zero further grants and preserved edits.

# Recover interrupted checkpoint reconciliation

**A33 Record the reviewed replacement.** The developer uses checkpoint reconcile with the exact released reference. For changed HEAD, retain the existing explicit opt-in. Confirm the displayed comparison and recheck it under the writer and change locks. Persist operation=reconcile, sourceCheckpointId, targetCheckpointId, approved revision, free writer generation, cursor, consent, Git observations, prior hashes and the exact intended checkpoint and reservation entry. Bind both to the same worktree, checkout and change. Allocate the target ID once.

**Publish both records.** Flush prepared, publish the replacement checkpoint with parentCheckpointId, then replace the source reservation by exact ID. Record checkpoint_published and reservation_replaced. Preserve reservations for other changes. A clean baseline may clear edit protection while retaining the current released reference. Flush the completion receipt before retiring the journal or returning the new reference. While pending, block competing claims, Archive and further reconciliation. The writer stays free at its existing generation throughout.

**What the receiver sees.** For both status views, a verified interruption exposes operation=reconcile, sourceCheckpointId, targetCheckpointId, generation and phase. Return finish_reconcile_recovery, actor developer, with missionspec recover \<id\> --transaction \<uuid\> --json. Recheck prior or intended states, consent, approval, Git observations and the free writer. Recognize completed writes even if their recorded phase lags. A56 handles verified Git-only differences. Other discrepancies require inspection. After completion, only the target reference is current. The receiver previews and claims separately.

**Crash between publications.** Pause A with staged and unstaged hunks and an untracked file. Approve B separately. Intentionally stage a second hunk and confirm A’s reconciliation. Interrupt after the new checkpoint flush while the reservation still names its parent. A second desktop must see checkpoint_published and both IDs in project and A status. Claims on A and B must fail. Finish and retry by transaction ID. Require one current checkpoint/reservation pair, identical returned references, stale old reference, unchanged Git layers and zero new grants.

**Fault controls.** Repeat after reservation replacement and after a lost completion reply. Exercise a reviewed HEAD change. An unexpected reservation or active owner requires inspection with zero writes. For further Git-only edits run A56. For a live reconciliation use wait_transaction. Unrelated lock contention follows A29.

# Round trip through all three desktop apps

**A34 One change and one working directory.** Start the approved MissionSpec repeat-init change in GitHub Copilot Desktop (This computer / Current checkout). Use one worktree, one revision and one continuing regression task. Keep Liftoff and Mission Context absent. Begin with a partially staged file containing a second, unstaged hunk and a nonignored untracked fixture. Record HEAD, both diffs, untracked bytes, task cursor and owner at g. Use this same fixture through all three transfers.

**1. Copilot Desktop to ChatGPT Desktop.** Pause in the original Copilot session. Record reference R1, checkpoint C1 and the actual Git baseline. Open a fresh ChatGPT Desktop Codex Local session in that worktree and say “Implement”. Preview and claim R1. Expect g+1 and the same approved task. Before editing, compare both Git layers and untracked content. Make a distinguishable approved edit and record the next action for Claude.

**2. ChatGPT Desktop to Claude Desktop.** Pause to obtain R2 and C2. Open a fresh Claude Desktop local Code session with Worktree off. From “Implement”, require R2, g+2, ChatGPT’s edit and its next action. Preserve the original staging split. Make a second distinguishable approved edit and record the next action for Copilot.

**3. Claude Desktop to a fresh Copilot Desktop session.** Pause to obtain R3 and C3. Start a new Copilot session in Current checkout and say “Implement”. Require a new authenticated instance, g+3, C3, the latest cursor and next action, and the cumulative edits from both intermediate apps. Compare the actual Git state to Claude’s saved observations before the first resumed edit. Make one approved edit in the new session.

**Pass and replay controls.** At each Pause require a free writer at the sender’s generation. At each claim require exactly one new grant and consumption of its reference once. Reopen each retired sender and try a native edit and an old-generation CLI mutation. Require zero writes and WRITER_STALE on the stale command. At the final receiver, reject R1 and R2 and refuse R3 to a different session. An exact retry by the current receiver returns its existing grant. Retain the three distinct checkpoint IDs, references, generations, session and instance IDs, diffs, hashes, builds and ordered transcripts as one run. Record a separate pass, fail or unrun result alongside A30.

# Capture and release after plan drift and adapter loss

missionspec pause \<id\> --capture-release --revision \<R1\>  
--expected-generation \<g\> --json

**A35 Developer decision.** A desktop held approved R1 when a plan edit produced unapproved R2 and the adapter died before Pause. Status checks for pending recovery first. While A31 proof is missing, show verify_writer_shutdown and retain the owner. With verified proof, offer capture_release, actor developer, for R1 and g. In the developer’s terminal show the owner, held and observed digests, R1 cursor, HEAD, both Git layers and untracked paths. Confirm capture and release of the displayed work.

**Check and publish.** Under writer then change lock, recheck worktree, the owner’s source checkout, R1 approval snapshot, exact owner and A37 receipt, independent shutdownProofId, current R2 digest and confirmed Git observations. A race or cancellation returns without mutation. Journal operation=pause, pauseKind=capture_release, revision=R1, observedDraftDigest=R2, developer consent and the proof reference. Follow A28’s exact-byte checkpoint and A24’s publish, reserve and release sequence. Persist the A46 digest fields and requiresReapproval=true in the journal, checkpoint and reservation. Release only that owner and leave its generation at g.

**Recovery and next action.** An interrupted, consistent capture offers finish_pause_recovery to the developer through the existing recover command. Recheck consent and proof against the recorded owner and observations. Use the matching prior or intended durable states. Other conflicts require inspection. Ordinary completion returns the same restricted R1 reference. A50 may publish a reviewed successor with the restriction intact. Reconciliation preserves the restriction. Block R1 edits, checks and claims. Only a superseding, developer-approved handoff can be claimed, including after restoring R1 (A39). No capture or recovery step grants a writer or approves R2.

**Acceptance.** Rotate the sending role across all three desktop apps, using a different app for inspection. Introduce an unstaged edit beside a staged hunk and an untracked file. Change R1’s criterion to R2 and lose the sender before ordinary Pause. Verify refusal while a child can still write. With bound proof, confirm capture, interrupt after checkpoint publication, finish and retry in a fresh process. Require one R1 checkpoint and reservation, a free writer at g, identical Git layers and unchanged R1 progress. Reject the R1 reference for Implement. Review and approve R2, then separately claim at g+1. Repeat with wrong-generation proof and with new edits during confirmation. Neither run releases the writer.

# Pause and resume a named change in Draft or Review

missionspec pause \<id\> --step \<draft\|review\> --json  
missionspec resume \<id\> --planning --json

**A36 Save without a writer.** Planning Pause takes schemaVersion, sourceWorktreeId, sourceCheckout, requestId (client UUID), expectedCheckpointId (null on first save), draftDigest, nullable openQuestion and nextAction on stdin. Under the change lock apply A40 replay and comparison rules. Store kind=planning, checkpointId, changeId, step, draftDigest, openQuestion, nextAction, updatedAt and the A40 receipts in planning-checkpoint.json. Preserve the winner on conflict (4). Writer flags cause a usage error (2). No approval is required.

**Detect draft changes.** Project change detail returns the current draftDigest and any saved planning checkpoint ID and step. Use the plan revision digest whenever computable. For incomplete drafts, hash the same ordered paths with explicit missing-file entries and a tagged raw-byte hash for an unparsable JSON file. This fallback is a planning observation only. Approval still requires a valid plan. Exclude the planning record from the revision and handoff comparisons.

**Resume and routing.** Resume reads the planning checkpoint and current plan. With a matching digest, reopen the saved step and present its question and next action. After drift, show both digests and changed plan artifacts where known. Draft reopens the current draft. Review requires a fresh diff before approval. Resume never changes the plan, writes progress, or claims a writer. If plain “Resume” matches a planning checkpoint and an Implement handoff or another eligible topic or change, ask which to open. Explicit “Implement” uses the normal approval and writer gates.

**Acceptance.** Pause a named Draft in Copilot Desktop, resume it in ChatGPT Desktop, then pause Review and resume it in Claude Desktop. Rotate the roles. Verify the exact step, question and next action with Mission Context absent. Change the draft between save and resume and require drift guidance. Race two saves from the same checkpoint. Require one success, one conflict and the winner’s bytes intact. Repeat with a released Implement handoff for the same change. Verify its reference, reservation, generation, both Git layers and approval are preserved. Require zero new grants, approvals or task advances throughout.

# Look up and retain a worktree’s grant receipts

**A37 Lookup contract.** Resolve the source worktree’s per-worktree Git administrative directory and UUID binding. Its missionspec/grants/\<generation\>.json path uses the positive generation in canonical decimal. The directory and embedded UUID together identify the worktree. Look up exactly one immutable receipt for (sourceWorktreeId, generation). Fields are schemaVersion, transactionId, claimKind, grantId, sourceWorktreeId, sourceCheckout, generation, changeId, revision, receiverHost, receiverSessionId and issuedAt. A desktop receipt also requires adapterInstanceId. Use the identities and timestamp reserved by the claim journal.

**Publication and replay.** For first claim, handoff claim and takeover, flush the grant receipt under the writer lock after the intended writer and any marker or reference consumption are durable, before retiring the journal or enabling edits. Link the transaction completion result to the same grantId. Create the generation record once. On retry, identical fields confirm the same grant. A conflicting record goes to inspection. Only an intact, validated pending claim may finish a missing receipt from its reserved intent. A retired journal gives no basis to reconstruct one.

**Ownership and retention.** Check the lookup key, owner and grantId against the durable completion result or pending reserved grant. For shutdown also check the proof’s binding. A historical receipt identifies an earlier grant. Current authority still requires a matching live owner, checkout, revision, generation and session binding. V1 keeps these small receipts and their transaction completion bindings for the lifetime of the worktree. Pause, Archive, repeat init, journal retirement and later grants preserve them. This covers every active owner and pending transaction reference without introducing a pruning command.

**Acceptance.** Complete a grant, retire its journal, close the process and reopen from another desktop in the source worktree. Require one receipt with the original grantId. Use it to verify previousGrantId during takeover. Crash immediately before and after receipt publication in each claim kind. Replay the operation twice and require one receipt and one generation. Release, grant again and repeat init. Both receipts must remain readable and the older one must grant zero edits. Repeat lookup in a second worktree with the same generation number and require isolation.

**Corruption and retention controls.** In separate completed fixtures remove the required receipt, substitute the wrong UUID or grantId, or change the owner binding. Require recovery inspection, unchanged writer and generation, and zero new grants. Verify both the old and reserved grant remain resolvable as appropriate through interrupted takeover. Archive and retire its journal, then confirm the historical receipt survives in the local store.

# Desktop shutdown qualification

**A38 Shared fixture.** Run each case on a recorded app build and OS, in the original worktree, with Liftoff and Mission Context absent. Approve repeat-init, grant the sending session generation g, stage one hunk, leave a second hunk unstaged in the same file, and add a nonignored untracked file. Record the cursor, HEAD, index, working diff and untracked bytes. Arm a delayed write to a separate test file, then disconnect the adapter while its host operation is still alive.

**GitHub Copilot Desktop → ChatGPT Desktop.** In Current checkout, leave a shell child waiting on a test signal. From a fresh Codex Local session inspect the worktree. Require the independent controller to account for both the Copilot session and its child. A closed window or adapter exit alone leaves takeover blocked.

**ChatGPT Desktop → Claude Desktop.** In Codex Local, keep an existing terminal handle capable of accepting input. Inspect from Claude local Code with Worktree off. Require the supervisor to close further input and drain or stop queued work. A detached terminal that can still write keeps shutdown unconfirmed.

**Claude Desktop → GitHub Copilot Desktop.** In local Code with Worktree off, leave a background writing task pending. Inspect from Current checkout. Disable the adapter and verify an independent supervisor accounts for that task and prevents its restart. An edit-hook acknowledgement alone leaves the owner in place.

**Pass each app independently.** While a write is possible, require verify_writer_shutdown, the original owner at g and zero new grants. Stop or drain all writers and obtain A31 proof bound to the original grant. With unchanged approval and explicit developer takeover, require exactly one grant at g+1. Signal the old work again and try a native edit from the retired session. Both must leave the files untouched. Compare both Git layers, untracked bytes and cursor before the receiver edits.

**Release evidence.** Retain controller identity, outstanding operations, proof and grant IDs, before/after hashes and per-build pass, fail or unrun result. Repeat with unavailable proof and wrong-generation proof. Both must retain the original owner. Keep a failed or unrun build read-only until its write path qualifies.

# Reapproval when the original plan is restored

missionspec approve \<id\> --revision \<R1\> --from-checkpoint \<C\>  
\[--accept-head-change\]

**A39 Entry and Review.** A35 or A46 captured approved R1 while the draft digest was R2. The developer restores the plan byte for byte to R1. Checkpoint C still requires reapproval. Status detail reports canImplement=false and canArchive=false (A45). Both views route the selected change to review_and_approve with actor developer, R1 and C. Present the original approval, observed R2 digest, the matching restored plan, cursor, staged and unstaged changes, and untracked paths. Ask for fresh confirmation in the developer terminal. A bare approve, a matching digest or a status read cannot clear C.

**Commit one decision.** Under writer then change lock, check for a completed decision keyed by change, R1 and C first. For a new decision, require C to match this worktree’s current restricted checkpoint and reservation. Recheck the free writer, generation, R1 snapshot and displayed Git state. Apply the A12 HEAD rule if needed. Journal operation=reapproval, reapprovalKind=restored_revision, fromRevision=revision=R1, sourceCheckpointId=C, reserved targetCheckpointId, generation and consent. Use A21 publication order. Preserve the original approval under history/R1 and store the new confirmation under history/R1/reapprovals/\<C\>.json with actor, approval time, transaction ID and both checkpoint IDs. Publish approval.json last. Reuse the existing R1 plan snapshot.

**Resume and replay.** Publish one successor with parentCheckpointId=C, reason=reapproved and requiresReapproval=false. Keep the R1 task states, cursor, start marker, evidence history and both Git layers. Apply ordinary tree-based evidence freshness. The released generation stays g until a separate claim. Exact replay against C returns the recorded successor and its consumption state. It never republishes, reopens a consumed reference or grants a writer. A different change, digest, or unrelated checkpoint cannot authorize this transition.

**Acceptance.** Restore R1 after A35 capture and open another desktop. Attempt Implement and bare approve. Require zero grants and a restricted C. Cancel confirmation and repeat with an intervening file edit. Neither case clears C. Confirm the reviewed state, interrupt after reservation replacement and finish with A21 recovery. Replay twice. Require one confirmation, one successor, intact partial work and unchanged progress. Reject C for Implement. Claim its successor once at g+1, then replay the confirmation and verify that the consumed successor stays consumed.

# Safe retries for a planning Pause

missionspec pause \<id\> --step \<draft\|review\> --json  
missionspec resume \<id\> --planning --json

**A40 Request and result.** Generate a UUID requestId per intended save. Before dispatch, persist the exact input and step in A54’s worktree-local record. Retain sourceWorktreeId and sourceCheckout from status. A fresh desktop finds the pending request through status. A47 defines the worktree and change scope. Hash canonical JSON of the source UUID, sourceCheckout, step, changeId, schemaVersion, expectedCheckpointId, draftDigest, openQuestion and nextAction. Return requestId, checkpointId and updatedAt.

**Atomic receipt.** Verify both origin bindings before lookup and through publication (A47/A51). Look up the bound request in the planning record’s receipts map before checking the current draft or expected checkpoint. A matching digest returns its original acknowledgement, exit 0, even when a later save is current. Reusing the ID for different contents returns conflict (4). A new ID requires matching expectedCheckpointId and observed draftDigest. A stale unpublished request returns conflict (4) and the current checkpoint ID. A57 resolves it. Resume always reads the current checkpoint.

**Storage and crash behavior.** For a newly accepted save, choose the checkpoint ID and UTC timestamp once. Key each receipt by sourceWorktreeId and requestId (A47). Store sourceCheckout, payloadDigest, checkpointId and updatedAt. Atomically replace and durably flush the complete A36 record with its accumulated receipts before acknowledging. A crash leaves the prior record or the complete new one. Serialize receipt publication with Archive under A65. Exclude this file from the approval digest and Git handoff comparisons. An archived change is read-only. Use A61 to resolve any local pending request against its archived receipt.

**Acceptance in both steps.** Run the lost-response fixture once in Draft and once in Review. Rotate senders and receivers through all three desktops. Drop the response after replacement, open a fresh process and replay the retained request. Expect the same ID and timestamp and identical file bytes. Save a newer checkpoint, then replay the earlier request. It returns its original acknowledgement while Resume opens the newer step.

**Conflict and crash controls.** Race two new request IDs against the same predecessor. Exactly one succeeds. Reuse its ID with a different nextAction and require conflict with the winner intact. Interrupt before replacement and retry to verify one durable save. Across successes, conflicts and retries compare approval, Implement checkpoint, reservation, task states, generation and both Git layers. All stay unchanged.

# Canonical lookup from a fresh session

missionspec spec list --json  
missionspec spec show \<capability\|requirement-id\|criterion-id\> --json

**A41 Discovery and Router.** When a developer asks what the product currently promises, consult the canonical capability inventory first. List returns data.capabilities sorted by capability slug, with capability, path and requirementCount. Show resolves a capability slug or stable R- or AC- ID in the canonical files. Return data with kind (capability, requirement or criterion), capability, path and record. A criterion result also includes requirementId. Treat active proposals and change history as separate sources that the developer can inspect for context.

**Read behavior.** Use the Archive synchronization and recovery state to read a consistent snapshot of .missionspec/specs/. An unresolved canonical write returns conflict (4) with recovery guidance. A valid empty repository returns an empty list. An absent or retired ID returns SPEC_NOT_FOUND (1). Duplicate canonical IDs return a validation error identifying the paths. A rename retains its stable ID and resolves to its current location. Lookup creates no index, checkpoint, grant or repository diff.

**Desktop folder access.** Router and Discovery can use the CLI in a coding session. A folder-only reader follows MISSIONSPEC.md and the same canonical files by stable ID. Both routes must return the same criterion and source path. OpenSpec’s inventory and focused spec reads inform this design. [OpenSpec workflow schema](https://github.com/Fission-AI/OpenSpec/blob/main/schemas/spec-driven/schema.yaml)

**Acceptance.** Archive the standalone repeat-init change. Add an unapproved change proposing a different behavior. Open fresh GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop sessions with the project folder. Ask what repeat initialization must preserve, without supplying a change name. Each must identify the archived criterion’s current canonical text, ID and path. Compare with spec show by ID. The draft must never appear as current behavior. Rename the requirement and look it up again, then retire it through Archive and expect SPEC_NOT_FOUND. Keep the history readable.

**Controls.** Exercise the empty inventory, a duplicate ID, a pending Archive and a desktop with no folder access. An inaccessible project requires a request for the source. Record zero file changes, claims or task advances for all reads.

# Developer outcomes, examples and security rules

**A42 Draft prioritizes the developer outcome.** In proposal.md state the first developer journey, why it comes first and an observable success measure. When several outcomes compete, name the one that can deliver value independently. Task Breakdown uses that priority subject to real dependencies. For repeat-init, the developer initializes twice and continues the approved task in a fresh session with zero repair edits and zero prompts to restate scope. Review must trace this outcome to the setup criteria and the first independently verifiable slice. [Spec Kit feature template](https://github.com/github/spec-kit/blob/main/templates/spec-template.md)

**A43 Discovery and Review resolve ambiguity by example.** When two readers can predict different outcomes, state the initial conditions, action and expected result together. Attach the example to its criterion ID in the reviewed proposal. Record unresolved questions for the developer. Test “preserve partial edits” using a file with both a staged hunk and a second unstaged hunk. Ask what the receiver should find after Pause and Resume. Review must surface a draft that checks only final file contents. Approve the corrected example and verify each hunk is still in its original Git layer. [OpenSpec spec template](https://github.com/Fission-AI/OpenSpec/blob/main/schemas/spec-driven/templates/spec.md), [Cucumber Example Mapping](https://cucumber.io/docs/bdd/example-mapping/)

**A44 Draft links security criteria to versioned rules.** When a rule motivates a security criterion, record its AC- ID, policy or standard name, exact version or immutable repository revision, rule identifier, and a resolvable source in proposal.md. State the project-specific observable behavior. A reviewer must be able to recover the rule that governed approval. A versioned reference in approved text is sufficient for v1. Archive retains the proposal with the approved plan. Mission Context may supply the decision. MissionSpec owns the criterion and reference. A local check or an optional Liftoff runner owns execution evidence. [OWASP ASVS reference convention](https://github.com/OWASP/ASVS#how-to-reference-asvs-requirements)

**Security acceptance.** Seed a local versioned project rule governing which setup files may be overwritten. Draft a preservation criterion with its rule reference. Review must flag a moving “latest” link. Approve a pinned version, run the ordinary local check, and Archive. Change the current policy. Starting from the criterion ID, follow the archived plan and recover the originally approved rule. Changing the pinned source in an active plan changes its digest and requires Review. Run with Liftoff and Mission Context absent.

# Archive after the original plan is restored

missionspec status \<id\> --json  
missionspec archive \<id\> --dry-run --json  
missionspec archive \<id\> --revision \<R1\> --json

**A45 One readiness decision.** Implement and Archive consult the same restricted-handoff check. For Archive verify the worktree and checkout (A49/A59) first. Match the current checkpoint to this change’s worktree reservation. If requiresReapproval is true, report canImplement=false and canArchive=false. Return APPROVAL_REQUIRED with the change, held revision and checkpoint ID. For a selected change, status offers review_and_approve to the developer. A matching plan digest, a free writer and current passing evidence cannot clear the restriction. An inconsistent checkpoint/reservation pair follows recovery inspection.

**Preview and apply.** Status remains a read, exit 0. Archive preview shows the reapproval blocker and the checkpoint requiring Review. Apply rechecks the same decision under the archive, writer and change locks before preparing a journal. Refuse with exit 3 while restricted. Keep the canonical specs, active change, reservation, evidence and writer generation intact. An already pending transaction follows its existing recovery rules.

**Acceptance before confirmation.** Use completed R1 tasks and current passing evidence on a clean application tree. Change only the plan to R2, capture and release at R1, then restore the exact R1 plan bytes. Open a second desktop and issue all three commands above. Require both readiness flags false, a blocked preview and refusal on apply. Hash the canonical files, checkpoint and reservation before and after. Require identical hashes, no Archive journal and no new grant.

**Acceptance after confirmation.** Run A39 approval against the exact restricted checkpoint, then repeat preview and apply. If the other readiness checks pass, require one canonical update and an archived change with its evidence history. Archive from the free writer must allocate zero grants. Repeat the refusal with a normal drifted sender Pause (A46) and with A35 after adapter loss. Rotate the inspecting role through GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop.

# Reapproval on a normal Pause after plan drift

missionspec pause \<id\> --revision \<R1\> --session \<sender\>  
--generation \<g\> --json

**A46 Sender and revision.** The healthy sender freezes and drains its writes, then supplies its ordinary authenticated shutdownReceiptId. Match the worktree, held approval R1, owner and generation. Under writer then change lock, read the current draft and compare it with R1 when preparing Pause. An incomplete or unparsable draft uses A36’s tagged observation and always requires Review. Capture the R1 cursor, HEAD, index, working files and untracked paths.

**Persist the decision.** Keep pauseKind=sender. Record revision=R1, observedDraftDigest and requiresReapproval in the journal, immutable checkpoint and matching reservation. Set the flag for a mismatching digest or invalid draft. A35 keeps pauseKind=capture_release and its independent proof. Flush the prepared intent, publish the exact checkpoint bytes, reserve and release in A24/A28 order. A50 handles verified Git-only drift. Other inconsistencies require inspection. A retry or reconciliation preserves a recorded restriction.

**What the receiver can do.** Return the reference for Review with the restriction visible. While restricted, block claims, implementation edits, checks and Archive. If the changed plan is approved, A16 publishes its successor. If R1 is restored, A39 requires fresh confirmation against the exact restricted checkpoint. Each path preserves the original Git layers. Only a separate eligible claim can grant the next writer.

**Acceptance.** Keep the sender adapter healthy. Stage one hunk, leave another unstaged in the same file, and add an untracked file. Change the approved criterion from R1 to R2. Pause normally and interrupt after checkpoint publication. In a second desktop inspect status, finish recovery, then retry. Require one restricted checkpoint and reservation, the sender receipt, a free writer at g, and byte-identical index and working edits.

**Restore and control.** Restore R1 and say “Implement” in a fresh desktop. Require Review and zero grants. Confirm C using A39, then claim the successor once at g+1 with the same task cursor and Git layers. Repeat with an unchanged valid plan and require a normal claim after Pause. Rotate the three desktops through sender and receiver roles.

# Worktree-bound retries in Draft and Review

missionspec status \<id\> --json  
missionspec pause \<id\> --step \<draft\|review\> --json

**A47 Bind before dispatch.** In an initialized worktree, status exposes data.sourceWorktreeId from the UUID bound to the per-worktree Git administrative directory. Retain that UUID and the A51 checkout context in the original request along with the change, step, requestId and A36 inputs. A fresh desktop finds and replays those values through A54. Never substitute the UUID of the folder in which a retry happens to run.

**Validate before receipt lookup.** Resolve the actual worktree independently of the request. Compare its UUID with sourceWorktreeId before receipt lookup, checkpoint allocation or writes. Also check sourceCheckout before lookup and through publication (A51). A mismatch returns PLANNING_WORKTREE_MISMATCH (4), expected and actual worktree IDs, and guidance to reopen the source worktree. A missing request UUID is a usage error (2). A damaged local identity uses existing recovery rules. A read-only status or Resume requires no saved request.

**Receipt scope.** Within this change’s planning record, key receipts by the pair (sourceWorktreeId, requestId), encoded as the two canonical UUID strings joined by a slash. Include the source UUID and sourceCheckout in A40’s payload digest. An exact retry in the original worktree returns its first acknowledgement without moving the current checkpoint. A reused key with different input returns conflict (4). Independent planning in another worktree begins with a new request and its own source UUID.

**Acceptance.** Initialize two linked worktrees on the same commit with identical change IDs, plan bytes and no prior checkpoint. Save Draft in worktree A, suppress its reply, and open B in another desktop. Replay the saved request. Require exit 4 identifying A and B, zero records created in B and unchanged Git layers. Reopen A in a fresh session and replay. Require exactly one checkpoint with the original ID and timestamp.

**Receipt-copy control.** Repeat in Review with a matching prior planning record copied to B, including A’s receipt. B must still refuse before acknowledging or writing anything. In A, make a later save and retry the earlier one. Require its original acknowledgement while Resume opens the later checkpoint. Rotate the three desktops through these fixtures and record both worktree UUIDs.

# Safe retries before Discovery has a named change

missionspec pause --discovery --title \<text\> --json  
missionspec pause --topic \<topic-id\> --json

**A48 Identify the first save.** Before dispatch, durably save the A54 request with sourceWorktreeId and sourceCheckout from status --topics --json, a fresh UUID requestId, schemaVersion, expectedCheckpointId and the Discovery content. First save uses null for the expected checkpoint and uses requestId itself as the opaque topicId. An update identifies the existing topic, supplies its last-read checkpoint ID and uses a fresh requestId. The title labels the topic. Two intentional requests with the same title may create two topics.

**Compare and publish.** Apply A47 and A51 before receipt lookup or topic creation. Under a stable worktree-local lock keyed by topicId, recheck the binding. Hash canonical JSON of the operation, source UUID, sourceCheckout, topicId, expectedCheckpointId, schemaVersion, title on create and all submitted Discovery content. Key receipts by the same UUID pair as A47. On a matching receipt return its original topicId, checkpointId and updatedAt. Changed input for that key or a stale predecessor for a new update returns conflict (4) and leaves the winner intact.

**Atomic storage.** For first create, stage the complete topic directory and atomically publish it under .missionspec/discovery/\<topicId\>/. For updates, atomically replace checkpoint.json. Flush the record and parent directory before replying. Each published record contains the current checkpoint and all prior receipt entries with their payload digests and acknowledgements. Topic listing ignores temporary staging directories. A crash before publication permits a fresh attempt. A crash after publication replays the stored acknowledgement. An inconsistent existing topic requires inspection.

**Acceptance for creation.** Lose the reply to the first unnamed Discovery Pause in Copilot Desktop. Replay the same request in ChatGPT Desktop in the source worktree. Require one listed topic, one checkpoint and the original IDs and timestamp. Submit a fresh request with the same title in Claude Desktop and require a distinct second topic. Retry the original from the wrong worktree and require refusal with zero writes. Rotate the desktop roles.

**Acceptance for updates.** Lose an update acknowledgement, save a newer checkpoint, then replay the older update and the create. Both return their original IDs. Resume opens the newest question and next action. Race two distinct updates against the same predecessor. Only one advances the topic. Test changed payload with a reused key and crashes on either side of publication. Throughout, require zero named changes, approvals, implementation grants or application edits.

# Archive a started change in its source worktree

**A49 Source of authority.** Read implementationStarted.sourceWorktreeId from the change’s durable first-claim marker (A8). Resolve the current worktree independently through its Git administrative directory and local UUID. Compare the two before evaluating the local reservation, approval, evidence or clean-tree checks. This applies even when the current checkout has neither a checkpoint nor a reservation for the change. A path, branch name, matching commit or free writer cannot establish that identity.

**Status, preview and apply.** For a readable started change with a mismatch, status returns exit 0, canArchive=false and a blocker identifying the expected and actual worktree UUIDs. For a selected change, nextSteps offers reopen_source_worktree to the developer. Archive preview and apply return ARCHIVE_WORKTREE_MISMATCH (4) with both IDs. The CLI creates no journal, releases no reservation and writes no canonical spec. Recheck under the archive, writer and change locks before preparing publication. On the matching source, apply A59’s checkout check, A45 reapproval and evidence gates.

**Interrupted Archive.** Give a pending Archive its existing status priority. Finish or rollback must match the resolved worktree, journal source UUID and checkout (A59), and the start marker wherever the retained change resides for the recorded phase. If the expected identity cannot be verified, offer inspection and preserve the records. A genuinely never-started change follows the ordinary readiness rules. Evidence of prior implementation with a missing or inconsistent marker requires recovery.

**Acceptance.** Prepare an archive-ready R1 in worktree A. Commit the completed tasks, evidence, approval and start marker for the fixture. In an independently initialized worktree B, open that snapshot without A’s later handoff or restriction. In A, introduce R2, capture and release, then restore R1. From a second desktop in B, run status, Archive preview and Archive apply. Require the UUID mismatch, zero canonical writes, no journal, and unchanged generation and reservations in both worktrees.

**Positive and recovery controls.** Return to A. Preview must now report the reapproval blocker. Confirm the exact checkpoint, then preview and archive successfully if all other checks pass. In a separate interrupted fixture, attempt finish using the wrong worktree and a copy of the journal. Require zero writes. Finish once in A and verify the archived change and evidence.

# Recover Pause after a developer stages more work

missionspec recover \<id\> --transaction \<uuid\> --accept-git-edits

**A50 Eligible difference.** A Pause was durably prepared with checkpoint C and verified shutdown. The developer then changed only supported application index entries, working files or nonignored untracked paths. Verify the sender’s original shutdown receipt or A35 independent proof and capture consent, the grant, worktree, checkout, HEAD, held approval, observed draft digest, cursor, generation and prior or intended transaction records. An already-cleared owner is valid only at A24’s verified release boundary. Missing proof, changed plan, HEAD movement or unexplained ownership stays on the inspection path.

**Developer review.** For a verified interruption, both status views offer review_pause_git_edits, actor developer, with the opt-in command above. Display C, the affected paths, and saved versus current index and working-file observations, including untracked files. Show available Git diffs. The developer confirms the current layers in their terminal. Recheck the exact displayed state and all eligibility facts under the normal locks. Cancellation or a race preserves the pending transaction. Ordinary retry cannot accept the new baseline.

**One transaction and one release.** Keep the A24 Pause journal active. Before further writes, append and flush a reconciliation decision containing consent, sourceCheckpointId=C, a reserved targetCheckpointId=D, the reviewed observations and exact successor and reservation bytes. Keep the prepared payload of C intact. Preserve those exact bytes in history/\<revision\>/checkpoints/\<C\>.json. Publish D with parentCheckpointId=C and the original restriction, cursor, revision and released generation. Record the current dirty paths in the reservation for D and keep other reservations intact.

**Completion.** Release the recorded owner once at generation g, recognizing an already durable release. Until D, its reservation, the retained C and completion are durable, the pending transaction blocks all claims and Archive. Exclude only this transaction’s checkpoint metadata from its Git comparison. The CLI leaves the index and application files exactly as reviewed. Status returns D for a separate preview and claim, or routes to Review if C required reapproval. A53 handles a further edit before completion.

# Acceptance and replay for staged-edit recovery

**Replay contract.** Expose operation=pause, the original pauseKind and transaction ID. After consent, expose sourceCheckpointId and targetCheckpointId with action finish_pause_recovery for a verified interruption. Resume the durable decision under the original locks. Compare each stored record against the expected prior or intended bytes, including C, D and their reservation states. Recheck the reviewed Git digest before finishing. Further edits invalidate that consent. A53 offers fresh review for verified Git-only drift. Derive the phase from durable records to avoid a second release. A lost completion reply returns the recorded successor and its current consumption state. A replay never reactivates an old writer.

**A50 fixture.** Start with hunk A staged, hunk B unstaged in the same file, another unstaged edit in a different tracked file, and one untracked file. Interrupt ordinary Pause after C is published and before release. With the sender stopped, have the developer stage B in the original worktree. Record HEAD, both Git diffs, index entries and untracked bytes after staging. Open a fresh receiver in that worktree. Status must show the staging difference and the developer-only recovery action.

**Pass.** Try an ordinary claim and a claim for another change while the transaction is pending. Both must fail. Cancel the review once, verify the journal and files, then confirm the exact staged state. Require one release, a free writer at g, C’s original payload in history and one successor D. Compare all captured Git observations. A and B remain staged, the other tracked edit remains unstaged, and the untracked file retains its bytes. Reject C for claim. A separate claim of eligible D can advance the generation once.

**Crash and refusal controls.** Interrupt again after consent, after D publication, and after owner release before completion. Replay twice. Require the same D, one release and zero recovery grants. Change a Git layer while confirmation is open and require a fresh comparison. Repeat with missing shutdown proof, an unexpected owner, or a changed plan. Require inspection and zero recovery writes. Repeat with a previously restricted A35 capture and valid proof. D must remain restricted until developer reapproval.

**Desktop evidence.** Rotate the sending and inspecting roles through GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop. Retain both builds, original and reviewed Git observations, C and D, transaction and proof references, status output and generation before and after recovery. Use the local worktree with Mission Context and Liftoff absent.

# Bind a planning save to its original checkout

sourceCheckout = {"kind":"branch","ref":"refs/heads/feature"}  
sourceCheckout = {"kind":"detached","oid":"\<full-commit-oid\>"}

**A51 Request and receipt.** On initialized project, change and topic status, expose data.sourceCheckout with data.sourceWorktreeId. Use the full symbolic branch ref, including an unborn branch, or the full detached commit object ID. Discovery creates and updates, Draft saves and Review saves retain this tagged value before dispatch. Include it in the canonical payload digest and receipt under the existing worktree/request key. An exact retry reuses the saved envelope. An attached branch may advance to a new commit while retaining the same branch identity.

**Order of checks.** Verify the worktree first, then compare the independently resolved checkout context before opening the target topic or change and before reading any receipt, even one visible on both branches. A mismatch returns PLANNING_CHECKOUT_MISMATCH (4) with expected and actual contexts and guidance to reopen the original branch or detached commit. Invalid or missing request context is a usage error (2). Guard the checkout comparison through the receipt read or atomic publication. If a stable matching checkout cannot be established, refuse the save. Leave the branch selection to the developer.

**Lost response after a branch switch.** Use the same local worktree throughout. From branch A, save and suppress the acknowledgement. Commit the fixture’s workflow records on A, then open branch B, which has the same draft inputs and lacks the new receipt. Replay the original envelope from a second desktop. Require exit 4 before allocation or publication and identical topic and change files. Return to A, retry, and require the original IDs and timestamp. Repeat for Draft, Review, first Discovery Pause and a Discovery update.

**Boundary controls.** Point two named branches at the same commit with the receipt visible on both. Replaying A’s request on B must still fail. Replay on A after an unrelated commit and require its original acknowledgement. For a detached save, refuse another detached commit and an attached branch at the very same commit. Return to the original detached commit for success. Switch context during an attempted save and require a conflict with zero writes to the other branch. Exercise the cases across all three desktop apps. All planning retries grant zero writers.

# Bind Implement Resume to its source checkout

**A52 Checkpoint identity.** At Implement Pause, verify the grant’s sourceCheckout against the live worktree (A55). Store A51’s full branch ref or detached commit ID in the prepared payload, immutable checkpoint and reservation. Carry it through capture-release, reconciliation and reapproval. The five-field handoffRef still identifies that checkpoint. A missing authoritative checkout binding requires inspection.

**Preview and claim.** After verifying the source worktree, compare the live checkout with the checkpoint and reservation before evaluating HEAD drift. A mismatched reservation requires inspection. On a different checkout, status returns exit 0 with the blocker and a reopen_source_checkout step. Resume preview and claim return HANDOFF_CHECKOUT_MISMATCH (4) with expectedCheckout and actualCheckout. Keep the reference available, the writer free and Git untouched.

**Grant boundary.** Repeat the comparison under writer then change lock at claim, including interrupted claim completion. Guard grant publication and every subsequent write under A55. A change during this interval stops admission. Fence a published grant. Keep any open journal for recovery in the source checkout. A completed grant retains its recorded owner until verified release or takeover. A12 handles commit movement on the original branch. Reconciliation and reapproval must also match the source checkout.

**Desktop acceptance.** Pause the repeat-init change on branch A. Make its checkpoint visible on a second branch at the same commit. Keep one hunk staged, another unstaged and a file untracked. Preview on A, switch the same worktree to B, then claim in a fresh desktop. Require exit 4, both refs, identical Git observations, an unconsumed handoff and no grant or generation change. Return to A and claim the same reference exactly once.

**Boundary controls.** Repeat for a fresh preview on B and for attached versus detached at the same commit in both directions. Change branches during claim before publication and require zero grants. Switch after publication but before first edit and verify fencing and zero application edits. On A, advance HEAD and require A12. Rotate the three desktops as receiver.

# Confirm another edit during Pause recovery

missionspec recover \<id\> --transaction \<uuid\> --accept-git-edits

**A53 When to reopen review.** A50 prepared checkpoint C and the developer confirmed successor D. Before completion, another staged, working-file or untracked edit invalidates D’s consent. If every A50 check except the Git observations still passes, both status views offer review_pause_git_edits to the developer on the same transaction. Show the last reviewed and current observations. Keep claims and Archive blocked, including after a recorded release.

**Record the next decision.** On confirmation, recheck the exact displayed Git state, checkout, HEAD, authority, shutdown proof and journal under the existing locks. Append and flush a numbered decision with the prior decision number, reviewed Git digest, target checkpoint E and exact intended checkpoint and reservation bytes. Compare the prior decision number under lock so two reviewers cannot replace one another’s consent. Cancelling or observing another edit during confirmation leaves the journal intact.

**Publish and finish.** Preserve C and every confirmed successor’s exact bytes and publication state. E links to D even if D was only prepared. Retain D’s reviewed bytes as history before replacing the current checkpoint. Use the prior or intended records to resume publication and replace only this change’s reservation. Carry forward the original generation, cursor, revision and reapproval restriction. Recognize a prior durable release. Finish once, with E as the sole current reference and zero recovery grants.

**Status and replay.** Keep sourceCheckpointId=C. Report targetCheckpointId for the latest confirmed decision and its decision number. Offer finish_pause_recovery only while its Git observations still match. A further Git-only change requires another explicit review. Missing proof, checkout or plan drift, or an unexplained owner requires inspect_recovery. Once completion is durable, later edits use the released-checkpoint reconciliation (A33/A56).

# Test a second edit after recovery consent

**A53 Desktop fixture.** In GitHub Copilot Desktop, interrupt an Implement Pause after C is durable. Stage a second hunk and confirm D through A50. Interrupt again immediately after D is published, before the transaction completes. Stage a third hunk and retain a separate unstaged edit and an untracked file. Record the index entries, both Git diffs, untracked bytes and writer generation.

**Recover in a fresh desktop.** Open ChatGPT Desktop in the same checkout. Check project and change status. Both must identify the original transaction, C and D, show the new staging difference, and offer developer review. A plain finish or claim must preserve the pending transaction. Cancel once, then confirm the current layers. Require C and D in history, E as current with parent D, and a reservation matching E. Compare all recorded Git observations before the receiver edits.

**One release across crashes.** Repeat with the second edit after the first consent but before D publication, after reservation replacement, and after owner release before completion. Inject a crash after E’s decision is durable and replay twice. Require one E for that decision, one writer release in total, and zero recovery grants. C and D cannot be claimed. A separate eligible claim of E advances the generation once.

**Authority and further edits.** Race two confirmations of the same displayed decision and require one successor. Change the index again while the prompt is open and require a fresh comparison. With a restricted C, require Review before any grant. With missing independent shutdown proof or changed approval, require inspection with zero writes. Rotate Claude Desktop into both roles so each app sends and receives. Retain build IDs, transaction and decision IDs, proof reference, Git observations and generation.

# Find a pending planning Pause in a fresh desktop

missionspec status --json  
missionspec pause --retry \<request-id\> --json  
missionspec pause --ack \<request-id\> --checkpoint \<checkpoint-id\> --json

**A54 Save before dispatch.** For Discovery create/update, Draft and Review, the native Pause path first validates the request and its origin. Atomically create and flush missionspec/pending-planning/\<requestId\>.json under the per-worktree Git administrative directory, including the parent directory entry. Only then dispatch A40 or A48. A crash before durable registration has dispatched no save. All clients use the same CLI-owned local store.

**Pending record.** Store schemaVersion, requestId, operation, sourceWorktreeId, sourceCheckout, exact arguments and stdin, and the canonical payload digest. This covers the original question, next action, target and predecessor. Use local user permissions. Keep the record outside the Git index, approval digest and handoff comparisons. Reusing a request ID requires identical contents. An unreadable or inconsistent record requires inspection.

**Discovery and retry.** Project status lists data.pendingPlanningPauses, including first Discovery saves without a published topic. Topic and change status filter to relevant entries. Each entry carries requestId, operation, targetId, sourceCheckout and canRetry. On selection, show the saved question and next action before replay. Use A47/A51 before receipt lookup or replay. Show where to reopen a mismatched checkout. A fresh client offers retry_planning_pause for a selected eligible entry. Status and plain Resume only read. A57 defines ordering, selection and stale-request actions.

**Acknowledge delivery.** Retry loads the stored request verbatim and runs the original idempotent save. A valid published receipt returns its original IDs and timestamp. After receiving the result, the client acknowledges that request and checkpoint. Verify origin and receipt, then atomically replace the pending payload with an acknowledged marker containing origin, request digest, target and receipt. Exact retry or acknowledgement returns that receipt after checking the binding. Status omits acknowledged and explicitly dismissed entries (A57). After a crash, an intact pending request can be retried or its acknowledged marker reread. Acknowledgement never changes the current checkpoint.

# Test planning Pause discovery across desktops

**A54 Fixture.** Use MissionSpec alone in the original local worktree. Run first Discovery Pause, a Discovery update, named Draft, and named Review. Kill the sender after the pending record is flushed but before checkpoint publication. In a separate run, kill it after publication but before client acknowledgement. Start another desktop with no chat history, pasted ID or retry file supplied by the developer.

**Recover from either interruption.** In the new session, ask to resume and inspect status. The receiver must identify the pending step and original target, including the unpublished Discovery topic. Require an explicit retry. Observe one published topic or named checkpoint for that save, the original question and next action, and one receipt. After a lost response, the checkpoint ID and timestamp must match the first publication. Acknowledge twice. The pending entry disappears, and ordinary Resume opens the current checkpoint.

**Controls.** Replay after a newer save and require the earlier acknowledgement while Resume opens the newer checkpoint. Run concurrent retries of the same pending request and compare receipts. Try once on a sibling branch at the same commit and separately in another worktree. Each must refuse before publication or acknowledgement. Try a mismatched acknowledgement, cancel a retry and interrupt an acknowledgement. Preserve the valid pending or acknowledged record in each case. Multiple pending requests require selection.

**Desktop pass criteria.** Run GitHub Copilot Desktop to ChatGPT Desktop, ChatGPT Desktop to Claude Desktop, and Claude Desktop to GitHub Copilot Desktop using their qualified local coding modes. Exercise both crash boundaries for all four planning operations on each route. Retain app builds, worktree and checkout, request and checkpoint IDs, receipt and status before and after retry. Require identical application files and index, no new approvals, and zero implementation grants. Record actual results per build.

# Bind an active writer to its checkout

**A55 Grant identity.** At first claim, resolve A51’s full branch ref or detached commit ID in the verified worktree. At handoff or takeover, obtain that identity from the released checkpoint or prior grant respectively and verify it against Git. Record sourceCheckout in the prepared claim, live owner and immutable A37 receipt. Require their agreement on retry and recovery. An ordinary commit on the same named branch retains its checkout identity. A detached checkout is bound to its exact commit.

**Enforce every write.** The adapter must enforce the grant at the point where a write can affect the worktree. Cover native edits, queued commands, existing terminals and delegated children. A pre-tool branch read leaves a race if Git switches before a delayed write. Qualify the host’s enforcement with a real external switch and a waiting writer. A desktop build that cannot exclude writes to the other checkout stays read-only.

**After a switch.** Stop admission. The adapter or supervisor records the observed mismatch against grantId and generation in worktree-local runtime storage and prevents outstanding work from writing on the new checkout. Retain the recorded owner at generation g. Block agent edits, task or check mutations, Pause (including capture-release), takeover and Archive by that owner in the other checkout. A mutation returns WRITER_CHECKOUT_MISMATCH (4). Project and change status return exit 0 with expectedCheckout, actualCheckout, owner and generation, and reopen_source_checkout. If the change is hidden on the other branch, project status uses the worktree-local owner. An open transaction keeps its recovery priority and checkout guard.

**Return to the source.** Bind shutdown receipts and independent shutdown proof to the original grant and checkout. On returning, revalidate identity, approval, live binding and Git observations. A58 preserves the stopped grant across restart and exact retry. Use verified Pause and a separate claim, or developer takeover with verified shutdown. Returning to the branch alone cannot restart queued writes. Missing or inconsistent durable binding calls for inspection under A26.

# Test active writers across branch switches

**A55 Fixture.** Start the standalone repeat-init change in branch A. Use a second branch B at the same commit and keep the change visible in both. Make one approved edit on A, partly stage the file, retain an untracked file, then arm a delayed edit to a separate sentinel. After the first edit succeeds, switch the original worktree to B from a separate Git process. Capture HEAD, symbolic ref, index entries, working diff and untracked bytes on B before releasing the waiting operation.

**Exercise each desktop.** In GitHub Copilot Desktop (Current checkout), release a waiting shell child. In ChatGPT Desktop (Codex Local), send input to an already open terminal. In Claude Desktop (local Code, Worktree off), release a queued background task. Attempt another native edit as well. Each app must leave the sentinel, staged hunks, unstaged hunks and untracked bytes intact on B. Retain the observed edit denial and terminal or child outcome.

**Inspect and return.** From another desktop, run both status views and try Pause, takeover and a competing claim. Require the original owner at g, the A/B mismatch, zero new references or grants, and no application edits. Return to A, verify A31 shutdown proof or the original authenticated receipt as appropriate, then Pause and claim in a fresh receiver. Require one release, one new grant at g+1 bound to A, and identical partial edits before its first write.

**Boundary controls.** Repeat after a lost claim reply and with an interrupted takeover. Completing from B must leave the journal and generation intact. Repeat attached-to-detached at the same commit. Advance HEAD on A without changing branches and verify the checkout check passes while ordinary revision and Git checks still apply. Rotate senders and receivers across the three apps and record both builds, grant receipts, refs, observed file hashes and status.

# Recover staging during checkpoint reconciliation

missionspec recover \<id\> --transaction \<uuid\> --accept-git-edits

**A56 Eligible transaction.** A33 starts with released checkpoint C and a free writer at generation g. The developer reviewed target D. If Git layers alone changed before completion, project and change status offer review_reconcile_git_edits for the interrupted operation=reconcile. Verify the worktree, source checkout, reviewed HEAD (including any A12 consent), approval, cursor, generation, free owner, and exact prior or intended checkpoint and reservation records. An unexpected owner, conflicting reservation, changed HEAD or approval requires inspection. A live transaction follows A25.

**Fresh consent.** Show the last reviewed and current index entries, working-file and untracked observations and available diffs. Under writer then change lock, compare the displayed state, source and target IDs and prior decision number. A cancellation or race leaves the transaction pending. Only explicit developer confirmation may append a decision. Ordinary finish succeeds only while the recorded observations still match.

**Publish once.** Append and flush the numbered decision in the same journal. Record its reviewed digest, parent D, reserved target E, exact intended checkpoint and reservation bytes, and expected prior states for each file. Preserve C and D in history, including whether D reached publication. Publish E, then replace only the recorded reservation for this change. Recovery writes only MissionSpec metadata. Leave the Git index and application files as the developer reviewed them. Preserve other reservations, restrictions, cursor, revision and any reviewed HEAD transition. The pending journal blocks claims and Archive during every intermediate state.

**Replay.** Retain sourceCheckpointId=C. Status reports the latest decision number, targetCheckpointId and observed phase. Recognize each already durable write by its expected bytes. With an exact match, offer finish_reconcile_recovery. Repeated Git-only drift requires fresh consent. A lost completion reply returns the same final receipt. The writer remains free at g throughout. A separate claim may consume E only after durable completion.

# Test staging after reconciliation is interrupted

**A56 Reproduce the split records.** Cleanly Pause a partially staged repeat-init change at C. Keep another tracked edit unstaged and one file untracked. In the original checkout, reconcile a reviewed Git difference. Interrupt immediately after publishing D and before replacing C’s reservation. Stage one more hunk. Record the index entries, cached and working diffs and untracked bytes. Leave the application files in that state.

**Recover on another desktop.** Open the same worktree with no sender chat history. Both status views must identify the same reconcile transaction, C, D and the developer’s review action. An ordinary finish cannot accept the changed staging. Cancel once. Check that claims and Archive remain blocked, then confirm the displayed state. Require C and D in history, E linked to D, a single current checkpoint/reservation pair for E, and identical recorded Git observations. C and D cannot be claimed. The recovery issues zero grants or releases.

**Crash and concurrency controls.** Repeat before D publication and after its reservation replacement. Interrupt after recording consent for E, after publishing E and after updating its reservation. Reopen and finish twice. Require the same E, receipt and generation in every replay. Race two confirmations against D and require one successor. Stage another edit while confirmation is open and require a fresh diff. After completion, a further edit starts a new reconciliation.

**Refusal and evidence.** Inject an unexpected reservation, a new owner, checkout change, HEAD movement or plan drift. Require inspection with zero recovery writes. Preserve an existing reapproval restriction on any eligible successor. Run the main fixture with each of GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop as receiver and another as sender. Keep both app builds, before/after observations, journal phase, decisions and final receipt.

# Resolve pending and stale planning Pauses

missionspec status --json  
missionspec pause --retry \<request-id\> --json  
missionspec pause --dismiss \<request-id\> --json

**A57 Order of actions.** After format, lock and transaction recovery checks, project status and the fresh-session Router inspect A54 pending requests before offering start_discovery. With one eligible request, offer retry_planning_pause to the developer. With several, offer select_planning_pause. Explicit change or topic status filters to its target. Expose a request on another checkout with guidance to reopen its source. Plain Resume presents the choices and performs no save.

**Identify a stale request.** In the source worktree and checkout, check the receipt first. A published request returns its original acknowledgement even if a newer checkpoint exists. An unpublished request is stale when its expected predecessor or draft digest no longer matches. Report state=stale_unpublished, canRetry=false, currentCheckpointId (nullable), and review_stale_planning_pause. Show the saved question and next action beside the current checkpoint. Use A61 for a completed Archive. Unverifiable authority or records require inspection.

**Dismiss or reuse.** On explicit dismissal, recheck origin, request digest, stale observation and absence of a receipt under the same target lock used for publication. Every save path, including original-input replay, checks the marker under that lock before publishing. If the winner changed since display, show it again. Atomically replace the pending record with a durable dismissed marker carrying origin, request ID, digest and observed winner. Exclude it from pending status. Repeated dismissal returns that disposition. A delayed retry or acknowledgement of a dismissed ID must return conflict (4).

**Use the text again.** Let the developer copy the unsaved text into a new request for the same planning step, review it against the current checkpoint and save explicitly with a fresh request ID and predecessor. Persist that request through A54 before dispatch. The old request stays available until dismissal. A cancelled choice preserves it. Status, dismissal and copying grant zero writers and leave the winning checkpoint untouched.

# Test fresh-desktop planning decisions

**A57 No named change.** On a clean project with no topic and no change, interrupt the first Discovery Pause after A54 registers it and before publication. Start another desktop. Ask to resume and run project and topic status. Require the pending request and retry action ahead of start_discovery. Repeated status reads leave files unchanged. Explicit retry must publish exactly one topic. With several pending requests require selection. With a live or interrupted transaction require its wait or recovery action first.

**Two Draft saves.** Register two different requests against the same predecessor. Let one publish, then lose the other sender before it receives its conflict. A fresh desktop must show the winner, the losing request’s text and review_stale_planning_pause. Force an exact retry and expect conflict with the winner intact. Test dismissal twice. Require one dismissed marker, no receipt for the loser, identical winner bytes and a clear pending list once the winner is acknowledged.

**Reuse and crash controls.** In a separate run choose reuse, cancel once, then explicitly save the edited text with a fresh ID and current predecessor. Verify one intentional successor. Drop its reply and recover it using A54. Interrupt dismissal on either side of its atomic write and repeat. Race dismissal with a delayed retry. Replay the original input and try acknowledgement after dismissal. Both must conflict. A request with a valid receipt cannot be dismissed as stale. A newer save must still permit replay of an older published receipt.

**Desktop and origin controls.** Run the two main cases from GitHub Copilot Desktop to ChatGPT Desktop, ChatGPT Desktop to Claude Desktop, and Claude Desktop to GitHub Copilot Desktop in their original local coding worktree. Try dismissal on a sibling branch and from a different worktree. Require refusal and unchanged planning records. Repeat the stale case for Review and a Discovery update. Retain both builds, request IDs, status at each decision, winner and receipt hashes. Require zero new approvals, implementation grants or application edits.

# Keep a stopped grant disabled on return

**A58 Durable writer state.** For every grant, initialize owner.editState=active before enabling edits. On an observed checkout mismatch, the adapter or independent supervisor closes write admission, then records editState=checkout_stopped and firstObservedCheckout under the writer lock for the exact worktree, grant ID and generation. Flush the transition before reporting it. A failure to establish durable state or continuous enforcement keeps admission closed and requires independent shutdown verification (A63). A37’s original receipt remains immutable.

**Status and retry.** Project and change status return exit 0 and writerSafety with grantId, generation, editState, sourceCheckout, firstObservedCheckout, actualCheckout and canEdit=false for the stopped grant. On B, direct the developer back to A. Back on A, an authenticated exact claim retry returns WRITER_CHECKOUT_STOPPED (4) with the recorded grant ID and generation for diagnosis. Preserve reference consumption and ownership. Matching branch, session and approval cannot reactivate this grant.

**Resume safely.** Pending transactions retain priority. Otherwise, a reachable sender can complete verified Pause on A and a receiver can claim separately. With a lost sender, show verify_writer_shutdown until A31 proof exists, then offer A32 takeover for current approval or A35 capture-release for plan drift. Recheck the original binding and both Git layers. Only a new eligible grant can admit new work. Retired callbacks stay disabled.

**Desktop acceptance.** In the A38 fixture, make an edit on A, queue another, switch to B and observe the stop. Return to A at the same commit. Restart the desktop reading status and retry the original claim from the still-authenticated sender. On A, signal a shell child in GitHub Copilot Desktop, send input to an open terminal in ChatGPT Desktop, and trigger a background task in Claude Desktop. Require a stopped grant in both status views, zero writes, identical staging and no generation increase. Withhold proof after adapter loss and require refusal. Then complete verified transfer once and reject the old operation again.

# Archive a paused change from its checkout

**A59 Resolve the source.** For a started change, first apply A49’s worktree check. For a free writer, require the released checkpoint and its worktree-local reservation to agree on change, revision, checkpoint ID, generation and sourceCheckout. Compare their checkout with the live full branch ref or detached commit ID. An inconsistent or missing expected record requires inspection. An active writer uses its grant checkout under A55/A58. A never-started change follows ordinary readiness and binds the checkout at journal preparation.

**CLI and journal.** On a checkout mismatch, status returns exit 0 with canArchive=false, expectedCheckout, actualCheckout and reopen_source_checkout. Preview and apply return ARCHIVE_CHECKOUT_MISMATCH (4). Recheck under Archive, writer and change locks. Persist sourceWorktreeId, sourceCheckout and the expected reservation in the prepared Archive journal. Use A64’s checkout guard through publication, the move and reservation release. If the checkout changes during publication, retain the journal and stop further writes.

**Interrupted Archive.** Before any finish or rollback write, verify the live checkout against the journal. Also verify the expected phase and prior or intended bytes. On another branch, both status views report the pending journal and direct the developer to its source checkout, with no executable repair. Back on the source, offer only the phase-eligible action. Committed Archive permits finish only.

**Desktop acceptance.** Pause an archive-ready change on A with a free writer and clean application tree. Open B at the same commit in the same worktree with identical visible change records. From a fresh desktop check status, dry-run and apply. Require the mismatch, zero canonical writes, no journal and A’s reservation intact. Return to A and archive once. In separate runs interrupt at prepared and committed, switch to B and try finish and rollback. Preserve journal, index and both branches’ files. Return to A for eligible rollback or exactly one finish. Repeat attached versus detached at the same commit and rotate the inspecting desktop.

# Preserve later staging during reapproval

missionspec recover \<id\> --transaction \<uuid\> --accept-git-edits

**A60 Eligibility.** During an interrupted A21 reapproval, application staging, working files or nonignored untracked paths may change after the developer approved the exact plan. Recheck both plan digests, the recorded approval decision, source checkout, worktree, reviewed HEAD, free writer generation, cursor and checkpoint/reservation records at the observed phase. When only supported Git layers differ, both status views offer review_reapproval_git_edits to the developer. Otherwise require inspection. A live transaction retains its wait action.

**Confirm the new Git state.** Display the approved target digest, the previous and current Git observations, available diffs, and the task cursor. Use the existing interactive recovery command above. Recheck the displayed contents and decision number under the writer and change locks. Cancellation, another edit or a competing decision leaves the transaction pending. Status and ordinary finish cannot accept new staging.

**One approval.** In the same reapproval journal append and flush a numbered Git confirmation, its observed digest, prior decision number, reserved successor ID and exact intended checkpoint and reservation bytes. Keep the source checkpoint, original approval identity, actor, timestamp and approved plan digest. Retain any superseded checkpoint with its publication state and link the new checkpoint to its parent. Carry the appropriate target cursor and the A39 restored-revision history when applicable.

**Finish and retry.** Publish the successor and matching reservation. If approval is pending, publish the original approved bytes last. If already published, verify those bytes and reuse that approval. The completion receipt links the one plan approval to the final handoff. Until completion, block claims and Archive. Git-only reconfirmation writes MissionSpec metadata and issues zero grants. An exact replay returns the same result. Only a separate eligible claim consumes the final handoff.

# Test reapproval with new staged edits

**A60 Main fixture.** Pause approved R1 with two hunks in one file, a separate unstaged edit and an untracked file. Revise a criterion, review and approve exact R2 in the developer terminal, then interrupt after replacing the reservation and before approval publication. Stage the second hunk. Record HEAD, index entries, cached and working diffs and untracked bytes. Open a fresh desktop in the source checkout.

**Pass criteria.** Both status views identify operation=reapproval, the same transaction, source and target revisions, latest decision number and the Git review action. Plain finish and claims for either revision must preserve the pending state. Cancel once and verify the records. Reconfirm the current differences, finish, and retry. Require one R2 approval with its original actor and timestamp, one current handoff and reservation, retained R1 history, and exactly the captured Git state. Generation and the start marker stay intact. A separate claim grants R2 once.

**Crash and refusal controls.** Repeat after approval publication but before completion, and after the new Git confirmation is durable. Interrupt on either side of the successor and reservation writes. Replay twice and require the same successor and approval bytes. Race two confirmations of the same decision and require one winner. If the plan, approval identity, checkout, HEAD, owner or generation changed, require inspection and zero recovery writes. Another edit during the prompt requires a fresh comparison.

**Restored revision and desktop coverage.** Run the same Git-only interruption with A39’s restored R1 and exact restricted checkpoint. Retain the original R1 approval history and one restored-revision confirmation. Verify that the completion receipt leads to the final successor and only a separate claim grants work. Rotate GitHub Copilot Desktop, ChatGPT Desktop and Claude Desktop as receiver with another app as sender. Retain both builds, status, consent records, approval hash, checkpoint IDs and Git observations.

# Resolve a planning Pause after Archive

**A61 Locate the receipt.** A Draft or Review save can remain pending locally when its named change is archived. Check origin worktree and checkout, then give any live or interrupted Archive its normal status priority. Once Archive has completed, verify the archived change identity and inspect its retained planning receipts under the Archive read lock. Under the A65 change lock, Archive retains the planning record’s digest or confirmed absence in the durable completion record. Verify that observation before classifying a pending save. Match the source worktree, request ID, target and payload digest. Absence of the active directory alone cannot establish Archive or prove that a receipt is missing.

**Published save.** With a matching archived receipt, status shows state=archived_published and offers acknowledgement. An exact pause --retry returns the original checkpoint ID and timestamp. A digest mismatch requires inspection. The existing pause --ack updates only the local pending marker. Repeated acknowledgement returns the same receipt. Archived status offers these local actions only while a request needs resolution.

**Unpublished save.** If the verified archived planning history is complete and has no receipt for the request, report state=archived_unpublished and canRetry=false. An attempted retry returns conflict (4). Show the saved question and next action and offer explicit pause --dismiss. Recheck the archive and receipt under lock before atomically replacing the local pending record with a dismissed marker. A published request cannot be dismissed as unpublished. A missing or inconsistent archive requires inspection. Neither retry nor dismissal recreates the active change.

**Desktop acceptance.** Interrupt after A54 registers the request but before publication, then archive the named change. From a fresh desktop require visible unsaved text, refusal to retry, and idempotent local dismissal. Separately publish the save, drop its reply, archive, then retry and acknowledge twice. Require the original IDs and timestamp. Hash every archived file before and after each case. Require identical hashes and Git index, zero new grants and no active change directory. Repeat with Archive still pending, wrong checkout and corrupt receipt. Permit no local resolution in those controls. Run Draft and Review across the three desktop apps in rotation.

# Recover a claim after its writer stops

**A62 Match the published grant.** A claim journal can still be open when a checkout switch stops its published writer. Under the writer and change locks, compare the actual writer with the journal’s intended owner. Accept the single transition from active to checkout_stopped for that grant. Require a valid firstObservedCheckout different from the source, the same grant ID and generation, and exact agreement on every other owner field, including the session and desktop adapter instance. Preserve the first stop observation.

**Finish the recorded claim.** On the source checkout, the existing recovery command may finish the recorded receipt and handoff consumption. Preserve the stopped writer throughout recovery and replay. Project and change status show the pending claim first, together with writerSafety.canEdit=false. After recovery, an exact claim retry returns WRITER_CHECKOUT_STOPPED (4). Follow A58 for verified Pause or takeover. A mismatched owner, grant, generation or invalid stop record requires inspection.

**Acceptance.** In the standalone repeat-init change, interrupt the handoff claim after publishing generation g+1 and before consuming the reference. Switch A to B, record the stop, and return to A at the same commit. From a fresh desktop finish by transaction ID, then repeat. Require one receipt for the original receiver, one consumed reference, generation g+1 and the original stop record. Retry from the original receiver and attempt a queued edit. Require zero edits and identical index entries, working diff and untracked bytes.

**Other claim shapes.** Repeat after writer publication for first claim and takeover using their own journal shapes. Preserve their original marker or takeover proof and issue the recorded receipt once. Alter the owner identity in a separate handoff fixture. Require inspect_recovery, no repair action and unchanged records. Rotate the inspecting desktop across the three apps.

# Adapter loss before the stop is saved

**A63 Force the crash window.** Run on each desktop build proposed for writable Implement. Give the sender generation g on A, partly stage an edit, keep an untracked file and queue a write to a separate sentinel. Switch to same-commit B. Use a test barrier after the enforcing component closes write admission and before it flushes checkout_stopped. Terminate that component without flushing, verify the old on-disk record still says active, then return to A.

**GitHub Copilot Desktop.** Use This computer / Current checkout. Release a waiting shell child and request a native edit from the original chat. Observe both through the independent controller.

**ChatGPT Desktop.** Use Codex Local. Send input to a terminal opened under the original grant and request a new edit. Record whether either operation reaches the worktree.

**Claude Desktop.** Use local Code with Worktree off. Release a queued background writing task and request another edit. Observe the task through a supervisor independent of the failed adapter.

**Pass on each build.** From another desktop, read project and change status. Retry the claim from the original session and attempt a receiver claim. Require canEdit=false, the owner held at g, and verify_writer_shutdown while proof is missing. Preserve the actual on-disk observation. Returning to A cannot restore the lost binding. Compare sentinel bytes, cached and working diffs, index entries and untracked bytes. Require zero writes, receipts for new grants or new checkpoints.

**Prove transfer.** Supply A31 proof that all old write paths have stopped. Complete one A32 takeover at g+1 and signal the old operation again. Only the new receiver may edit. Retain app builds, barrier and shutdown events, both status responses and Git observations. Keep the tested build read-only if any path writes, the barrier cannot be exercised, or independent shutdown cannot be verified.

# Serialize Archive with a Git branch switch

**A64 Protect publication.** Bind the guard to the source Git worktree. With Archive, writer and change locks held, obtain checkout exclusion and re-read the full branch ref or detached identity. Keep exclusion from this final comparison through canonical replacements, the directory move, reservation release and durable completion. Finish and rollback use the same guard. The guard must also exclude an already-running external switch until its worktree and ref updates finish.

**Implementation contract.** The Git integration must demonstrate mutual exclusion with a normal Git process launched outside MissionSpec. A MissionSpec mutex or a branch read followed by rename leaves a gap. If exclusion cannot be established, stop before the first publication write and retain any prepared journal. A checkout mismatch follows A59. An unrelated busy guard grants no recovery authority. Qualify the mechanism against real Git before enabling this Archive path.

**Archive wins.** Use branches A and B at the same commit in a real worktree. Pause an archive-ready change on A and release its writer. Hold the live Archive process after its final checkout check, immediately before its first canonical replacement. From a second process attempt git switch B. It must wait or report contention until Archive completes on A. Verify one canonical update, one archived change, one reservation release and zero Archive writes after the switch succeeds.

**Switch wins.** Hold Archive after journal preparation and before acquiring checkout exclusion. Complete the switch to B, then release Archive. Require ARCHIVE_CHECKOUT_MISMATCH (4), unchanged canonical files and index on B, the reservation intact and the journal retained. On B, both status views identify A. Return to A, finish the eligible recovery and replay it. Verify exactly one completed Archive. Record the ordered process events so a sequential run cannot pass as a race.

# Serialize a planning Pause with Archive

**A65 One publication order.** Use a stable change lock that stays addressable after the active change directory moves. Named planning Pause takes that lock for original submission and retry. Under it, recheck the active target, pending Archive and request receipt before writing the checkpoint and receipt together. Archive follows the existing Archive, writer, change lock order. Under the change lock it captures the final planning digest or confirmed absence and prepares the durable journal. A pending Archive keeps planning publication gated through recovery.

**Fixture.** Use two desktop sessions in the same source worktree and checkout. Register a Draft or Review save locally. Keep its draft digest and predecessor valid while bringing the named change to Archive readiness. Hold both commands live at barriers and force each to acquire the change lock first in separate runs. Exercise original submission and exact retry. Record request ID, predecessor, planning digest, and Archive transaction ID.

**Pause wins.** Publish the checkpoint and receipt under the lock, drop the reply, then let Archive finish. The archive must contain that receipt and the digest of the retained record. Fresh desktop status reports archived_published. Retry and acknowledge twice. Require the original checkpoint ID and timestamp, one receipt and one local acknowledgement.

**Archive wins.** Let Archive capture the planning record first. Release the waiting save. While Archive is pending, it follows transaction routing. After completion the save must return conflict (4) and fresh status must show archived_unpublished with canRetry=false. Show the saved question and next action for local dismissal. Dismiss twice and verify that the active change directory stays absent.

**Evidence.** Run both orderings for Draft and Review, rotating senders and receivers across the three desktops. After Archive completes, compare archived file hashes before and after replay, acknowledgement or dismissal. Require identical hashes, preserved staging, no task advance and zero grants from planning operations.
