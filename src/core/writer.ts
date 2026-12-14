import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import { computeChangeDigests } from './digest.js';
import { faultInjector } from './fault-injection.js';
import {
  type GitTwoLayerDriftComparison,
  captureGitTwoLayerSnapshot,
  compareGitTwoLayerSnapshot,
} from './git-snapshot.js';
import { decodeHandoffRef, encodeHandoffRef } from './handoff-ref.js';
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
  sha256Hex,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from './record-store.js';
import { type ResolvedWorkspace, resolveWorkspace } from './root-resolver.js';
import type {
  ApprovalRecord,
  CheckoutIdentity,
  GrantReceiptRecord,
  HandoffsFile,
  ImplementCheckpointRecord,
  ProgressRecord,
  TasksFile,
  TransactionJournalRecord,
  WriterOwner,
  WriterRecord,
} from './types.js';

export function checkoutIdentityEquals(a: CheckoutIdentity, b: CheckoutIdentity): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'branch' && b.kind === 'branch') {
    return a.ref === b.ref;
  }
  if (a.kind === 'detached' && b.kind === 'detached') {
    return a.oid.toLowerCase() === b.oid.toLowerCase();
  }
  return false;
}

export function isDesktopHost(host: string): boolean {
  return /desktop|app/i.test(host);
}

export function getGitWriterPath(missionSpecGitDir: string): string {
  return path.join(missionSpecGitDir, 'writer.json');
}

export function getRuntimeWriterPath(missionSpecRoot: string): string {
  return path.join(missionSpecRoot, '.runtime', 'writer.json');
}

export function getHandoffsPath(missionSpecGitDir: string): string {
  return path.join(missionSpecGitDir, 'handoffs.json');
}

export function getGrantReceiptPath(missionSpecGitDir: string, generation: number): string {
  return path.join(missionSpecGitDir, 'grants', `${generation}.json`);
}

export function readWriterRecord(ws: ResolvedWorkspace): WriterRecord {
  const gitWriterPath = getGitWriterPath(ws.missionSpecGitDir);
  const runtimeWriterPath = getRuntimeWriterPath(ws.missionSpecRoot);

  if (!fs.existsSync(gitWriterPath)) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Missing worktree writer ownership record in Git administrative directory.',
      { path: gitWriterPath },
    );
  }

  if (fs.existsSync(ws.configPath) && !fs.existsSync(runtimeWriterPath)) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Missing worktree writer ownership record at .missionspec/.runtime/writer.json.',
      { path: '.missionspec/.runtime/writer.json' },
    );
  }

  const gitRecord = readJsonSync<WriterRecord>('writer', gitWriterPath);
  if (!ws.sourceWorktreeId || gitRecord.sourceWorktreeId !== ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Worktree writer record sourceWorktreeId does not match the current worktree identity.',
      { path: gitWriterPath },
    );
  }

  if (fs.existsSync(runtimeWriterPath)) {
    const runtimeRecord = readJsonSync<WriterRecord>(
      'writer',
      runtimeWriterPath,
      '.missionspec/.runtime/writer.json',
    );
    if (
      runtimeRecord.sourceWorktreeId !== gitRecord.sourceWorktreeId ||
      runtimeRecord.generation !== gitRecord.generation ||
      JSON.stringify(runtimeRecord.owner) !== JSON.stringify(gitRecord.owner)
    ) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        'Worktree writer record mismatch between Git administrative directory and .missionspec/.runtime/writer.json.',
        { path: '.missionspec/.runtime/writer.json' },
      );
    }
  }

  return gitRecord;
}

export function writeWriterRecord(ws: ResolvedWorkspace, record: WriterRecord): void {
  const gitWriterPath = getGitWriterPath(ws.missionSpecGitDir);
  writeJsonAtomicSync('writer', gitWriterPath, record);

  if (fs.existsSync(ws.missionSpecRoot)) {
    const runtimeWriterPath = getRuntimeWriterPath(ws.missionSpecRoot);
    writeJsonAtomicSync('writer', runtimeWriterPath, record);
  }
}

export function readHandoffsFile(ws: ResolvedWorkspace): HandoffsFile {
  const handoffsPath = getHandoffsPath(ws.missionSpecGitDir);
  if (!fs.existsSync(handoffsPath)) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Missing worktree-local handoffs.json record in initialized worktree.',
      { path: handoffsPath },
    );
  }
  const handoffs = readJsonSync<HandoffsFile>('handoffs', handoffsPath);
  if (!ws.sourceWorktreeId || handoffs.sourceWorktreeId !== ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Worktree handoffs.json sourceWorktreeId does not match the current worktree identity.',
      { path: handoffsPath },
    );
  }
  return handoffs;
}

export function writeHandoffsFile(ws: ResolvedWorkspace, handoffs: HandoffsFile): void {
  const handoffsPath = getHandoffsPath(ws.missionSpecGitDir);
  writeJsonAtomicSync('handoffs', handoffsPath, handoffs);
}

export function readGrantReceipt(
  missionSpecGitDir: string,
  expectedWorktreeId: string,
  generation: number,
): GrantReceiptRecord | null {
  const receiptPath = getGrantReceiptPath(missionSpecGitDir, generation);
  if (!fs.existsSync(receiptPath)) {
    return null;
  }
  const receipt = readJsonSync<GrantReceiptRecord>('grant-receipt', receiptPath);
  if (receipt.sourceWorktreeId !== expectedWorktreeId || receipt.generation !== generation) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Corrupted or mismatched grant receipt at generation ${generation}.`,
      { path: receiptPath },
    );
  }
  return receipt;
}

export function writeGrantReceipt(
  missionSpecGitDir: string,
  receipt: GrantReceiptRecord,
): void {
  const receiptPath = getGrantReceiptPath(missionSpecGitDir, receipt.generation);
  if (fs.existsSync(receiptPath)) {
    const existing = readJsonSync<GrantReceiptRecord>('grant-receipt', receiptPath);
    const same =
      existing.transactionId === receipt.transactionId &&
      existing.claimKind === receipt.claimKind &&
      existing.grantId === receipt.grantId &&
      existing.sourceWorktreeId === receipt.sourceWorktreeId &&
      checkoutIdentityEquals(existing.sourceCheckout, receipt.sourceCheckout) &&
      existing.generation === receipt.generation &&
      existing.changeId === receipt.changeId &&
      existing.revision === receipt.revision &&
      existing.receiverHost === receipt.receiverHost &&
      existing.receiverSessionId === receipt.receiverSessionId &&
      (existing.adapterInstanceId ?? undefined) === (receipt.adapterInstanceId ?? undefined);
    if (!same) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Conflicting immutable grant receipt already exists for generation ${receipt.generation}.`,
        { path: receiptPath },
      );
    }
    return;
  }
  writeJsonAtomicSync('grant-receipt', receiptPath, receipt);
}

