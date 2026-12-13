import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import { computeChangeDigests } from './digest.js';
import { faultInjector } from './fault-injection.js';
import { captureGitTwoLayerSnapshot, compareGitTwoLayerSnapshot } from './git-snapshot.js';
import { decodeHandoffRef, encodeHandoffRef } from './handoff-ref.js';
import {
  listTransactionJournals,
  retireTransactionJournal,
  writeTransactionJournal,
} from './journal.js';
import { parseStrictJson } from './json-strict.js';
import { withOrderedLocks } from './locks.js';
import { validateChangeDirectory } from './planner.js';
import {
  assertWriteCompatibility,
  readJsonSync,
  sha256Hex,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from './record-store.js';
import { type ResolvedWorkspace, resolveWorkspace } from './root-resolver.js';
import type {
  ApprovalRecord,
  ImplementCheckpointRecord,
  TransactionJournalRecord,
} from './types.js';
import {
  checkoutIdentityEquals,
  readHandoffsFile,
  readWriterRecord,
  resolveChangeTaskCursor,
  writeHandoffsFile,
} from './writer.js';

export interface CheckpointReconcileOptions {
  cwd: string;
  changeId: string;
  handoffRef: string;
  acceptHeadChange?: boolean;
  dryRun?: boolean;
  prompt: InteractivePromptPort;
}

export interface CheckpointReconcileDryRunResult {
  changeId: string;
  dryRun: true;
  sourceCheckpointId: string;
  savedHead: string | null;
  currentHead: string | null;
  headMoved: boolean;
  indexDriftPaths: string[];
  workingDriftPaths: string[];
  dirtyPaths: string[];
  taskCursor: string | null;
}

export interface CheckpointReconcileApplyResult {
  changeId: string;
  dryRun: false;
  sourceCheckpointId: string;
  targetCheckpointId: string;
  handoffRef: string;
  releasedGeneration: number;
  headSha: string | null;
  previousHead: string | null;
  reason?: 'head_changed' | 'reapproved';
  dirtyPaths: string[];
  taskCursor: string | null;
}

export type CheckpointReconcileResult =
  | CheckpointReconcileDryRunResult
  | CheckpointReconcileApplyResult;

/**
 * Completes an interrupted `reconcile` journal under held `writer -> change -> transaction` locks (A33).
 */
export function completeInterruptedReconcileJournalSync(
  ws: ResolvedWorkspace,
  tx: TransactionJournalRecord,
): CheckpointReconcileApplyResult {
  if (
    tx.operation !== 'reconcile' ||
    !tx.sourceCheckpointId ||
    !tx.targetCheckpointId ||
    !tx.checkpointPayloadBase64 ||
    !tx.checkpointSha256
  ) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Malformed reconcile recovery journal "${tx.transactionId}".`,
    );
  }

  if (!checkoutIdentityEquals(tx.sourceCheckout, ws.sourceCheckout)) {
    throw new MissionSpecError(
      'HANDOFF_CHECKOUT_MISMATCH',
      `Interrupted reconcile transaction "${tx.transactionId}" belongs to checkout ${JSON.stringify(tx.sourceCheckout)}, not ${JSON.stringify(ws.sourceCheckout)}.`,
      {
        data: {
          expectedCheckout: tx.sourceCheckout,
          actualCheckout: ws.sourceCheckout,
        },
      },
    );
  }

  const writer = readWriterRecord(ws);
  if (writer.owner !== null || writer.generation !== tx.expectedGeneration) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Writer state (generation ${writer.generation}, owner: ${writer.owner?.sessionId ?? 'none'}) conflicts with reconcile journal "${tx.transactionId}".`,
    );
  }

  const cpBuf = Buffer.from(tx.checkpointPayloadBase64, 'base64');
  if (sha256Hex(cpBuf) !== tx.checkpointSha256) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Corrupted checkpoint payload digest in reconcile journal "${tx.transactionId}".`,
    );
  }

  const cpText = cpBuf.toString('utf8');
  const cpRecord = parseStrictJson<ImplementCheckpointRecord>(cpText, 'checkpointPayloadBase64');
  const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', tx.changeId);
  const cpPath = path.join(changeDirAbs, 'checkpoint.json');
  const historyCpPath = path.join(
    changeDirAbs,
    'history',
    tx.revision,
    'checkpoints',
    `${tx.targetCheckpointId}.json`,
  );

  writeTextAtomicSync(historyCpPath, cpText);
  writeTextAtomicSync(cpPath, cpText);

  const dirtyPaths = tx.entries.map((e) => e.path).sort();

  const handoffs = readHandoffsFile(ws);
  handoffs.entries[tx.changeId] = {
    checkpointId: tx.targetCheckpointId,
    revision: tx.revision,
    writerGeneration: tx.expectedGeneration,
    savedHead: cpRecord.headSha,
    sourceCheckout: tx.sourceCheckout,
    requiresReapproval: cpRecord.requiresReapproval,
    protectedPaths: dirtyPaths,
    taskPaths: dirtyPaths,
  };
  writeHandoffsFile(ws, handoffs);

  retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, tx.transactionId);

  const handoffRef = encodeHandoffRef({
    checkpointId: tx.targetCheckpointId,
    sourceWorktreeId: ws.sourceWorktreeId!,
    changeId: tx.changeId,
    revision: tx.revision,
    writerGeneration: tx.expectedGeneration,
  });

  return {
    changeId: tx.changeId,
    dryRun: false,
    sourceCheckpointId: tx.sourceCheckpointId,
    targetCheckpointId: tx.targetCheckpointId,
    handoffRef,
    releasedGeneration: tx.expectedGeneration,
    headSha: cpRecord.headSha,
    previousHead: cpRecord.previousHead ?? null,
    ...(cpRecord.reason ? { reason: cpRecord.reason } : {}),
    dirtyPaths,
    taskCursor: cpRecord.taskCursor,
  };
}

function inspectReconcileEligibility(
  ws: ResolvedWorkspace,
  changeId: string,
  decodedRef: ReturnType<typeof decodeHandoffRef>,
): {
  checkpoint: ImplementCheckpointRecord;
  changeDirAbs: string;
  taskCursor: string | null;
} {
  const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
  if (pendingJournals.length > 0) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Worktree has an unfinished ${pendingJournals[0]!.operation} transaction (${pendingJournals[0]!.transactionId}).`,
    );
  }

  const writer = readWriterRecord(ws);
  const handoffs = readHandoffsFile(ws);

  if (writer.owner !== null) {
    throw new MissionSpecError(
      'WRITER_ACTIVE',
      `Cannot reconcile checkpoint for "${changeId}" while writer is active on "${writer.owner.changeId}" (session ${writer.owner.sessionId}).`,
      {
        relatedIds: [writer.owner.changeId, changeId],
        data: {
          owner: writer.owner,
          generation: writer.generation,
        },
      },
    );
  }

  if (decodedRef.changeId !== changeId) {
    throw new MissionSpecError(
      'HANDOFF_CHECKPOINT_MISSING',
      `handoffRef changeId "${decodedRef.changeId}" does not match requested change "${changeId}".`,
      { relatedIds: [changeId, decodedRef.changeId] },
    );
  }

  if (decodedRef.sourceWorktreeId !== ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'HANDOFF_WORKTREE_MISMATCH',
      `Handoff reference belongs to worktree "${decodedRef.sourceWorktreeId}", not current worktree "${ws.sourceWorktreeId}".`,
      {
        relatedIds: [changeId, decodedRef.checkpointId],
        data: {
          expectedWorktreeId: decodedRef.sourceWorktreeId,
          actualWorktreeId: ws.sourceWorktreeId,
        },
      },
    );
  }

  const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
  const cpPath = path.join(changeDirAbs, 'checkpoint.json');
  if (!fs.existsSync(cpPath)) {
    throw new MissionSpecError(
      'HANDOFF_CHECKPOINT_MISSING',
      `No implement checkpoint exists for change "${changeId}".`,
      { path: `.missionspec/changes/${changeId}/checkpoint.json`, relatedIds: [changeId] },
    );
  }

  const checkpoint = readJsonSync<ImplementCheckpointRecord>(
    'checkpoint',
    cpPath,
    `.missionspec/changes/${changeId}/checkpoint.json`,
  );

  if (checkpoint.sourceWorktreeId !== ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'HANDOFF_WORKTREE_MISMATCH',
      `Checkpoint "${checkpoint.checkpointId}" belongs to worktree "${checkpoint.sourceWorktreeId}", not "${ws.sourceWorktreeId}".`,
      {
        relatedIds: [changeId, checkpoint.checkpointId],
        data: {
          expectedWorktreeId: checkpoint.sourceWorktreeId,
          actualWorktreeId: ws.sourceWorktreeId,
        },
      },
    );
  }

  const reservation = handoffs.entries[changeId];
  if (
    !reservation ||
    checkpoint.checkpointId !== decodedRef.checkpointId ||
    reservation.checkpointId !== decodedRef.checkpointId ||
    checkpoint.writerGeneration !== decodedRef.writerGeneration ||
    reservation.writerGeneration !== decodedRef.writerGeneration ||
    checkpoint.revision !== decodedRef.revision
  ) {
    throw new MissionSpecError(
      'HANDOFF_CHECKPOINT_MISSING',
      `Handoff reference "${decodedRef.checkpointId}" is stale or does not match the current released checkpoint for "${changeId}".`,
      { relatedIds: [changeId, decodedRef.checkpointId] },
    );
  }

  if (
    !checkoutIdentityEquals(checkpoint.sourceCheckout, ws.sourceCheckout) ||
    !checkoutIdentityEquals(reservation.sourceCheckout, ws.sourceCheckout)
  ) {
    throw new MissionSpecError(
      'HANDOFF_CHECKOUT_MISMATCH',
      `Checkpoint "${checkpoint.checkpointId}" is bound to checkout ${JSON.stringify(checkpoint.sourceCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
      {
        relatedIds: [changeId, checkpoint.checkpointId],
        data: {
          expectedCheckout: checkpoint.sourceCheckout,
          actualCheckout: ws.sourceCheckout,
        },
      },
    );
  }

  // Unless checkpoint was already captured with requiresReapproval=true (A35/A46), verify current plan matches approved revision (A9, A12)
  if (!checkpoint.requiresReapproval) {
    const approvalPath = path.join(changeDirAbs, 'approval.json');
    const approval = fs.existsSync(approvalPath)
      ? readJsonSync<ApprovalRecord>('approval', approvalPath)
      : null;
    if (!approval) {
      throw new MissionSpecError(
        'APPROVAL_REQUIRED',
        `Change "${changeId}" has not been approved.`,
        { path: `.missionspec/changes/${changeId}/approval.json`, relatedIds: [changeId] },
      );
    }
    const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
    const digests = computeChangeDigests(changeDirAbs);
    if (
      !val.valid ||
      !digests.isCompleteAndValid ||
      digests.revision !== checkpoint.revision ||
      approval.revision !== checkpoint.revision
    ) {
      throw new MissionSpecError(
        'REVISION_MISMATCH',
        `Plan revision changed since checkpoint "${checkpoint.checkpointId}" (approved: ${checkpoint.revision}, current: ${digests.revision ?? digests.draftDigest}). Review and approve the revised plan.`,
        {
          path: `.missionspec/changes/${changeId}/approval.json`,
          relatedIds: [changeId, checkpoint.checkpointId],
        },
      );
    }
  }

  const taskCursor =
    resolveChangeTaskCursor(changeDirAbs, checkpoint.revision) ?? checkpoint.taskCursor;

  return {
    checkpoint,
    changeDirAbs,
    taskCursor,
  };
}

export async function executeCheckpointReconcile(
  options: CheckpointReconcileOptions,
): Promise<CheckpointReconcileResult> {
  const changeId = options.changeId.trim();
  const decodedRef = decodeHandoffRef(options.handoffRef, 'HANDOFF_CHECKPOINT_MISSING');

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  if (options.dryRun) {
    const { checkpoint, taskCursor } = inspectReconcileEligibility(ws, changeId, decodedRef);
    const preSnap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
    const drift = compareGitTwoLayerSnapshot(checkpoint, preSnap);

    if (drift.headMoved && !options.acceptHeadChange) {
      throw new MissionSpecError(
        'HANDOFF_HEAD_DRIFT',
        `Git HEAD moved from ${checkpoint.headSha ?? 'unborn'} to ${preSnap.headSha ?? 'unborn'}. Pass --accept-head-change to reconcile a changed HEAD.`,
        {
          relatedIds: [changeId, checkpoint.checkpointId],
          data: {
            savedHead: checkpoint.headSha,
            currentHead: preSnap.headSha,
          },
        },
      );
    }

    return {
      changeId,
      dryRun: true,
      sourceCheckpointId: checkpoint.checkpointId,
      savedHead: checkpoint.headSha,
      currentHead: preSnap.headSha,
      headMoved: drift.headMoved,
      indexDriftPaths: drift.indexDriftPaths,
      workingDriftPaths: drift.workingDriftPaths,
      dirtyPaths: preSnap.dirtyPaths,
      taskCursor,
    };
  }

  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      'Interactive developer terminal confirmation is required for "missionspec checkpoint reconcile".',
    );
  }
  assertWriteCompatibility(ws);

  const preflight = await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);
      const { checkpoint, changeDirAbs, taskCursor } = inspectReconcileEligibility(
        ws,
        changeId,
        decodedRef,
      );
      const preSnap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
      const drift = compareGitTwoLayerSnapshot(checkpoint, preSnap);

      if (drift.headMoved && !options.acceptHeadChange) {
        throw new MissionSpecError(
          'HANDOFF_HEAD_DRIFT',
          `Git HEAD moved from ${checkpoint.headSha ?? 'unborn'} to ${preSnap.headSha ?? 'unborn'}. Pass --accept-head-change to reconcile a changed HEAD.`,
          {
            relatedIds: [changeId, checkpoint.checkpointId],
            data: {
              savedHead: checkpoint.headSha,
              currentHead: preSnap.headSha,
            },
          },
        );
      }

      return {
        checkpoint,
        changeDirAbs,
        taskCursor,
        preSnap,
        drift,
      };
    },
  );

  // Prompt developer outside locks!
  const confirmed = await options.prompt.confirm(
    `Confirm reconciliation of checkpoint "${preflight.checkpoint.checkpointId}" for change "${changeId}"?`,
  );
  if (!confirmed) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Checkpoint reconciliation cancelled by developer.',
    );
  }

  // Re-acquire locks and re-verify all preconditions after confirmation (A9, A12, A33)
  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);
      const refreshedWs = await resolveWorkspace(options.cwd);
      const { checkpoint, changeDirAbs, taskCursor } = inspectReconcileEligibility(
        refreshedWs,
        changeId,
        decodedRef,
      );

      const postSnap = await captureGitTwoLayerSnapshot(refreshedWs.worktreeRoot);
      const confirmDrift = compareGitTwoLayerSnapshot(preflight.preSnap, postSnap);
      if (confirmDrift.hasAnyDrift) {
        if (confirmDrift.headMoved) {
          throw new MissionSpecError(
            'HANDOFF_HEAD_DRIFT',
            'Git HEAD moved while reconciliation confirmation was open; re-run checkpoint reconcile.',
            {
              relatedIds: [changeId, checkpoint.checkpointId],
              data: {
                savedHead: preflight.preSnap.headSha,
                currentHead: postSnap.headSha,
              },
            },
          );
        }
        if (confirmDrift.indexDriftPaths.length > 0) {
          throw new MissionSpecError(
            'HANDOFF_INDEX_DRIFT',
            `Git index changed while reconciliation confirmation was open (${confirmDrift.indexDriftPaths.join(', ')}).`,
            {
              relatedIds: [changeId, checkpoint.checkpointId],
              data: { paths: confirmDrift.indexDriftPaths },
            },
          );
        }
        throw new MissionSpecError(
          'HANDOFF_WORKTREE_DRIFT',
          `Working-tree files changed while reconciliation confirmation was open (${confirmDrift.workingDriftPaths.join(', ')}).`,
          {
            relatedIds: [changeId, checkpoint.checkpointId],
            data: { paths: confirmDrift.workingDriftPaths },
          },
        );
      }

      const handoffs = readHandoffsFile(refreshedWs);
      const transactionId = crypto.randomUUID();
      const targetCheckpointId = crypto.randomUUID();
      const now = new Date().toISOString();
      const reason: 'head_changed' | 'reapproved' | undefined = preflight.drift.headMoved
        ? 'head_changed'
        : checkpoint.reason;

      const newCheckpoint: ImplementCheckpointRecord = {
        schemaVersion: 1,
        kind: 'implement',
        checkpointId: targetCheckpointId,
        parentCheckpointId: checkpoint.checkpointId,
        changeId,
        revision: checkpoint.revision,
        observedDraftDigest: checkpoint.observedDraftDigest,
        requiresReapproval: checkpoint.requiresReapproval,
        ...(reason ? { reason } : {}),
        sourceWorktreeId: refreshedWs.sourceWorktreeId!,
        sourceCheckout: refreshedWs.sourceCheckout,
        writerGeneration: checkpoint.writerGeneration,
        taskCursor,
        headSha: postSnap.headSha,
        ...(preflight.drift.headMoved ? { previousHead: checkpoint.headSha } : {}),
        indexLayer: postSnap.indexLayer,
        workingLayer: postSnap.workingLayer,
        ...(checkpoint.nextAction ? { nextAction: checkpoint.nextAction } : {}),
        createdAt: now,
      };
      const cpSerialized = `${JSON.stringify(newCheckpoint, null, 2)}\n`;
      const cpBuf = Buffer.from(cpSerialized, 'utf8');

      return await withOrderedLocks(
        refreshedWs.missionSpecGitDir,
        [{ kind: 'transaction', targetId: transactionId }],
        async () => {
          const journal: TransactionJournalRecord = {
            schemaVersion: 1,
            transactionFormatVersion: 1,
            transactionId,
            operation: 'reconcile',
            changeId,
            revision: checkpoint.revision,
            phase: 'prepared',
            sourceWorktreeId: refreshedWs.sourceWorktreeId!,
            sourceCheckout: refreshedWs.sourceCheckout,
            expectedOwner: null,
            expectedGeneration: checkpoint.writerGeneration,
            sourceCheckpointId: checkpoint.checkpointId,
            targetCheckpointId,
            checkpointPayloadBase64: cpBuf.toString('base64'),
            checkpointSha256: sha256Hex(cpBuf),
            entries: postSnap.dirtyPaths.map((p) => ({
              path: p,
              priorHash: null,
              nextHash: postSnap.workingLayer[p]?.sha256 ?? null,
            })),
          };
          writeTransactionJournal(
            refreshedWs.missionSpecGitDir,
            refreshedWs.missionSpecRoot,
            journal,
          );
          await faultInjector.hit('reconcile_after_prepared');

          // Preserve parent and target checkpoints in history
          const oldHistoryCpPath = path.join(
            changeDirAbs,
            'history',
            checkpoint.revision,
            'checkpoints',
            `${checkpoint.checkpointId}.json`,
          );
          if (!fs.existsSync(oldHistoryCpPath)) {
            writeJsonAtomicSync('checkpoint', oldHistoryCpPath, checkpoint);
          }

          const newHistoryCpPath = path.join(
            changeDirAbs,
            'history',
            checkpoint.revision,
            'checkpoints',
            `${targetCheckpointId}.json`,
          );
          writeJsonAtomicSync('checkpoint', newHistoryCpPath, newCheckpoint);
          writeJsonAtomicSync(
            'checkpoint',
            path.join(changeDirAbs, 'checkpoint.json'),
            newCheckpoint,
          );

          journal.phase = 'checkpoint_published';
          writeTransactionJournal(
            refreshedWs.missionSpecGitDir,
            refreshedWs.missionSpecRoot,
            journal,
          );
          await faultInjector.hit('reconcile_after_checkpoint_published');

          handoffs.entries[changeId] = {
            checkpointId: targetCheckpointId,
            revision: checkpoint.revision,
            writerGeneration: checkpoint.writerGeneration,
            savedHead: postSnap.headSha,
            sourceCheckout: refreshedWs.sourceCheckout,
            requiresReapproval: checkpoint.requiresReapproval,
            protectedPaths: postSnap.dirtyPaths,
            taskPaths: postSnap.dirtyPaths,
          };
          writeHandoffsFile(refreshedWs, handoffs);

          journal.phase = 'reservation_replaced';
          writeTransactionJournal(
            refreshedWs.missionSpecGitDir,
            refreshedWs.missionSpecRoot,
            journal,
          );
          await faultInjector.hit('reconcile_after_reservation_replaced');

          retireTransactionJournal(
            refreshedWs.missionSpecGitDir,
            refreshedWs.missionSpecRoot,
            transactionId,
          );

          const handoffRef = encodeHandoffRef({
            checkpointId: targetCheckpointId,
            sourceWorktreeId: refreshedWs.sourceWorktreeId!,
            changeId,
            revision: checkpoint.revision,
            writerGeneration: checkpoint.writerGeneration,
          });

          return {
            changeId,
            dryRun: false,
            sourceCheckpointId: checkpoint.checkpointId,
            targetCheckpointId,
            handoffRef,
            releasedGeneration: checkpoint.writerGeneration,
            headSha: postSnap.headSha,
            previousHead: checkpoint.headSha,
            ...(reason ? { reason } : {}),
            dirtyPaths: postSnap.dirtyPaths,
            taskCursor,
          };
        },
      );
    },
  );
}
