# MissionSpec v1 Acceptance Matrix

This matrix maps all 65 acceptance scenarios (`A1`–`A65`), all 12 directed cross-client handoff runs (`H1`–`H12`), all 5 golden fixture suites (`GF1`–`GF5`), both end-to-end journeys (`E2E-1`, `E2E-2`), and desktop spec lookup (`DL-1`) from `docs/design/missionspec-v1-technical-design-v0.32.md` to delivery phases, tasks, and verification modes.

- **Automated:** Executed automatically in CI via Vitest unit, golden, integration, fault-injection, and multi-process barrier suites.
- **Automated (Sim) + Manual (Live Client):** All CLI state transitions, file/Git layer invariants, lock/journal crash points, and adapter hook protocols are automated in CI; live desktop/CLI UI runs are executed and recorded via `docs/qualification-runbook.md` and verified by `scripts/verify-qualification-bundle.mjs`.

| ID | Scenario Summary | Design Section (Line) | Phase | Task ID | Verification Mode |
|---|---|---|---|---|---|
| **GF1** | Revision digest invariant under JSON key reordering and CRLF/LF line endings | Machine-readable outputs and design checks (L245) | Phase 2 | `P2-T1` | Automated |
| **GF2** | Revision digest changes on criterion, check `argv`, `removedCriteria`, or dependency edit | Machine-readable outputs and design checks (L245) | Phase 2 | `P2-T1` | Automated |
| **GF3** | Writing only `progress.json`, `approval.json`, `discovery.md`, or `checkpoint.json` preserves approval | Machine-readable outputs and design checks (L245) | Phase 2 | `P2-T1`, `P2-T3` | Automated |
| **GF4** | Metadata-only `.missionspec/` commit keeps evidence fresh; application tree edit marks evidence stale | Approval, progress and verification records (L182, L245) | Phase 3 | `P3-T3` | Automated |
| **GF5** | Archive fault injection after each write (`finish` and eligible `rollback` vs third-party edit) | Machine-readable outputs and design checks (L245, L316) | Phase 3 | `P3-T4` | Automated |
| **E2E-1** | First v1 end-to-end test: MissionSpec setup (`repeat-init`) | First v1 end-to-end test: MissionSpec setup (L324–351) | Phase 3 / 4 | `P3-T5`, `P4-T5` | Automated (Sim) + Manual (6 Clients) |
| **E2E-2** | Second end-to-end test: Existing repository (`list notes` / `count notes`) | Second end-to-end test: an existing repository (L640–655) | Phase 3 / 4 | `P3-T5`, `P4-T5` | Automated (Sim) + Manual (6 Clients) |
| **DL-1** | Desktop spec lookup before and after Archive via `MISSIONSPEC.md` | Finding specs from desktop chats (L352–369) | Phase 1 / 4 | `P1-T4`, `P4-T5` | Automated (Sim) + Manual (3 Desktops) |
| **A1** | Writer fencing (`WRITER_ACTIVE`, `WRITER_STALE`, Pause/Resume generation increment, killed writer takeover) | Discovery permission boundary and acceptance (L578) | Phase 3 | `P3-T1` | Automated |
| **A2** | Durable `journeyRefs` links across Archive, rename, retirement, and standalone unchecked mode | Reviewed checks and durable journey links (L547, L580) | Phase 1 / 3 | `P1-T1`, `P3-T3` | Automated |
| **A3** | Ordered check attempts (attempt 2 fails before attempt 1 passes; timeout/unavailable; no silent fallback) | Attempt order and evidence receipts (L562, L582) | Phase 3 | `P3-T3` | Automated |
| **A4** | Approval boundary & read-only `diagnose` preserving dirty worktree | Discovery permission boundary and acceptance (L574, L584) | Phase 2 / 3 | `P2-T2`, `P3-T3` | Automated |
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
| **A42** | Draft prioritizes the first developer outcome (`proposal.md` structure & Task Breakdown slice) | Developer outcomes, examples and security rules (L1237–1240) | Phase 2 | `P2-T5` | Automated |
| **A43** | Discovery and Review resolve ambiguity by worked example (staged vs unstaged hunk example) | Developer outcomes, examples and security rules (L1241–1242) | Phase 2 | `P2-T5` | Automated |
| **A44** | Draft links security criteria to versioned rules (Review flags moving `"latest"` links) | Developer outcomes, examples and security rules (L1243–1246) | Phase 2 | `P2-T5` | Automated |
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