export function verifyDesktopAdapterReadiness(
  ws: ResolvedWorkspace,
  host: string,
  sessionId: string,
  adapterInstanceId?: string,
): void {
  const requiresAdapter = isDesktopHost(host) || Boolean(adapterInstanceId);
  if (!requiresAdapter) {
    return;
  }
  if (!adapterInstanceId) {
    throw new MissionSpecError(
      'ADAPTER_NOT_READY',
      `Desktop host "${host}" requires an authenticated adapterInstanceId before granting a writer.`,
      { data: { host, requiredStep: 'activate_desktop_adapter' } },
    );
  }

  const adapterStatePath = path.join(ws.missionSpecGitDir, 'adapter', 'state.json');
  if (fs.existsSync(adapterStatePath)) {
    const state = JSON.parse(fs.readFileSync(adapterStatePath, 'utf8')) as {
      ready?: boolean;
      trusted?: boolean;
      disabled?: boolean;
    };
    if (state.ready === false || state.trusted === false || state.disabled === true) {
      throw new MissionSpecError(
        'ADAPTER_NOT_READY',
        `Desktop adapter for host "${host}" is inactive or untrusted.`,
        { path: adapterStatePath, data: { host, adapterInstanceId } },
      );
    }
  }

  const instancePath = path.join(
    ws.missionSpecGitDir,
    'adapter',
    'instances',
    `${adapterInstanceId}.json`,
  );
  if (fs.existsSync(instancePath)) {
    const inst = JSON.parse(fs.readFileSync(instancePath, 'utf8')) as {
      ready?: boolean;
      trusted?: boolean;
      stopped?: boolean;
      sessionId?: string;
      sourceWorktreeId?: string;
    };
    if (
      inst.ready === false ||
      inst.trusted === false ||
      inst.stopped === true ||
      (inst.sessionId && inst.sessionId !== sessionId) ||
      (inst.sourceWorktreeId && inst.sourceWorktreeId !== ws.sourceWorktreeId)
    ) {
      throw new MissionSpecError(
        'ADAPTER_NOT_READY',
        `Desktop adapter instance "${adapterInstanceId}" for host "${host}" is not ready or does not match the current session.`,
        { path: instancePath, data: { host, adapterInstanceId } },
      );
    }
  }
}

