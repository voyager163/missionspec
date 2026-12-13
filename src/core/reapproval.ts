import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import { canonicalizeJsonRfc8785, computeChangeDigests } from './digest.js';
import { faultInjector } from './fault-injection.js';
import { resolveGitUserName, resolveHeadSha } from './git-observer.js';
import {
  listTransactionJournals,
  retireTransactionJournal,
  writeTransactionJournal,
} from './journal.js';
import { withOrderedLocks } from './locks.js';
import { validateChangeDirectory } from './planner.js';
import {
  assertWriteCompatibility,
  readJsonSync,
  sha256File,
  sha256Hex,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from './record-store.js';
import { type ResolvedWorkspace, resolveWorkspace } from './root-resolver.js';
import type {
  ApprovalRecord,
  HandoffReservationEntry,
  HandoffsFile,
  ImplementCheckpointRecord,
  ProgressRecord,
  TasksFile,
  TransactionJournalRecord,
  WriterRecord,
} from './types.js';

export interface ApproveOptions {
  cwd: string;
  id: string;
  revision: string;
  fromCheckpoint?: string;
  acceptHeadChange?: boolean;
  prompt: InteractivePromptPort;
}

export interface ApproveResultData {
  changeId: string;
  revision: string;
  fromRevision?: string;
  approvedAt: string;
  actorLabel: string;
  snapshotPath: string;
  checkpointId?: string;
  handoffRef?: string;
  reapprovalKind?: 'restored_revision';
  transactionId?: string;
  sourceCheckpointId?: string;
  targetCheckpointId?: string;
}

export function encodeHandoffRef(payload: {
  checkpointId: string;
  sourceWorktreeId: string;
  changeId: string;
  revision: string;
  writerGeneration: number;
}): string {
  const canonical = canonicalizeJsonRfc8785({
    schemaVersion: 1,
    checkpointId: payload.checkpointId,
    sourceWorktreeId: payload.sourceWorktreeId,
    changeId: payload.changeId,
    revision: payload.revision,
    writerGeneration: payload.writerGeneration,
  });
  return `msref1.${Buffer.from(canonical, 'utf8').toString('base64url')}`;
}

function computeEligibleTaskCursor(
  tasksFile: TasksFile,
  progress: ProgressRecord | null,
  revision: string,
): string | null {
  const matchesRevision = progress && progress.revision === revision;
  const stateById = new Map<string, string>();
  for (const t of tasksFile.tasks) {
    const entry = matchesRevision ? progress.tasks[t.id] : undefined;
    stateById.set(t.id, entry?.state ?? 'pending');
  }

  for (const t of tasksFile.tasks) {
    if (stateById.get(t.id) === 'in_progress') {
      return t.id;
    }
  }

  for (const t of tasksFile.tasks) {
    if (stateById.get(t.id) === 'pending') {
      const depsDone = t.dependsOn.every((depId) => stateById.get(depId) === 'done');
      if (depsDone) {
        return t.id;
      }
    }
  }

  return null;
}

function snapshotPlanToHistory(changeDirAbs: string, revision: string): string {
  const planSnapshotDir = path.join(changeDirAbs, 'history', revision, 'plan');
  fs.mkdirSync(planSnapshotDir, { recursive: true });

  const requiredFiles = ['change.json', 'proposal.md', 'requirements.json', 'tasks.json'] as const;
  for (const f of requiredFiles) {
    const srcPath = path.join(changeDirAbs, f);
    const dstPath = path.join(planSnapshotDir, f);
    const content = fs.readFileSync(srcPath, 'utf8');
    writeTextAtomicSync(dstPath, content);
  }

  const designSrc = path.join(changeDirAbs, 'design.md');
  const designDst = path.join(planSnapshotDir, 'design.md');
  if (fs.existsSync(designSrc)) {
    const content = fs.readFileSync(designSrc, 'utf8');
    writeTextAtomicSync(designDst, content);
  } else if (fs.existsSync(designDst)) {
    fs.unlinkSync(designDst);
  }

  return planSnapshotDir;
}

function preservePriorRevisionHistory(changeDirAbs: string, fromRevision: string): void {
  const historyRevDir = path.join(changeDirAbs, 'history', fromRevision);
  fs.mkdirSync(historyRevDir, { recursive: true });

  const approvalSrc = path.join(changeDirAbs, 'approval.json');
  const approvalDst = path.join(historyRevDir, 'approval.json');
  if (fs.existsSync(approvalSrc) && !fs.existsSync(approvalDst)) {
    const raw = fs.readFileSync(approvalSrc, 'utf8');
    writeTextAtomicSync(approvalDst, raw);
  }

  const progressSrc = path.join(changeDirAbs, 'progress.json');
  const progressDst = path.join(historyRevDir, 'progress.json');
  if (fs.existsSync(progressSrc)) {
    try {
      const prog = readJsonSync<ProgressRecord>('progress', progressSrc);
      if (prog.revision === fromRevision) {
        const raw = fs.readFileSync(progressSrc, 'utf8');
        writeTextAtomicSync(progressDst, raw);
      }
    } catch {
      // Ignore if unreadable
    }
  }

  const evidenceDir = path.join(changeDirAbs, 'evidence');
  if (fs.existsSync(evidenceDir)) {
    const historyEvidenceDir = path.join(historyRevDir, 'evidence');
    const files = fs
      .readdirSync(evidenceDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json'));
    for (const f of files) {
      const src = path.join(evidenceDir, f.name);
      const dst = path.join(historyEvidenceDir, f.name);
      if (!fs.existsSync(dst)) {
        writeTextAtomicSync(dst, fs.readFileSync(src, 'utf8'));
      }
    }

    const attemptsDir = path.join(evidenceDir, 'attempts');
    if (fs.existsSync(attemptsDir)) {
      const historyAttemptsDir = path.join(historyEvidenceDir, 'attempts');
      const attemptFiles = fs
        .readdirSync(attemptsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.json'));
      for (const f of attemptFiles) {
        const src = path.join(attemptsDir, f.name);
        const dst = path.join(historyAttemptsDir, f.name);
        if (!fs.existsSync(dst)) {
          writeTextAtomicSync(dst, fs.readFileSync(src, 'utf8'));
        }
      }
    }
  }
}

function readWorktreeWriter(ws: ResolvedWorkspace): WriterRecord | null {
  const gitWriterPath = path.join(ws.missionSpecGitDir, 'writer.json');
  if (fs.existsSync(gitWriterPath)) {
    return readJsonSync<WriterRecord>('writer', gitWriterPath);
  }
  const runtimeWriterPath = path.join(ws.missionSpecRoot, '.runtime', 'writer.json');
  if (fs.existsSync(runtimeWriterPath)) {
    return readJsonSync<WriterRecord>('writer', runtimeWriterPath);
  }
  return null;
}

function readWorktreeHandoffs(ws: ResolvedWorkspace): HandoffsFile | null {
  const handoffsPath = path.join(ws.missionSpecGitDir, 'handoffs.json');
  if (!fs.existsSync(handoffsPath)) {
    return null;
  }
  return readJsonSync<HandoffsFile>('handoffs', handoffsPath);
}

function writeWorktreeHandoffs(ws: ResolvedWorkspace, handoffs: HandoffsFile): void {
  const handoffsPath = path.join(ws.missionSpecGitDir, 'handoffs.json');
  writeJsonAtomicSync('handoffs', handoffsPath, handoffs);
}

export async function executeApprove(options: ApproveOptions): Promise<ApproveResultData> {
  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      'Interactive developer terminal confirmation is required for "missionspec approve".',
    );
  }

  const changeId = options.id.trim();
  const requestedRevision = options.revision.trim().toLowerCase();
  const fromCheckpointArg = options.fromCheckpoint?.trim();

  if (!changeId) {
    throw new MissionSpecError('USAGE_ERROR', 'Change <id> is required for "missionspec approve".');
  }
  if (!/^[0-9a-f]{64}$/.test(requestedRevision)) {
    throw new MissionSpecError(
      'REVISION_MISMATCH',
      `Invalid --revision digest "${options.revision}". Expected a 64-character lowercase hex SHA-256 digest.`,
      { relatedIds: [changeId] },
    );
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  const changeDirRel = `.missionspec/changes/${changeId}`;
  const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
  const snapshotRel = `${changeDirRel}/history/${requestedRevision}/plan`;

  // Phase 1: Validate under writer -> change(<id>) locks before prompting
  const preflight = await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);

      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Pending transaction "${pendingJournals[0]!.transactionId}" must be recovered before approving.`,
          { relatedIds: [changeId, pendingJournals[0]!.transactionId] },
        );
      }

      const writer = readWorktreeWriter(ws);
      if (writer && writer.owner !== null) {
        throw new MissionSpecError(
          'WRITER_ACTIVE',
          `Cannot approve change "${changeId}" while writer is active (held by change "${writer.owner.changeId}", session "${writer.owner.sessionId}").`,
          { relatedIds: [changeId, writer.owner.changeId] },
        );
      }

      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      if (!val.valid) {
        const errorItems = val.findings
          .filter((f) => f.severity === 'error')
          .map((f) => ({
            code: f.code,
            message: f.message,
            ...(f.path ? { path: f.path } : {}),
            ...(f.relatedIds ? { relatedIds: f.relatedIds } : {}),
          }));
        throw new MissionSpecError(
          errorItems[0]?.code ?? 'SCHEMA_VALIDATION_FAILED',
          errorItems[0]?.message ?? `Change "${changeId}" failed validation.`,
          {
            path: errorItems[0]?.path,
            relatedIds: errorItems[0]?.relatedIds ?? [changeId],
            exitCode: 1,
            data: val,
            additionalErrors: errorItems.slice(1),
          },
        );
      }

      const tasksPath = path.join(changeDirAbs, 'tasks.json');
      const tasksFile = readJsonSync<TasksFile>('tasks', tasksPath, `${changeDirRel}/tasks.json`);
      if (tasksFile.tasks.length === 0) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Cannot approve change "${changeId}": tasks.json must contain at least one task.`,
          { path: `${changeDirRel}/tasks.json`, relatedIds: [changeId] },
        );
      }

      if (!val.revision || val.revision !== requestedRevision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Plan revision mismatch for "${changeId}": current digest is "${val.revision ?? val.draftDigest}", requested "${requestedRevision}".`,
          { relatedIds: [changeId] },
        );
      }

      // Check A39 idempotent replay if --from-checkpoint was already confirmed
      if (fromCheckpointArg) {
        const existingReapprovalPath = path.join(
          changeDirAbs,
          'history',
          requestedRevision,
          'reapprovals',
          `${fromCheckpointArg}.json`,
        );
        if (fs.existsSync(existingReapprovalPath)) {
          const recorded = readJsonSync<ApprovalRecord>('approval', existingReapprovalPath);
          const targetCpId = recorded.targetCheckpointId;
          const handoffRef =
            targetCpId && ws.sourceWorktreeId
              ? encodeHandoffRef({
                  checkpointId: targetCpId,
                  sourceWorktreeId: ws.sourceWorktreeId,
                  changeId,
                  revision: requestedRevision,
                  writerGeneration: writer?.generation ?? 1,
                })
              : undefined;
          return {
            alreadyCompletedReplay: {
              changeId,
              revision: requestedRevision,
              fromRevision: requestedRevision,
              approvedAt: recorded.approvedAt,
              actorLabel: recorded.actorLabel,
              snapshotPath: snapshotRel,
              ...(targetCpId ? { checkpointId: targetCpId } : {}),
              ...(handoffRef ? { handoffRef } : {}),
              reapprovalKind: 'restored_revision' as const,
              ...(recorded.transactionId ? { transactionId: recorded.transactionId } : {}),
              ...(recorded.sourceCheckpointId
                ? { sourceCheckpointId: recorded.sourceCheckpointId }
                : {}),
              ...(targetCpId ? { targetCheckpointId: targetCpId } : {}),
            } satisfies ApproveResultData,
          };
        }
      }

      const approvalPath = path.join(changeDirAbs, 'approval.json');
      const existingApproval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath, `${changeDirRel}/approval.json`)
        : null;

      const cpPath = path.join(changeDirAbs, 'checkpoint.json');
      const existingCheckpoint = fs.existsSync(cpPath)
        ? readJsonSync<ImplementCheckpointRecord>(
            'checkpoint',
            cpPath,
            `${changeDirRel}/checkpoint.json`,
          )
        : null;

      const handoffs = readWorktreeHandoffs(ws);
      const reservation = handoffs?.entries[changeId] ?? null;

      if (fromCheckpointArg) {
        if (!existingCheckpoint || existingCheckpoint.checkpointId !== fromCheckpointArg) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Checkpoint "${fromCheckpointArg}" does not match current checkpoint for change "${changeId}".`,
            { path: `${changeDirRel}/checkpoint.json`, relatedIds: [changeId, fromCheckpointArg] },
          );
        }
        if (!reservation || reservation.checkpointId !== fromCheckpointArg) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Checkpoint "${fromCheckpointArg}" does not match worktree handoff reservation for "${changeId}".`,
            { relatedIds: [changeId, fromCheckpointArg] },
          );
        }
      } else if (existingCheckpoint) {
        if (reservation && reservation.checkpointId !== existingCheckpoint.checkpointId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Inconsistent checkpoint "${existingCheckpoint.checkpointId}" and reservation "${reservation.checkpointId}" for "${changeId}".`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId, reservation.checkpointId] },
          );
        }
        // A39: Restored identical revision R1 with restricted checkpoint requires explicit --from-checkpoint <C>
        const priorRev = existingApproval?.revision ?? existingCheckpoint.revision;
        if (priorRev === requestedRevision && existingCheckpoint.requiresReapproval) {
          throw new MissionSpecError(
            'APPROVAL_REQUIRED',
            `Change "${changeId}" at restored revision ${requestedRevision} has a restricted checkpoint ${existingCheckpoint.checkpointId}. Pass --from-checkpoint ${existingCheckpoint.checkpointId} to confirm.`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId] },
          );
        }
      }

      if (existingCheckpoint) {
        if (
          ws.sourceWorktreeId &&
          existingCheckpoint.sourceWorktreeId !== ws.sourceWorktreeId
        ) {
          throw new MissionSpecError(
            'HANDOFF_WORKTREE_MISMATCH',
            `Checkpoint "${existingCheckpoint.checkpointId}" belongs to worktree "${existingCheckpoint.sourceWorktreeId}", current worktree is "${ws.sourceWorktreeId}".`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId] },
          );
        }
        if (
          JSON.stringify(existingCheckpoint.sourceCheckout) !==
          JSON.stringify(ws.sourceCheckout)
        ) {
          throw new MissionSpecError(
            'HANDOFF_CHECKOUT_MISMATCH',
            `Checkpoint "${existingCheckpoint.checkpointId}" was captured on a different checkout.`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId] },
          );
        }
        const currentHead = await resolveHeadSha(ws.worktreeRoot);
        if (existingCheckpoint.headSha !== currentHead && !options.acceptHeadChange) {
          throw new MissionSpecError(
            'HANDOFF_HEAD_DRIFT',
            `HEAD moved from "${existingCheckpoint.headSha ?? 'unborn'}" to "${currentHead ?? 'unborn'}" since checkpoint "${existingCheckpoint.checkpointId}". Pass --accept-head-change to confirm.`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId] },
          );
        }
      }

      return {
        alreadyCompletedReplay: null,
        existingCheckpointId: existingCheckpoint?.checkpointId ?? null,
      };
    },
  );

  if (preflight.alreadyCompletedReplay) {
    return preflight.alreadyCompletedReplay;
  }

  // Phase 2: Prompt developer outside locks
  const promptMessage = preflight.existingCheckpointId
    ? `Approve change "${changeId}" at revision ${requestedRevision} from checkpoint ${preflight.existingCheckpointId}?`
    : `Approve change "${changeId}" at revision ${requestedRevision}?`;
  const confirmed = await options.prompt.confirm(promptMessage);
  if (!confirmed) {
    throw new MissionSpecError(
      'APPROVAL_REQUIRED',
      `Approval for change "${changeId}" at revision ${requestedRevision} was not confirmed.`,
      { relatedIds: [changeId] },
    );
  }

  // Phase 3: Re-acquire writer -> change(<id>) -> transaction(<txId>) and re-verify
  const txId = crypto.randomUUID();
  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [
      { kind: 'writer' },
      { kind: 'change', targetId: changeId },
      { kind: 'transaction', targetId: txId },
    ],
    async () => {
      assertWriteCompatibility(ws);

      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Pending transaction "${pendingJournals[0]!.transactionId}" must be recovered before approving.`,
          { relatedIds: [changeId, pendingJournals[0]!.transactionId] },
        );
      }

      const writer = readWorktreeWriter(ws);
      if (writer && writer.owner !== null) {
        throw new MissionSpecError(
          'WRITER_ACTIVE',
          `Cannot approve change "${changeId}" while writer is active.`,
          { relatedIds: [changeId, writer.owner.changeId] },
        );
      }

      const valAfter = validateChangeDirectory(ws.missionSpecRoot, changeId);
      const digestsAfter = computeChangeDigests(changeDirAbs);
      if (
        !valAfter.valid ||
        !digestsAfter.isCompleteAndValid ||
        digestsAfter.revision !== requestedRevision
      ) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Plan files for "${changeId}" changed while waiting for confirmation (expected ${requestedRevision}, found ${digestsAfter.revision ?? digestsAfter.draftDigest}).`,
          { relatedIds: [changeId] },
        );
      }

      const tasksPath = path.join(changeDirAbs, 'tasks.json');
      const tasksFile = readJsonSync<TasksFile>('tasks', tasksPath, `${changeDirRel}/tasks.json`);
      if (tasksFile.tasks.length === 0) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Cannot approve change "${changeId}" with zero tasks.`,
          { path: `${changeDirRel}/tasks.json`, relatedIds: [changeId] },
        );
      }

      const approvalPath = path.join(changeDirAbs, 'approval.json');
      const existingApproval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath, `${changeDirRel}/approval.json`)
        : null;

      const progressPath = path.join(changeDirAbs, 'progress.json');
      const existingProgress = fs.existsSync(progressPath)
        ? readJsonSync<ProgressRecord>('progress', progressPath, `${changeDirRel}/progress.json`)
        : null;

      const cpPath = path.join(changeDirAbs, 'checkpoint.json');
      const existingCheckpoint = fs.existsSync(cpPath)
        ? readJsonSync<ImplementCheckpointRecord>(
            'checkpoint',
            cpPath,
            `${changeDirRel}/checkpoint.json`,
          )
        : null;

      const handoffs = readWorktreeHandoffs(ws);
      const reservation = handoffs?.entries[changeId] ?? null;

      if (fromCheckpointArg) {
        if (!existingCheckpoint || existingCheckpoint.checkpointId !== fromCheckpointArg) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Checkpoint "${fromCheckpointArg}" changed while waiting for confirmation.`,
            { relatedIds: [changeId, fromCheckpointArg] },
          );
        }
        if (!reservation || reservation.checkpointId !== fromCheckpointArg) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Worktree reservation for "${fromCheckpointArg}" changed while waiting for confirmation.`,
            { relatedIds: [changeId, fromCheckpointArg] },
          );
        }
      } else if (existingCheckpoint) {
        if (reservation && reservation.checkpointId !== existingCheckpoint.checkpointId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Inconsistent checkpoint "${existingCheckpoint.checkpointId}" and reservation "${reservation.checkpointId}".`,
            { relatedIds: [changeId] },
          );
        }
        const priorRev = existingApproval?.revision ?? existingCheckpoint.revision;
        if (priorRev === requestedRevision && existingCheckpoint.requiresReapproval) {
          throw new MissionSpecError(
            'APPROVAL_REQUIRED',
            `Restored revision "${requestedRevision}" requires --from-checkpoint ${existingCheckpoint.checkpointId}.`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId] },
          );
        }
      }

      const approvedAt = new Date().toISOString();
      const actorLabel = await resolveGitUserName(ws.worktreeRoot);

      // Snapshot plan files into history/<revision>/plan/
      snapshotPlanToHistory(changeDirAbs, requestedRevision);

      // Preserve prior approval, progress, and evidence in history/<fromRevision>/ if present
      if (existingApproval) {
        preservePriorRevisionHistory(changeDirAbs, existingApproval.revision);
      } else if (existingCheckpoint) {
        preservePriorRevisionHistory(changeDirAbs, existingCheckpoint.revision);
      }

      // Reapproval of a paused/started change with checkpoint (A16, A21, A39, A45)
      if (existingCheckpoint) {
        const currentHead = await resolveHeadSha(ws.worktreeRoot);
        if (existingCheckpoint.headSha !== currentHead && !options.acceptHeadChange) {
          throw new MissionSpecError(
            'HANDOFF_HEAD_DRIFT',
            `HEAD moved from "${existingCheckpoint.headSha ?? 'unborn'}" to "${currentHead ?? 'unborn'}" since checkpoint "${existingCheckpoint.checkpointId}".`,
            { relatedIds: [changeId, existingCheckpoint.checkpointId] },
          );
        }

        const fromRevision = existingApproval?.revision ?? existingCheckpoint.revision;
        const isRestoredRevision = fromRevision === requestedRevision;
        const sourceCheckpointId = existingCheckpoint.checkpointId;
        const targetCheckpointId = crypto.randomUUID();

        // Archive superseded checkpoint into history/<fromRevision>/checkpoints/<sourceCheckpointId>.json
        const oldCpHistoryPath = path.join(
          changeDirAbs,
          'history',
          fromRevision,
          'checkpoints',
          `${sourceCheckpointId}.json`,
        );
        writeJsonAtomicSync('checkpoint', oldCpHistoryPath, existingCheckpoint);

        let nextProgress: ProgressRecord;
        if (isRestoredRevision) {
          // A39: Preserve existing R1 progress and task states
          nextProgress = existingProgress ?? {
            schemaVersion: 1,
            changeId,
            revision: requestedRevision,
            tasks: {},
          };
        } else {
          // A16: Revised plan R1 -> R2 preserves implementationStarted and resets tasks to pending ({})
          nextProgress = {
            schemaVersion: 1,
            changeId,
            revision: requestedRevision,
            ...(existingProgress?.implementationStarted
              ? { implementationStarted: existingProgress.implementationStarted }
              : {}),
            tasks: {},
          };
        }

        const nextTaskCursor = computeEligibleTaskCursor(
          tasksFile,
          nextProgress,
          requestedRevision,
        );
        const headChanged = currentHead !== existingCheckpoint.headSha;

        const nextCheckpoint: ImplementCheckpointRecord = {
          schemaVersion: 1,
          kind: 'implement',
          checkpointId: targetCheckpointId,
          parentCheckpointId: sourceCheckpointId,
          changeId,
          revision: requestedRevision,
          observedDraftDigest: requestedRevision,
          requiresReapproval: false,
          reason: 'reapproved',
          sourceWorktreeId: existingCheckpoint.sourceWorktreeId,
          sourceCheckout: existingCheckpoint.sourceCheckout,
          writerGeneration: existingCheckpoint.writerGeneration,
          taskCursor: nextTaskCursor,
          headSha: currentHead,
          ...(headChanged ? { previousHead: existingCheckpoint.headSha } : {}),
          indexLayer: existingCheckpoint.indexLayer,
          workingLayer: existingCheckpoint.workingLayer,
          ...(existingCheckpoint.nextAction ? { nextAction: existingCheckpoint.nextAction } : {}),
          createdAt: approvedAt,
        };

        const cpSerialized = `${JSON.stringify(nextCheckpoint, null, 2)}\n`;
        const cpSha256 = sha256Hex(Buffer.from(cpSerialized, 'utf8'));
        const cpBase64 = Buffer.from(cpSerialized, 'utf8').toString('base64');

        const nextApproval: ApprovalRecord = {
          schemaVersion: 1,
          changeId,
          revision: requestedRevision,
          approvedAt,
          actorLabel,
          ...(isRestoredRevision
            ? {
                reapprovalKind: 'restored_revision',
                transactionId: txId,
                sourceCheckpointId,
                targetCheckpointId,
              }
            : {}),
        };
        const approvalSerialized = `${JSON.stringify(nextApproval, null, 2)}\n`;
        const approvalNextHash = sha256Hex(Buffer.from(approvalSerialized, 'utf8'));

        const priorCpHash = fs.existsSync(cpPath) ? sha256File(cpPath) : null;
        const priorApprovalHash = fs.existsSync(approvalPath) ? sha256File(approvalPath) : null;

        const journal: TransactionJournalRecord = {
          schemaVersion: 1,
          transactionFormatVersion: 1,
          transactionId: txId,
          operation: 'reapproval',
          ...(isRestoredRevision ? { reapprovalKind: 'restored_revision' } : {}),
          changeId,
          fromRevision,
          revision: requestedRevision,
          phase: 'prepared',
          sourceWorktreeId: ws.sourceWorktreeId ?? existingCheckpoint.sourceWorktreeId,
          sourceCheckout: ws.sourceCheckout,
          expectedOwner: null,
          expectedGeneration: writer?.generation ?? existingCheckpoint.writerGeneration,
          sourceCheckpointId,
          targetCheckpointId,
          checkpointPayloadBase64: cpBase64,
          checkpointSha256: cpSha256,
          observedDraftDigest: requestedRevision,
          requiresReapproval: false,
          entries: [
            {
              path: `${changeDirRel}/checkpoint.json`,
              priorHash: priorCpHash,
              nextHash: cpSha256,
            },
            {
              path: `${changeDirRel}/approval.json`,
              priorHash: priorApprovalHash,
              nextHash: approvalNextHash,
            },
          ],
        };

        // 1. Write prepared journal
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);

        // 2. Write progress.json and successor checkpoint.json
        writeJsonAtomicSync('progress', progressPath, nextProgress);
        writeJsonAtomicSync('checkpoint', cpPath, nextCheckpoint);
        journal.phase = 'checkpoint_published';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);

        // 3. Replace local handoffs.json reservation
        const nextReservation: HandoffReservationEntry = {
          checkpointId: targetCheckpointId,
          revision: requestedRevision,
          writerGeneration: existingCheckpoint.writerGeneration,
          savedHead: currentHead,
          sourceCheckout: existingCheckpoint.sourceCheckout,
          requiresReapproval: false,
          protectedPaths:
            reservation?.protectedPaths ??
            Object.keys({
              ...existingCheckpoint.indexLayer,
              ...existingCheckpoint.workingLayer,
            }).sort(),
          taskPaths: reservation?.taskPaths ?? [],
        };
        const updatedHandoffs: HandoffsFile = {
          schemaVersion: 1,
          sourceWorktreeId:
            handoffs?.sourceWorktreeId ??
            ws.sourceWorktreeId ??
            existingCheckpoint.sourceWorktreeId,
          entries: {
            ...(handoffs?.entries ?? {}),
            [changeId]: nextReservation,
          },
        };
        writeWorktreeHandoffs(ws, updatedHandoffs);
        journal.phase = 'reservation_replaced';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);

        await faultInjector.hit('reapproval_after_reservation_replaced');

        // 4. For A39 restored revision, record history/<R1>/reapprovals/<C>.json
        if (isRestoredRevision) {
          const reapprovalRecordPath = path.join(
            changeDirAbs,
            'history',
            requestedRevision,
            'reapprovals',
            `${sourceCheckpointId}.json`,
          );
          writeJsonAtomicSync('approval', reapprovalRecordPath, nextApproval);
        }

        // 5. Publish approval.json last
        writeJsonAtomicSync('approval', approvalPath, nextApproval);
        journal.phase = 'approval_published';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);

        await faultInjector.hit('reapproval_after_approval_published');

        // 6. Retire journal
        retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, txId);

        const handoffRef = encodeHandoffRef({
          checkpointId: targetCheckpointId,
          sourceWorktreeId: nextCheckpoint.sourceWorktreeId,
          changeId,
          revision: requestedRevision,
          writerGeneration: nextCheckpoint.writerGeneration,
        });

        return {
          changeId,
          revision: requestedRevision,
          fromRevision,
          approvedAt,
          actorLabel,
          snapshotPath: snapshotRel,
          checkpointId: targetCheckpointId,
          handoffRef,
          ...(isRestoredRevision ? { reapprovalKind: 'restored_revision' as const } : {}),
          transactionId: txId,
          sourceCheckpointId,
          targetCheckpointId,
        };
      }

      // Ordinary approval (or reapproval without a checkpoint)
      if (existingProgress && existingApproval && existingApproval.revision !== requestedRevision) {
        const resetProgress: ProgressRecord = {
          schemaVersion: 1,
          changeId,
          revision: requestedRevision,
          ...(existingProgress.implementationStarted
            ? { implementationStarted: existingProgress.implementationStarted }
            : {}),
          tasks: {},
        };
        writeJsonAtomicSync('progress', progressPath, resetProgress);
      }

      const approvalRecord: ApprovalRecord = {
        schemaVersion: 1,
        changeId,
        revision: requestedRevision,
        approvedAt,
        actorLabel,
      };
      writeJsonAtomicSync('approval', approvalPath, approvalRecord);

      return {
        changeId,
        revision: requestedRevision,
        ...(existingApproval ? { fromRevision: existingApproval.revision } : {}),
        approvedAt,
        actorLabel,
        snapshotPath: snapshotRel,
      };
    },
  );
}