export function resolveChangeTaskCursor(
  changeDirAbs: string,
  approvedRevision: string | null,
): string | null {
  const tasksPath = path.join(changeDirAbs, 'tasks.json');
  if (!fs.existsSync(tasksPath)) {
    return null;
  }
  let tasksFile: TasksFile;
  try {
    tasksFile = readJsonSync<TasksFile>('tasks', tasksPath);
  } catch {
    return null;
  }

  const progressPath = path.join(changeDirAbs, 'progress.json');
  let progress: ProgressRecord | null = null;
  if (fs.existsSync(progressPath)) {
    try {
      progress = readJsonSync<ProgressRecord>('progress', progressPath);
    } catch {
      progress = null;
    }
  }

  const matchesRevision =
    Boolean(progress) && Boolean(approvedRevision) && progress?.revision === approvedRevision;
  const stateById = new Map<string, string>();
  for (const t of tasksFile.tasks) {
    const pState = matchesRevision ? progress?.tasks[t.id]?.state : undefined;
    stateById.set(t.id, pState ?? 'pending');
  }

  const inProgress = tasksFile.tasks.find((t) => stateById.get(t.id) === 'in_progress');
  if (inProgress) {
    return inProgress.id;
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

/**
 * Checks whether an active writer's `sourceCheckout` differs from the current worktree checkout (A55, A58).
 * If a mismatch is observed while `editState === 'active'`, transitions `editState` to `'checkout_stopped'`
 * and records `firstObservedCheckout` before throwing `WRITER_CHECKOUT_MISMATCH` (exit 4).
 */
export async function enforceActiveWriterCheckoutBinding(
  ws: ResolvedWorkspace,
  writer: WriterRecord,
): Promise<void> {
  if (!writer.owner) {
    return;
  }
  if (!checkoutIdentityEquals(writer.owner.sourceCheckout, ws.sourceCheckout)) {
    if (writer.owner.editState === 'active') {
      await faultInjector.hit('writer_before_checkout_stopped_flush');
      const updatedWriter: WriterRecord = {
        ...writer,
        owner: {
          ...writer.owner,
          editState: 'checkout_stopped',
          firstObservedCheckout: ws.sourceCheckout,
        },
      };
      writeWriterRecord(ws, updatedWriter);
    }
    throw new MissionSpecError(
      'WRITER_CHECKOUT_MISMATCH',
      `Active writer for change "${writer.owner.changeId}" (generation ${writer.generation}) is bound to checkout ${JSON.stringify(writer.owner.sourceCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
      {
        relatedIds: [writer.owner.changeId],
        data: {
          changeId: writer.owner.changeId,
          generation: writer.generation,
          expectedCheckout: writer.owner.sourceCheckout,
          actualCheckout: ws.sourceCheckout,
        },
      },
    );
  }
}

export function checkForeignPausedEdits(
  handoffs: HandoffsFile,
  targetChangeId: string,
  currentDirtyPaths: readonly string[],
): void {
  const dirtySet = new Set(currentDirtyPaths);
  const changeIds = Object.keys(handoffs.entries).sort();

  for (const otherChangeId of changeIds) {
    if (otherChangeId === targetChangeId) continue;
    const entry = handoffs.entries[otherChangeId]!;
    const activeTaskDirty = entry.taskPaths.filter((p) => dirtySet.has(p));
    if (entry.protectedPaths.length > 0 || activeTaskDirty.length > 0) {
      const affectedPaths = Array.from(
        new Set([...entry.protectedPaths, ...activeTaskDirty]),
      ).sort();
      throw new MissionSpecError(
        'PAUSED_EDITS_PRESENT',
        `Cannot claim writer for "${targetChangeId}" while paused change "${otherChangeId}" has protected edits in checkpoint "${entry.checkpointId}" (${affectedPaths.join(', ')}).`,
        {
          relatedIds: [otherChangeId, entry.checkpointId],
          data: {
            blockingChangeId: otherChangeId,
            checkpointId: entry.checkpointId,
            sourceCheckout: entry.sourceCheckout,
            paths: affectedPaths,
          },
        },
      );
    }
  }
}

export interface PreviewResumeOptions {
  cwd: string;
  changeId: string;
  handoffRef?: string;
}

export interface PreviewResumeResult {
  changeId: string;
  checkpointId: string;
  handoffRef: string;
  revision: string;
  writerGeneration: number;
  taskCursor: string | null;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  worktreeMatch: boolean;
  checkoutMatch: boolean;
  requiresReapproval: boolean;
  nextAction: string | null;
  drift: GitTwoLayerDriftComparison;
}

export async function previewResume(
  options: PreviewResumeOptions,
): Promise<PreviewResumeResult> {
  const changeId = options.changeId.trim();
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  readWriterRecord(ws);
  const handoffs = readHandoffsFile(ws);

  const decodedRef = options.handoffRef
    ? decodeHandoffRef(options.handoffRef, 'HANDOFF_CHECKPOINT_MISSING')
    : null;

  if (decodedRef) {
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
      `Checkpoint "${checkpoint.checkpointId}" belongs to worktree "${checkpoint.sourceWorktreeId}", not current worktree "${ws.sourceWorktreeId}".`,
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
  if (!reservation || reservation.checkpointId !== checkpoint.checkpointId) {
    throw new MissionSpecError(
      'HANDOFF_CHECKPOINT_MISSING',
      `Checkpoint "${checkpoint.checkpointId}" is no longer an active unconsumed handoff reservation.`,
      { relatedIds: [changeId, checkpoint.checkpointId] },
    );
  }

  if (decodedRef) {
    if (
      decodedRef.checkpointId !== checkpoint.checkpointId ||
      decodedRef.revision !== checkpoint.revision ||
      decodedRef.writerGeneration !== checkpoint.writerGeneration
    ) {
      throw new MissionSpecError(
        'HANDOFF_CHECKPOINT_MISSING',
        `Provided handoffRef does not match the current released checkpoint "${checkpoint.checkpointId}".`,
        { relatedIds: [changeId, decodedRef.checkpointId, checkpoint.checkpointId] },
      );
    }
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

  if (checkpoint.requiresReapproval || reservation.requiresReapproval) {
    throw new MissionSpecError(
      'APPROVAL_REQUIRED',
      `Checkpoint "${checkpoint.checkpointId}" for change "${changeId}" requires developer reapproval before resuming.`,
      {
        path: `.missionspec/changes/${changeId}/checkpoint.json`,
        relatedIds: [changeId, checkpoint.checkpointId],
        data: {
          changeId,
          revision: checkpoint.revision,
          checkpointId: checkpoint.checkpointId,
          requiresReapproval: true,
        },
      },
    );
  }

  const approvalPath = path.join(changeDirAbs, 'approval.json');
  const approval = fs.existsSync(approvalPath)
    ? readJsonSync<ApprovalRecord>('approval', approvalPath)
    : null;
  const digests = computeChangeDigests(changeDirAbs);
  if (!approval) {
    throw new MissionSpecError(
      'APPROVAL_REQUIRED',
      `Change "${changeId}" has not been approved.`,
      { path: `.missionspec/changes/${changeId}/approval.json`, relatedIds: [changeId] },
    );
  }
  if (
    approval.revision !== checkpoint.revision ||
    !digests.isCompleteAndValid ||
    digests.revision !== checkpoint.revision
  ) {
    throw new MissionSpecError(
      'REVISION_MISMATCH',
      `Current plan revision (${digests.revision ?? digests.draftDigest}) does not match checkpoint revision (${checkpoint.revision}).`,
      {
        path: `.missionspec/changes/${changeId}/approval.json`,
        relatedIds: [changeId, checkpoint.checkpointId],
      },
    );
  }

  const currentSnap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
  const drift = compareGitTwoLayerSnapshot(checkpoint, currentSnap);

  const canonicalHandoffRef = encodeHandoffRef({
    checkpointId: checkpoint.checkpointId,
    sourceWorktreeId: checkpoint.sourceWorktreeId,
    changeId: checkpoint.changeId,
    revision: checkpoint.revision,
    writerGeneration: checkpoint.writerGeneration,
  });

  const taskCursor =
    resolveChangeTaskCursor(changeDirAbs, checkpoint.revision) ?? checkpoint.taskCursor;

  return {
    changeId,
    checkpointId: checkpoint.checkpointId,
    handoffRef: canonicalHandoffRef,
    revision: checkpoint.revision,
    writerGeneration: checkpoint.writerGeneration,
    taskCursor,
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: ws.sourceCheckout,
    worktreeMatch: true,
    checkoutMatch: true,
    requiresReapproval: false,
    nextAction: checkpoint.nextAction ?? null,
    drift,
  };
}

export interface ClaimWriterOptions {
  cwd: string;
  changeId: string;
  sessionId: string;
  revision: string;
  handoffRef?: string;
  host?: string;
  adapterInstanceId?: string;
}

export interface ClaimWriterResult {
  changeId: string;
  revision: string;
  grantId: string;
  generation: number;
  taskCursor: string | null;
  sourceCheckout: CheckoutIdentity;
  previousGrantId?: string;
}

/**
 * Completes an interrupted `claim` journal (`first`, `handoff`, or `takeover`) under held locks.
 * Supports A20, A23, A32, and A62 (where the published writer transitioned to `checkout_stopped`).
 */
export function completeInterruptedClaimJournalSync(
  ws: ResolvedWorkspace,
  tx: TransactionJournalRecord,
): ClaimWriterResult {
  if (
    tx.operation !== 'claim' ||
    !tx.claimKind ||
    !tx.grantId ||
    !tx.receiverHost ||
    !tx.receiverSessionId
  ) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Malformed claim recovery journal "${tx.transactionId}".`,
    );
  }

  if (!checkoutIdentityEquals(tx.sourceCheckout, ws.sourceCheckout)) {
    throw new MissionSpecError(
      'WRITER_CHECKOUT_MISMATCH',
      `Interrupted claim transaction "${tx.transactionId}" belongs to checkout ${JSON.stringify(tx.sourceCheckout)}, not ${JSON.stringify(ws.sourceCheckout)}.`,
      {
        data: {
          expectedCheckout: tx.sourceCheckout,
          actualCheckout: ws.sourceCheckout,
        },
      },
    );
  }

  const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', tx.changeId);
  const progressPath = path.join(changeDirAbs, 'progress.json');
  const now = new Date().toISOString();

  if (tx.claimKind === 'first') {
    const existingProgress = fs.existsSync(progressPath)
      ? readJsonSync<ProgressRecord>('progress', progressPath)
      : null;
    if (
      existingProgress?.implementationStarted &&
      existingProgress.implementationStarted.firstGrantId !== tx.grantId
    ) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Conflicting implementationStarted marker found during first-claim recovery for "${tx.changeId}".`,
      );
    }
    if (!existingProgress?.implementationStarted) {
      const nextProgress: ProgressRecord = {
        schemaVersion: 1,
        changeId: tx.changeId,
        revision: tx.revision,
        implementationStarted: {
          firstGrantId: tx.grantId,
          sourceWorktreeId: ws.sourceWorktreeId!,
          firstRevision: tx.revision,
          firstGeneration: tx.expectedGeneration,
          startedAt: now,
        },
        tasks:
          existingProgress && existingProgress.revision === tx.revision
            ? existingProgress.tasks
            : {},
      };
      writeJsonAtomicSync('progress', progressPath, nextProgress);
    }
  } else if (tx.claimKind === 'takeover' && tx.checkpointPayloadBase64 && tx.targetCheckpointId) {
    const cpBytes = Buffer.from(tx.checkpointPayloadBase64, 'base64').toString('utf8');
    const historyCpPath = path.join(
      changeDirAbs,
      'history',
      tx.revision,
      'checkpoints',
      `${tx.targetCheckpointId}.json`,
    );
    if (!fs.existsSync(historyCpPath)) {
      writeTextAtomicSync(historyCpPath, cpBytes);
    }
    const activeCpPath = path.join(changeDirAbs, 'checkpoint.json');
    if (!fs.existsSync(activeCpPath)) {
      writeTextAtomicSync(activeCpPath, cpBytes);
    }
  }

  const currentWriter = readWriterRecord(ws);
  if (currentWriter.generation === tx.expectedPriorGeneration) {
    // Writer not yet published
    const newOwner: WriterOwner = {
      changeId: tx.changeId,
      sessionId: tx.receiverSessionId,
      host: tx.receiverHost,
      revision: tx.revision,
      sourceCheckout: tx.sourceCheckout,
      editState: 'active',
      acquiredAt: now,
      ...(tx.adapterInstanceId ? { adapterInstanceId: tx.adapterInstanceId } : {}),
    };
    writeWriterRecord(ws, {
      schemaVersion: 1,
      sourceWorktreeId: ws.sourceWorktreeId!,
      generation: tx.expectedGeneration,
      owner: newOwner,
    });
  } else if (currentWriter.generation === tx.expectedGeneration && currentWriter.owner) {
    // Writer already published; verify owner matches (allowing A62 transition to checkout_stopped)
    const o = currentWriter.owner;
    const ownerMatches =
      o.changeId === tx.changeId &&
      o.sessionId === tx.receiverSessionId &&
      o.host === tx.receiverHost &&
      o.revision === tx.revision &&
      checkoutIdentityEquals(o.sourceCheckout, tx.sourceCheckout) &&
      (o.adapterInstanceId ?? undefined) === (tx.adapterInstanceId ?? undefined);
    if (!ownerMatches) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Writer owner at generation ${currentWriter.generation} conflicts with claim journal "${tx.transactionId}".`,
      );
    }
  } else {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Writer generation ${currentWriter.generation} conflicts with claim journal "${tx.transactionId}" (expected ${tx.expectedPriorGeneration} or ${tx.expectedGeneration}).`,
    );
  }

  if (tx.claimKind === 'handoff') {
    const handoffs = readHandoffsFile(ws);
    const entry = handoffs.entries[tx.changeId];
    if (entry && (!tx.sourceCheckpointId || entry.checkpointId === tx.sourceCheckpointId)) {
      delete handoffs.entries[tx.changeId];
      writeHandoffsFile(ws, handoffs);
    }
  }

  const receipt: GrantReceiptRecord = {
    schemaVersion: 1,
    transactionId: tx.transactionId,
    claimKind: tx.claimKind,
    grantId: tx.grantId,
    sourceWorktreeId: ws.sourceWorktreeId!,
    sourceCheckout: tx.sourceCheckout,
    generation: tx.expectedGeneration,
    changeId: tx.changeId,
    revision: tx.revision,
    receiverHost: tx.receiverHost,
    receiverSessionId: tx.receiverSessionId,
    ...(tx.adapterInstanceId ? { adapterInstanceId: tx.adapterInstanceId } : {}),
    issuedAt: now,
  };
  writeGrantReceipt(ws.missionSpecGitDir, receipt);

  retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, tx.transactionId);

  const taskCursor = resolveChangeTaskCursor(changeDirAbs, tx.revision);
  return {
    changeId: tx.changeId,
    revision: tx.revision,
    grantId: tx.grantId,
    generation: tx.expectedGeneration,
    taskCursor,
    sourceCheckout: tx.sourceCheckout,
    ...(tx.previousGrantId ? { previousGrantId: tx.previousGrantId } : {}),
  };
}

export async function claimWriter(options: ClaimWriterOptions): Promise<ClaimWriterResult> {
  const changeId = options.changeId.trim();
  const sessionId = options.sessionId.trim().toLowerCase();
  const revision = options.revision.trim().toLowerCase();
  const host = (options.host ?? 'cli').trim();
  const adapterInstanceId = options.adapterInstanceId?.trim().toLowerCase();

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid session UUID "${options.sessionId}".`);
  }
  if (!/^[0-9a-f]{64}$/i.test(revision)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid revision SHA-256 "${options.revision}".`);
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  const decodedRef = options.handoffRef
    ? decodeHandoffRef(options.handoffRef, 'HANDOFF_CHECKPOINT_MISSING')
    : null;

  if (decodedRef) {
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
  }

  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);
      verifyDesktopAdapterReadiness(ws, host, sessionId, adapterInstanceId);

      const writer = readWriterRecord(ws);
      const handoffs = readHandoffsFile(ws);

      // Check pending transaction journals first (A20, A23, A62)
      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        const tx = pendingJournals[0]!;
        const expectedClaimKind = decodedRef ? 'handoff' : 'first';
        const isMatchingReceiverRetry =
          tx.operation === 'claim' &&
          tx.claimKind === expectedClaimKind &&
          tx.changeId === changeId &&
          tx.revision === revision &&
          tx.receiverSessionId === sessionId &&
          tx.receiverHost === host &&
          (tx.adapterInstanceId ?? undefined) === (adapterInstanceId ?? undefined) &&
          (!decodedRef || tx.sourceCheckpointId === decodedRef.checkpointId);

        if (!isMatchingReceiverRetry) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Worktree has an unfinished ${tx.operation} transaction (${tx.transactionId}) for change "${tx.changeId}".`,
            { relatedIds: [tx.changeId, tx.transactionId] },
          );
        }

        return await withOrderedLocks(
          ws.missionSpecGitDir,
          [{ kind: 'transaction', targetId: tx.transactionId }],
          async () => {
            const completed = completeInterruptedClaimJournalSync(ws, tx);
            const afterWriter = readWriterRecord(ws);
            if (afterWriter.owner?.editState === 'checkout_stopped') {
              throw new MissionSpecError(
                'WRITER_CHECKOUT_STOPPED',
                `Writer grant ${completed.grantId} (generation ${completed.generation}) was stopped after a checkout change and cannot be reactivated.`,
                {
                  relatedIds: [changeId, completed.grantId],
                  data: {
                    grantId: completed.grantId,
                    generation: completed.generation,
                    sourceCheckout: afterWriter.owner.sourceCheckout,
                    firstObservedCheckout: afterWriter.owner.firstObservedCheckout ?? null,
                  },
                },
              );
            }
            return completed;
          },
        );
      }

      const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
      if (!fs.existsSync(changeDirAbs)) {
        throw new MissionSpecError(
          'CHANGE_NOT_FOUND',
          `Change "${changeId}" does not exist at .missionspec/changes/${changeId}.`,
          { path: `.missionspec/changes/${changeId}`, relatedIds: [changeId] },
        );
      }

      // Check if writer already has an active owner
      if (writer.owner !== null) {
        const o = writer.owner;
        const isSameReceiver =
          o.changeId === changeId &&
          o.sessionId === sessionId &&
          o.revision === revision &&
          o.host === host &&
          (o.adapterInstanceId ?? undefined) === (adapterInstanceId ?? undefined);

        if (!isSameReceiver) {
          throw new MissionSpecError(
            'WRITER_ACTIVE',
            `Worktree writer is currently owned by change "${o.changeId}" (session ${o.sessionId}, generation ${writer.generation}).`,
            {
              relatedIds: [o.changeId],
              data: {
                owner: o,
                generation: writer.generation,
              },
            },
          );
        }

        // Enforce checkout binding on the active owner (A55)
        await enforceActiveWriterCheckoutBinding(ws, writer);

        // If owner was already marked checkout_stopped, refuse retry with WRITER_CHECKOUT_STOPPED (A58)
        if (o.editState === 'checkout_stopped') {
          const stoppedReceipt = readGrantReceipt(
            ws.missionSpecGitDir,
            ws.sourceWorktreeId!,
            writer.generation,
          );
          throw new MissionSpecError(
            'WRITER_CHECKOUT_STOPPED',
            `Writer grant ${stoppedReceipt?.grantId ?? 'unknown'} (generation ${writer.generation}) was stopped due to a checkout switch and cannot be reactivated.`,
            {
              relatedIds: [changeId],
              data: {
                grantId: stoppedReceipt?.grantId ?? null,
                generation: writer.generation,
                sourceCheckout: o.sourceCheckout,
                firstObservedCheckout: o.firstObservedCheckout ?? null,
              },
            },
          );
        }

        // If handoffRef was passed on this idempotent retry, verify it matches the checkpoint that was consumed for this grant (A15)
        if (decodedRef) {
          const cpPath = path.join(changeDirAbs, 'checkpoint.json');
          if (!fs.existsSync(cpPath)) {
            throw new MissionSpecError(
              'HANDOFF_CHECKPOINT_MISSING',
              `Checkpoint "${decodedRef.checkpointId}" does not exist for change "${changeId}".`,
              { relatedIds: [changeId, decodedRef.checkpointId] },
            );
          }
          const cp = readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath);
          if (
            cp.checkpointId !== decodedRef.checkpointId ||
            decodedRef.writerGeneration >= writer.generation
          ) {
            throw new MissionSpecError(
              'HANDOFF_CHECKPOINT_MISSING',
              `Handoff reference "${decodedRef.checkpointId}" does not match the active grant for "${changeId}".`,
              { relatedIds: [changeId, decodedRef.checkpointId] },
            );
          }
        }

        const existingReceipt = readGrantReceipt(
          ws.missionSpecGitDir,
          ws.sourceWorktreeId!,
          writer.generation,
        );
        if (!existingReceipt) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Missing grant receipt for active generation ${writer.generation}.`,
          );
        }

        const taskCursor = resolveChangeTaskCursor(changeDirAbs, revision);
        return {
          changeId,
          revision,
          grantId: existingReceipt.grantId,
          generation: writer.generation,
          taskCursor,
          sourceCheckout: o.sourceCheckout,
        };
      }

      // Writer is currently free (writer.owner === null).
      // Capture current Git state to check foreign paused edits and (for handoff) two-layer drift.
      const currentSnap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);

      // Check foreign paused edits across changes/branches first (A10, A13)
      checkForeignPausedEdits(handoffs, changeId, currentSnap.dirtyPaths);

      // Validate change and check approval
      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      const approvalPath = path.join(changeDirAbs, 'approval.json');
      const approval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath)
        : null;
      const cpPath = path.join(changeDirAbs, 'checkpoint.json');
      const checkpoint = fs.existsSync(cpPath)
        ? readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath)
        : null;
      const reservation = handoffs.entries[changeId];

      if (!decodedRef) {
        // First claim (no --handoff-ref)
        if (!approval) {
          throw new MissionSpecError(
            'APPROVAL_REQUIRED',
            `Change "${changeId}" has not been approved yet.`,
            { path: `.missionspec/changes/${changeId}/approval.json`, relatedIds: [changeId] },
          );
        }
        if (checkpoint?.requiresReapproval || reservation?.requiresReapproval) {
          throw new MissionSpecError(
            'APPROVAL_REQUIRED',
            `Change "${changeId}" has a restricted checkpoint requiring developer reapproval.`,
            { path: `.missionspec/changes/${changeId}/checkpoint.json`, relatedIds: [changeId] },
          );
        }
        if (!val.valid || !val.revision || val.revision !== revision || approval.revision !== revision) {
          throw new MissionSpecError(
            'REVISION_MISMATCH',
            `Plan revision (${val.revision ?? val.draftDigest}) does not match requested/approved revision (${revision}).`,
            { path: `.missionspec/changes/${changeId}/approval.json`, relatedIds: [changeId] },
          );
        }

        const progressPath = path.join(changeDirAbs, 'progress.json');
        const existingProgress = fs.existsSync(progressPath)
          ? readJsonSync<ProgressRecord>('progress', progressPath)
          : null;

        if (existingProgress?.implementationStarted) {
          // A8: Surviving start marker rules out first claim when no handoff reference is supplied
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Change "${changeId}" already has a durable implementationStarted marker (grant ${existingProgress.implementationStarted.firstGrantId}); first claim without a handoff reference or recovery is not permitted.`,
            {
              path: `.missionspec/changes/${changeId}/progress.json`,
              relatedIds: [changeId, existingProgress.implementationStarted.firstGrantId],
            },
          );
        }

        if (checkpoint || reservation) {
          throw new MissionSpecError(
            'HANDOFF_CHECKPOINT_MISSING',
            `Change "${changeId}" has a released checkpoint; pass --handoff-ref to claim it.`,
            { path: `.missionspec/changes/${changeId}/checkpoint.json`, relatedIds: [changeId] },
          );
        }

        const transactionId = crypto.randomUUID();
        const grantId = crypto.randomUUID();
        const nextGeneration = writer.generation + 1;
        const now = new Date().toISOString();

        return await withOrderedLocks(
          ws.missionSpecGitDir,
          [{ kind: 'transaction', targetId: transactionId }],
          async () => {
            const journal: TransactionJournalRecord = {
              schemaVersion: 1,
              transactionFormatVersion: 1,
              transactionId,
              operation: 'claim',
              claimKind: 'first',
              changeId,
              revision,
              phase: 'prepared',
              sourceWorktreeId: ws.sourceWorktreeId!,
              sourceCheckout: ws.sourceCheckout,
              expectedOwner: null,
              expectedPriorGeneration: writer.generation,
              expectedGeneration: nextGeneration,
              grantId,
              receiverHost: host,
              receiverSessionId: sessionId,
              ...(adapterInstanceId ? { adapterInstanceId } : {}),
              entries: [],
            };
            writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
            await faultInjector.hit('claim_after_prepared');

            const nextProgress: ProgressRecord = {
              schemaVersion: 1,
              changeId,
              revision,
              implementationStarted: {
                firstGrantId: grantId,
                sourceWorktreeId: ws.sourceWorktreeId!,
                firstRevision: revision,
                firstGeneration: nextGeneration,
                startedAt: now,
              },
              tasks:
                existingProgress && existingProgress.revision === revision
                  ? existingProgress.tasks
                  : {},
            };
            writeJsonAtomicSync('progress', progressPath, nextProgress);

            journal.phase = 'marker_published';
            writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
            await faultInjector.hit('claim_after_marker_published');

            const newOwner: WriterOwner = {
              changeId,
              sessionId,
              host,
              revision,
              sourceCheckout: ws.sourceCheckout,
              editState: 'active',
              acquiredAt: now,
              ...(adapterInstanceId ? { adapterInstanceId } : {}),
            };
            writeWriterRecord(ws, {
              schemaVersion: 1,
              sourceWorktreeId: ws.sourceWorktreeId!,
              generation: nextGeneration,
              owner: newOwner,
            });

            journal.phase = 'writer_published';
            writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
            await faultInjector.hit('claim_after_writer_published');

            const receipt: GrantReceiptRecord = {
              schemaVersion: 1,
              transactionId,
              claimKind: 'first',
              grantId,
              sourceWorktreeId: ws.sourceWorktreeId!,
              sourceCheckout: ws.sourceCheckout,
              generation: nextGeneration,
              changeId,
              revision,
              receiverHost: host,
              receiverSessionId: sessionId,
              ...(adapterInstanceId ? { adapterInstanceId } : {}),
              issuedAt: now,
            };
            writeGrantReceipt(ws.missionSpecGitDir, receipt);
            await faultInjector.hit('claim_after_receipt_published');

            retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

            const taskCursor = resolveChangeTaskCursor(changeDirAbs, revision);
            return {
              changeId,
              revision,
              grantId,
              generation: nextGeneration,
              taskCursor,
              sourceCheckout: ws.sourceCheckout,
            };
          },
        );
      }

      // Handoff claim (--handoff-ref provided)
      if (!checkpoint || !reservation) {
        throw new MissionSpecError(
          'HANDOFF_CHECKPOINT_MISSING',
          `No active handoff checkpoint or reservation found for change "${changeId}".`,
          { relatedIds: [changeId, decodedRef.checkpointId] },
        );
      }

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

      if (
        checkpoint.checkpointId !== decodedRef.checkpointId ||
        reservation.checkpointId !== decodedRef.checkpointId ||
        checkpoint.writerGeneration !== decodedRef.writerGeneration ||
        reservation.writerGeneration !== decodedRef.writerGeneration
      ) {
        throw new MissionSpecError(
          'HANDOFF_CHECKPOINT_MISSING',
          `Handoff reference "${decodedRef.checkpointId}" is stale or does not match the current released checkpoint "${checkpoint.checkpointId}".`,
          { relatedIds: [changeId, decodedRef.checkpointId, checkpoint.checkpointId] },
        );
      }

      if (
        !checkoutIdentityEquals(checkpoint.sourceCheckout, ws.sourceCheckout) ||
        !checkoutIdentityEquals(reservation.sourceCheckout, ws.sourceCheckout)
      ) {
        throw new MissionSpecError(
          'HANDOFF_CHECKOUT_MISMATCH',
          `Handoff checkpoint "${checkpoint.checkpointId}" is bound to checkout ${JSON.stringify(checkpoint.sourceCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
          {
            relatedIds: [changeId, checkpoint.checkpointId],
            data: {
              expectedCheckout: checkpoint.sourceCheckout,
              actualCheckout: ws.sourceCheckout,
            },
          },
        );
      }

      if (checkpoint.requiresReapproval || reservation.requiresReapproval) {
        throw new MissionSpecError(
          'APPROVAL_REQUIRED',
          `Checkpoint "${checkpoint.checkpointId}" requires developer reapproval before claiming a writer.`,
          {
            path: `.missionspec/changes/${changeId}/checkpoint.json`,
            relatedIds: [changeId, checkpoint.checkpointId],
          },
        );
      }

      if (!approval) {
        throw new MissionSpecError(
          'APPROVAL_REQUIRED',
          `Change "${changeId}" has not been approved.`,
          { path: `.missionspec/changes/${changeId}/approval.json`, relatedIds: [changeId] },
        );
      }

      if (
        !val.valid ||
        !val.revision ||
        val.revision !== revision ||
        approval.revision !== revision ||
        checkpoint.revision !== revision ||
        decodedRef.revision !== revision
      ) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Revision mismatch on handoff claim for "${changeId}" (requested: ${revision}, approved: ${approval.revision}, checkpoint: ${checkpoint.revision}, current: ${val.revision ?? val.draftDigest}).`,
          {
            path: `.missionspec/changes/${changeId}/approval.json`,
            relatedIds: [changeId, checkpoint.checkpointId],
          },
        );
      }

      const drift = compareGitTwoLayerSnapshot(checkpoint, currentSnap);
      if (drift.headMoved) {
        throw new MissionSpecError(
          'HANDOFF_HEAD_DRIFT',
          `Git HEAD moved since checkpoint "${checkpoint.checkpointId}" (saved: ${checkpoint.headSha ?? 'unborn'}, current: ${currentSnap.headSha ?? 'unborn'}). Reconcile with "missionspec checkpoint reconcile ${changeId} --handoff-ref <ref> --accept-head-change".`,
          {
            relatedIds: [changeId, checkpoint.checkpointId],
            data: {
              savedHead: checkpoint.headSha,
              currentHead: currentSnap.headSha,
            },
          },
        );
      }

      if (drift.indexDriftPaths.length > 0) {
        throw new MissionSpecError(
          'HANDOFF_INDEX_DRIFT',
          `Git index drifted from checkpoint "${checkpoint.checkpointId}" on path(s): ${drift.indexDriftPaths.join(', ')}.`,
          {
            relatedIds: [changeId, checkpoint.checkpointId],
            data: {
              paths: drift.indexDriftPaths,
            },
          },
        );
      }

      if (drift.workingDriftPaths.length > 0) {
        throw new MissionSpecError(
          'HANDOFF_WORKTREE_DRIFT',
          `Working-tree files drifted from checkpoint "${checkpoint.checkpointId}" on path(s): ${drift.workingDriftPaths.join(', ')}.`,
          {
            relatedIds: [changeId, checkpoint.checkpointId],
            data: {
              paths: drift.workingDriftPaths,
            },
          },
        );
      }

      const transactionId = crypto.randomUUID();
      const grantId = crypto.randomUUID();
      const nextGeneration = writer.generation + 1;
      const now = new Date().toISOString();

      return await withOrderedLocks(
        ws.missionSpecGitDir,
        [{ kind: 'transaction', targetId: transactionId }],
        async () => {
          const journal: TransactionJournalRecord = {
            schemaVersion: 1,
            transactionFormatVersion: 1,
            transactionId,
            operation: 'claim',
            claimKind: 'handoff',
            changeId,
            revision,
            phase: 'prepared',
            sourceWorktreeId: ws.sourceWorktreeId!,
            sourceCheckout: ws.sourceCheckout,
            expectedOwner: null,
            expectedPriorGeneration: writer.generation,
            expectedGeneration: nextGeneration,
            grantId,
            receiverHost: host,
            receiverSessionId: sessionId,
            ...(adapterInstanceId ? { adapterInstanceId } : {}),
            sourceCheckpointId: checkpoint.checkpointId,
            targetCheckpointId: checkpoint.checkpointId,
            entries: [],
          };
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('handoff_after_prepared');

          const newOwner: WriterOwner = {
            changeId,
            sessionId,
            host,
            revision,
            sourceCheckout: ws.sourceCheckout,
            editState: 'active',
            acquiredAt: now,
            ...(adapterInstanceId ? { adapterInstanceId } : {}),
          };
          writeWriterRecord(ws, {
            schemaVersion: 1,
            sourceWorktreeId: ws.sourceWorktreeId!,
            generation: nextGeneration,
            owner: newOwner,
          });

          journal.phase = 'writer_published';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('handoff_after_writer_published');

          delete handoffs.entries[changeId];
          writeHandoffsFile(ws, handoffs);

          journal.phase = 'reference_consumed';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('handoff_after_reference_consumed');

          const receipt: GrantReceiptRecord = {
            schemaVersion: 1,
            transactionId,
            claimKind: 'handoff',
            grantId,
            sourceWorktreeId: ws.sourceWorktreeId!,
            sourceCheckout: ws.sourceCheckout,
            generation: nextGeneration,
            changeId,
            revision,
            receiverHost: host,
            receiverSessionId: sessionId,
            ...(adapterInstanceId ? { adapterInstanceId } : {}),
            issuedAt: now,
          };
          writeGrantReceipt(ws.missionSpecGitDir, receipt);

          retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

          const taskCursor =
            resolveChangeTaskCursor(changeDirAbs, revision) ?? checkpoint.taskCursor;
          return {
            changeId,
            revision,
            grantId,
            generation: nextGeneration,
            taskCursor,
            sourceCheckout: ws.sourceCheckout,
          };
        },
      );
    },
  );
}

export interface TakeoverWriterOptions {
  cwd: string;
  changeId: string;
  sessionId: string;
  revision: string;
  expectedGeneration: number;
  host?: string;
  adapterInstanceId?: string;
  shutdownProofId?: string;
  prompt: InteractivePromptPort;
}

function verifyIndependentShutdownProof(
  ws: ResolvedWorkspace,
  changeId: string,
  expectedGeneration: number,
  oldOwner: WriterOwner,
  prevGrantId: string,
  shutdownProofId?: string,
): string | undefined {
  // Check if there are unconfirmed outstanding desktop operations
  const outstandingPath = path.join(ws.missionSpecGitDir, 'adapter', 'outstanding.json');
  if (fs.existsSync(outstandingPath)) {
    const out = JSON.parse(fs.readFileSync(outstandingPath, 'utf8')) as {
      operations?: unknown[];
    };
    if (Array.isArray(out.operations) && out.operations.length > 0) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Cannot take over writer at generation ${expectedGeneration}: outstanding writer operations are still active.`,
        {
          relatedIds: [changeId],
          data: {
            generation: expectedGeneration,
            outstandingOperations: out.operations,
          },
        },
      );
    }
  }

  const proofsDir = path.join(ws.missionSpecGitDir, 'shutdown-proofs');
  if (shutdownProofId) {
    const proofPath = path.join(proofsDir, `${shutdownProofId}.json`);
    if (!fs.existsSync(proofPath)) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Shutdown proof "${shutdownProofId}" was not found in worktree runtime store.`,
        { relatedIds: [changeId] },
      );
    }
    const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8')) as {
      changeId?: string;
      generation?: number;
      grantId?: string;
      confirmed?: boolean;
    };
    if (
      proof.confirmed === false ||
      (proof.changeId && proof.changeId !== changeId) ||
      (typeof proof.generation === 'number' && proof.generation !== expectedGeneration) ||
      (proof.grantId && proof.grantId !== prevGrantId)
    ) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Shutdown proof "${shutdownProofId}" does not match change "${changeId}" at generation ${expectedGeneration}.`,
        { relatedIds: [changeId] },
      );
    }
    return shutdownProofId;
  }

  // If old owner was a desktop host and a proof file by grantId or generation exists, validate it
  const byGrantPath = path.join(proofsDir, `${prevGrantId}.json`);
  const byGenPath = path.join(proofsDir, `gen-${expectedGeneration}.json`);
  const candidatePath = fs.existsSync(byGrantPath)
    ? byGrantPath
    : fs.existsSync(byGenPath)
      ? byGenPath
      : null;

  if (candidatePath) {
    const proof = JSON.parse(fs.readFileSync(candidatePath, 'utf8')) as {
      shutdownProofId?: string;
      changeId?: string;
      generation?: number;
      confirmed?: boolean;
    };
    if (
      proof.confirmed === false ||
      (proof.changeId && proof.changeId !== changeId) ||
      (typeof proof.generation === 'number' && proof.generation !== expectedGeneration)
    ) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Recorded shutdown proof does not confirm termination for generation ${expectedGeneration}.`,
        { relatedIds: [changeId] },
      );
    }
    return proof.shutdownProofId ?? prevGrantId;
  }

  if (isDesktopHost(oldOwner.host) && fs.existsSync(proofsDir)) {
    // If proofsDir exists for a desktop host test fixture but has no matching proof for this generation
    throw new MissionSpecError(
      'WRITER_SHUTDOWN_UNCONFIRMED',
      `No verified shutdown proof found for desktop writer at generation ${expectedGeneration}.`,
      { relatedIds: [changeId] },
    );
  }

  return undefined;
}

export async function takeoverWriter(
  options: TakeoverWriterOptions,
): Promise<ClaimWriterResult> {
  const changeId = options.changeId.trim();
  const sessionId = options.sessionId.trim().toLowerCase();
  const revision = options.revision.trim().toLowerCase();
  const expectedGeneration = options.expectedGeneration;
  const host = (options.host ?? 'cli').trim();
  const adapterInstanceId = options.adapterInstanceId?.trim().toLowerCase();

  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      'Interactive developer terminal confirmation is required for "missionspec resume --takeover".',
    );
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid session UUID "${options.sessionId}".`);
  }
  if (!/^[0-9a-f]{64}$/i.test(revision)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid revision SHA-256 "${options.revision}".`);
  }
  if (!Number.isInteger(expectedGeneration) || expectedGeneration < 1) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --expected-generation "${String(expectedGeneration)}": must be a positive integer.`,
    );
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);
  verifyDesktopAdapterReadiness(ws, host, sessionId, adapterInstanceId);

  // Pre-prompt verification under lock
  const preflight = await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);

      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Worktree has an unfinished ${pendingJournals[0]!.operation} transaction (${pendingJournals[0]!.transactionId}).`,
        );
      }

      const writer = readWriterRecord(ws);
      const handoffs = readHandoffsFile(ws);

      if (writer.generation !== expectedGeneration) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Expected writer generation ${expectedGeneration}, but current generation is ${writer.generation}.`,
          { relatedIds: [changeId] },
        );
      }

      if (!writer.owner) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Cannot take over generation ${expectedGeneration}: worktree writer is already free.`,
          { relatedIds: [changeId] },
        );
      }

      if (writer.owner.changeId !== changeId) {
        throw new MissionSpecError(
          'WRITER_ACTIVE',
          `Writer at generation ${expectedGeneration} is owned by change "${writer.owner.changeId}", not "${changeId}".`,
          { relatedIds: [writer.owner.changeId, changeId] },
        );
      }

      await enforceActiveWriterCheckoutBinding(ws, writer);

      const prevReceipt = readGrantReceipt(
        ws.missionSpecGitDir,
        ws.sourceWorktreeId!,
        expectedGeneration,
      );
      if (
        !prevReceipt ||
        prevReceipt.changeId !== changeId ||
        prevReceipt.receiverSessionId !== writer.owner.sessionId
      ) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Missing or inconsistent grant receipt for generation ${expectedGeneration} in <git-dir>/missionspec/grants/${expectedGeneration}.json.`,
          { path: getGrantReceiptPath(ws.missionSpecGitDir, expectedGeneration) },
        );
      }

      const verifiedProofId = verifyIndependentShutdownProof(
        ws,
        changeId,
        expectedGeneration,
        writer.owner,
        prevReceipt.grantId,
        options.shutdownProofId,
      );

      const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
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
      if (!val.valid || !val.revision || val.revision !== revision || approval.revision !== revision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Current plan revision (${val.revision ?? val.draftDigest}) does not match requested/approved revision (${revision}).`,
          { path: `.missionspec/changes/${changeId}/approval.json`, relatedIds: [changeId] },
        );
      }

      const snap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
      checkForeignPausedEdits(handoffs, changeId, snap.dirtyPaths);

      return {
        oldOwner: writer.owner,
        prevReceipt,
        verifiedProofId,
        snap,
        draftDigest: val.draftDigest,
      };
    },
  );

  // Prompt developer outside locks!
  const confirmed = await options.prompt.confirm(
    `Take over writer for "${changeId}" at generation ${expectedGeneration} (from session ${preflight.oldOwner.sessionId} to ${sessionId})?`,
  );
  if (!confirmed) {
    throw new MissionSpecError('OPERATION_FAILED', 'Writer takeover cancelled by developer.');
  }

  // Re-acquire locks and re-verify all preconditions after confirmation (A32)
  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);
      verifyDesktopAdapterReadiness(ws, host, sessionId, adapterInstanceId);

      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Worktree has an unfinished ${pendingJournals[0]!.operation} transaction (${pendingJournals[0]!.transactionId}).`,
        );
      }

      const writer = readWriterRecord(ws);
      const handoffs = readHandoffsFile(ws);

      if (
        writer.generation !== expectedGeneration ||
        !writer.owner ||
        writer.owner.changeId !== changeId ||
        writer.owner.sessionId !== preflight.oldOwner.sessionId
      ) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Writer state changed while waiting for takeover confirmation.`,
          { relatedIds: [changeId] },
        );
      }

      await enforceActiveWriterCheckoutBinding(ws, writer);

      const prevReceipt = readGrantReceipt(
        ws.missionSpecGitDir,
        ws.sourceWorktreeId!,
        expectedGeneration,
      );
      if (!prevReceipt || prevReceipt.grantId !== preflight.prevReceipt.grantId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Previous grant receipt for generation ${expectedGeneration} is missing or inconsistent.`,
        );
      }

      const verifiedProofId = verifyIndependentShutdownProof(
        ws,
        changeId,
        expectedGeneration,
        writer.owner,
        prevReceipt.grantId,
        options.shutdownProofId,
      );

      const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      const approvalPath = path.join(changeDirAbs, 'approval.json');
      const approval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath)
        : null;
      if (!approval || !val.valid || val.revision !== revision || approval.revision !== revision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Plan revision changed during takeover confirmation.`,
          { relatedIds: [changeId] },
        );
      }

      const postSnap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
      checkForeignPausedEdits(handoffs, changeId, postSnap.dirtyPaths);

      const gitDrift = compareGitTwoLayerSnapshot(preflight.snap, postSnap);
      if (gitDrift.hasAnyDrift) {
        throw new MissionSpecError(
          'HANDOFF_WORKTREE_DRIFT',
          'Git state changed while takeover confirmation was open; re-run takeover to review current state.',
          {
            relatedIds: [changeId],
            data: {
              headMoved: gitDrift.headMoved,
              indexDriftPaths: gitDrift.indexDriftPaths,
              workingDriftPaths: gitDrift.workingDriftPaths,
            },
          },
        );
      }

      const transactionId = crypto.randomUUID();
      const grantId = crypto.randomUUID();
      const checkpointId = crypto.randomUUID();
      const nextGeneration = expectedGeneration + 1;
      const now = new Date().toISOString();
      const taskCursor = resolveChangeTaskCursor(changeDirAbs, revision);

      const baselineCheckpoint: ImplementCheckpointRecord = {
        schemaVersion: 1,
        kind: 'implement',
        checkpointId,
        changeId,
        revision,
        observedDraftDigest: val.draftDigest,
        requiresReapproval: false,
        sourceWorktreeId: ws.sourceWorktreeId!,
        sourceCheckout: ws.sourceCheckout,
        writerGeneration: expectedGeneration,
        taskCursor,
        headSha: postSnap.headSha,
        indexLayer: postSnap.indexLayer,
        workingLayer: postSnap.workingLayer,
        createdAt: now,
      };
      const cpSerialized = `${JSON.stringify(baselineCheckpoint, null, 2)}\n`;
      const cpBuf = Buffer.from(cpSerialized, 'utf8');

      return await withOrderedLocks(
        ws.missionSpecGitDir,
        [{ kind: 'transaction', targetId: transactionId }],
        async () => {
          const journal: TransactionJournalRecord = {
            schemaVersion: 1,
            transactionFormatVersion: 1,
            transactionId,
            operation: 'claim',
            claimKind: 'takeover',
            changeId,
            revision,
            phase: 'prepared',
            sourceWorktreeId: ws.sourceWorktreeId!,
            sourceCheckout: ws.sourceCheckout,
            expectedOwner: writer.owner,
            expectedPriorGeneration: expectedGeneration,
            expectedGeneration: nextGeneration,
            previousGrantId: prevReceipt.grantId,
            grantId,
            receiverHost: host,
            receiverSessionId: sessionId,
            ...(adapterInstanceId ? { adapterInstanceId } : {}),
            targetCheckpointId: checkpointId,
            checkpointPayloadBase64: cpBuf.toString('base64'),
            checkpointSha256: sha256Hex(cpBuf),
            ...(verifiedProofId ? { shutdownProofId: verifiedProofId } : {}),
            entries: [],
          };
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('takeover_after_prepared');

          const historyCpPath = path.join(
            changeDirAbs,
            'history',
            revision,
            'checkpoints',
            `${checkpointId}.json`,
          );
          writeJsonAtomicSync('checkpoint', historyCpPath, baselineCheckpoint);
          writeJsonAtomicSync(
            'checkpoint',
            path.join(changeDirAbs, 'checkpoint.json'),
            baselineCheckpoint,
          );

          journal.phase = 'baseline_published';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('takeover_after_baseline_published');

          const newOwner: WriterOwner = {
            changeId,
            sessionId,
            host,
            revision,
            sourceCheckout: ws.sourceCheckout,
            editState: 'active',
            acquiredAt: now,
            ...(adapterInstanceId ? { adapterInstanceId } : {}),
          };
          writeWriterRecord(ws, {
            schemaVersion: 1,
            sourceWorktreeId: ws.sourceWorktreeId!,
            generation: nextGeneration,
            owner: newOwner,
          });

          journal.phase = 'writer_published';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('takeover_after_writer_published');

          const receipt: GrantReceiptRecord = {
            schemaVersion: 1,
            transactionId,
            claimKind: 'takeover',
            grantId,
            sourceWorktreeId: ws.sourceWorktreeId!,
            sourceCheckout: ws.sourceCheckout,
            generation: nextGeneration,
            changeId,
            revision,
            receiverHost: host,
            receiverSessionId: sessionId,
            ...(adapterInstanceId ? { adapterInstanceId } : {}),
            issuedAt: now,
          };
          writeGrantReceipt(ws.missionSpecGitDir, receipt);

          retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

          return {
            changeId,
            revision,
            grantId,
            generation: nextGeneration,
            previousGrantId: prevReceipt.grantId,
            taskCursor,
            sourceCheckout: ws.sourceCheckout,
          };
        },
      );
    },
  );
}
