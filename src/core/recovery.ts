import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import {
  readShutdownProof,
  readShutdownReceipt,
} from '../hosts/adapter-runtime.js';
import { canonicalizeJsonRfc8785, computeChangeDigests } from './digest.js';
import { getDirtyApplicationPaths, readVerifiedWriterRecord } from './evidence.js';
import { faultInjector } from './fault-injection.js';
import {
  resolveGitUserName,
  resolveHeadSha,
  resolveSourceCheckout,
  runGit,
} from './git-observer.js';
import { parseStrictJson } from './json-strict.js';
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
  GrantReceiptRecord,
  HandoffReservationEntry,
  HandoffsFile,
  ImplementCheckpointRecord,
  IndexPathObservation,
  IndexStageEntry,
  NumberedGitDecision,
  ProgressRecord,
  TasksFile,
  TransactionJournalRecord,
  WorkingPathObservation,
  WriterOwner,
  WriterRecord,
} from './types.js';

export interface TwoLayerGitSnapshot {
  headSha: string | null;
  indexLayer: Record<string, IndexPathObservation>;
  workingLayer: Record<string, WorkingPathObservation>;
  dirtyPaths: string[];
  digest: string;
}

/**
 * Captures the two-layer Git state (index staging entries + working-tree file observations)
 * for all dirty non-`.missionspec` paths plus any additional paths from a baseline checkpoint.
 */
export async function captureTwoLayerGitSnapshot(
  worktreeRoot: string,
  additionalPaths: readonly string[] = [],
): Promise<TwoLayerGitSnapshot> {
  const headSha = await resolveHeadSha(worktreeRoot);
  const dirtyPaths = await getDirtyApplicationPaths(worktreeRoot);
  const candidateSet = new Set<string>([...dirtyPaths, ...additionalPaths]);
  const allPaths = Array.from(candidateSet)
    .filter((p) => p && p !== '.missionspec' && !p.startsWith('.missionspec/'))
    .sort();

  const indexLayer: Record<string, IndexPathObservation> = {};
  const workingLayer: Record<string, WorkingPathObservation> = {};

  if (allPaths.length > 0) {
    const lsRes = await runGit(worktreeRoot, ['ls-files', '-s', '-z', '--', ...allPaths]);
    const stagesByPath = new Map<string, IndexStageEntry[]>();
    for (const rec of lsRes.stdout.split('\0').filter(Boolean)) {
      const tabIdx = rec.indexOf('\t');
      if (tabIdx === -1) continue;
      const meta = rec.slice(0, tabIdx);
      const entryPath = rec.slice(tabIdx + 1);
      const parts = meta.trim().split(/\s+/);
      const mode = parts[0] ?? '100644';
      const oid = parts[1] ?? '';
      const stage = Number.parseInt(parts[2] ?? '0', 10);
      const arr = stagesByPath.get(entryPath) ?? [];
      arr.push({ stage, mode, oid });
      stagesByPath.set(entryPath, arr);
    }

    for (const relPath of allPaths) {
      const entries = stagesByPath.get(relPath) ?? [];
      const unmerged = entries.some((e) => e.stage > 0);
      indexLayer[relPath] = {
        present: entries.length > 0,
        entries,
        ...(unmerged ? { unmerged: true } : {}),
      };

      const absPath = path.join(worktreeRoot, ...relPath.split('/'));
      try {
        const stat = fs.lstatSync(absPath);
        if (stat.isSymbolicLink()) {
          const target = fs.readlinkSync(absPath, 'utf8');
          workingLayer[relPath] = {
            kind: 'symlink',
            mode: '120000',
            sha256: sha256Hex(Buffer.from(target, 'utf8')),
          };
        } else if (stat.isFile()) {
          const mode = (stat.mode & 0o111) !== 0 ? '100755' : '100644';
          workingLayer[relPath] = {
            kind: 'regular',
            mode,
            sha256: sha256File(absPath),
          };
        } else {
          workingLayer[relPath] = { kind: 'absent' };
        }
      } catch {
        workingLayer[relPath] = { kind: 'absent' };
      }
    }
  }

  const digest = sha256Hex(
    Buffer.from(
      canonicalizeJsonRfc8785({
        headSha,
        indexLayer,
        workingLayer,
      }),
      'utf8',
    ),
  );

  return {
    headSha,
    indexLayer,
    workingLayer,
    dirtyPaths,
    digest,
  };
}

export async function compareGitLayersWithCheckpoint(
  worktreeRoot: string,
  checkpoint: Pick<ImplementCheckpointRecord, 'headSha' | 'indexLayer' | 'workingLayer'>,
): Promise<{
  headMatched: boolean;
  layersMatched: boolean;
  liveSnapshot: TwoLayerGitSnapshot;
}> {
  const baselinePaths = Array.from(
    new Set([...Object.keys(checkpoint.indexLayer), ...Object.keys(checkpoint.workingLayer)]),
  );
  const liveSnapshot = await captureTwoLayerGitSnapshot(worktreeRoot, baselinePaths);
  const headMatched = liveSnapshot.headSha === checkpoint.headSha;

  // All dirty paths in liveSnapshot must exist in baselinePaths AND all baselinePaths must match
  const allObservedPaths = Array.from(
    new Set([...baselinePaths, ...liveSnapshot.dirtyPaths]),
  ).sort();

  let layersMatched = true;
  for (const p of allObservedPaths) {
    const expIdx = checkpoint.indexLayer[p];
    const actIdx = liveSnapshot.indexLayer[p];
    const expWork = checkpoint.workingLayer[p];
    const actWork = liveSnapshot.workingLayer[p];

    if (
      !expIdx ||
      !actIdx ||
      !expWork ||
      !actWork ||
      canonicalizeJsonRfc8785(expIdx) !== canonicalizeJsonRfc8785(actIdx) ||
      canonicalizeJsonRfc8785(expWork) !== canonicalizeJsonRfc8785(actWork)
    ) {
      layersMatched = false;
      break;
    }
  }

  return {
    headMatched,
    layersMatched,
    liveSnapshot,
  };
}

export function encodeHandoffRef(params: {
  sourceWorktreeId: string;
  changeId: string;
  revision: string;
  checkpointId: string;
  writerGeneration: number;
}): string {
  const payload = {
    sourceWorktreeId: params.sourceWorktreeId,
    changeId: params.changeId,
    revision: params.revision,
    checkpointId: params.checkpointId,
    writerGeneration: params.writerGeneration,
  };
  return Buffer.from(canonicalizeJsonRfc8785(payload), 'utf8').toString('base64url');
}

interface CompletedRecoveryReceipt {
  schemaVersion: 1;
  transactionId: string;
  operation: TransactionJournalRecord['operation'];
  claimKind?: TransactionJournalRecord['claimKind'];
  pauseKind?: TransactionJournalRecord['pauseKind'];
  reapprovalKind?: TransactionJournalRecord['reapprovalKind'];
  changeId: string;
  revision: string;
  fromRevision?: string;
  sourceWorktreeId: string;
  generation: number;
  grantId?: string;
  sourceCheckpointId?: string | null;
  targetCheckpointId?: string | null;
  handoffRef?: string;
  decisionNumber?: number;
  completedAt: string;
}

function getCompletedRecoveryPath(missionSpecGitDir: string, txId: string): string {
  return path.join(missionSpecGitDir, 'recovered-transactions', `${txId}.json`);
}

function readCompletedRecoveryReceipt(
  missionSpecGitDir: string,
  txId: string,
): CompletedRecoveryReceipt | null {
  const p = getCompletedRecoveryPath(missionSpecGitDir, txId);
  if (!fs.existsSync(p)) {
    return null;
  }
  return parseStrictJson<CompletedRecoveryReceipt>(fs.readFileSync(p, 'utf8'), p);
}

function writeCompletedRecoveryReceipt(
  missionSpecGitDir: string,
  receipt: CompletedRecoveryReceipt,
): void {
  const p = getCompletedRecoveryPath(missionSpecGitDir, receipt.transactionId);
  writeTextAtomicSync(p, `${JSON.stringify(receipt, null, 2)}\n`);
}

function writeBothWriterRecords(ws: ResolvedWorkspace, writer: WriterRecord): void {
  const gitWriterPath = path.join(ws.missionSpecGitDir, 'writer.json');
  writeJsonAtomicSync('writer', gitWriterPath, writer);
  if (fs.existsSync(ws.missionSpecRoot)) {
    const runtimeWriterPath = path.join(ws.missionSpecRoot, '.runtime', 'writer.json');
    writeJsonAtomicSync('writer', runtimeWriterPath, writer);
  }
}

function readHandoffsFile(ws: ResolvedWorkspace): HandoffsFile {
  const handoffsPath = path.join(ws.missionSpecGitDir, 'handoffs.json');
  if (!fs.existsSync(handoffsPath)) {
    return {
      schemaVersion: 1,
      sourceWorktreeId: ws.sourceWorktreeId ?? '00000000-0000-4000-8000-000000000000',
      entries: {},
    };
  }
  return readJsonSync<HandoffsFile>('handoffs', handoffsPath);
}

function writeHandoffsFile(ws: ResolvedWorkspace, handoffs: HandoffsFile): void {
  const handoffsPath = path.join(ws.missionSpecGitDir, 'handoffs.json');
  writeJsonAtomicSync('handoffs', handoffsPath, handoffs);
}

/**
 * Verifies whether `actualOwner` matches the intended receiver owner in `journal`,
 * including the A62 single transition from `editState: 'active'` to `editState: 'checkout_stopped'`.
 */
function matchesIntendedReceiverOwner(
  actualOwner: WriterOwner | null,
  journal: TransactionJournalRecord,
): boolean {
  if (!actualOwner) return false;
  if (
    actualOwner.changeId !== journal.changeId ||
    actualOwner.revision !== journal.revision ||
    actualOwner.sessionId !== journal.receiverSessionId ||
    actualOwner.host !== journal.receiverHost ||
    JSON.stringify(actualOwner.sourceCheckout) !== JSON.stringify(journal.sourceCheckout) ||
    (journal.adapterInstanceId !== undefined &&
      actualOwner.adapterInstanceId !== journal.adapterInstanceId)
  ) {
    return false;
  }

  if (actualOwner.editState === 'checkout_stopped') {
    // A62: Require valid firstObservedCheckout different from sourceCheckout
    if (
      !actualOwner.firstObservedCheckout ||
      JSON.stringify(actualOwner.firstObservedCheckout) ===
        JSON.stringify(journal.sourceCheckout)
    ) {
      return false;
    }
  }
  return true;
}

function decodeVerifiedCheckpoint(
  base64Payload: string | undefined,
  expectedSha256: string | undefined,
  changeId: string,
): ImplementCheckpointRecord {
  if (!base64Payload) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Transaction journal for "${changeId}" is missing checkpointPayloadBase64.`,
      { relatedIds: [changeId] },
    );
  }
  const decoded = Buffer.from(base64Payload, 'base64').toString('utf8');
  if (expectedSha256) {
    const actualSha = sha256Hex(Buffer.from(decoded, 'utf8'));
    if (actualSha !== expectedSha256) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Checkpoint payload digest mismatch in transaction journal for "${changeId}".`,
        { relatedIds: [changeId] },
      );
    }
  }
  const parsed = parseStrictJson<ImplementCheckpointRecord>(decoded, 'checkpointPayloadBase64');
  if (
    parsed.schemaVersion !== 1 ||
    parsed.kind !== 'implement' ||
    parsed.changeId !== changeId
  ) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Malformed implement checkpoint payload in transaction journal for "${changeId}".`,
      { relatedIds: [changeId] },
    );
  }
  return parsed;
}

function preserveHistoricalCheckpoint(
  changeDirAbs: string,
  revision: string,
  checkpointId: string,
  rawCheckpointJson: string,
): void {
  const histPath = path.join(
    changeDirAbs,
    'history',
    revision,
    'checkpoints',
    `${checkpointId}.json`,
  );
  writeTextAtomicSync(histPath, rawCheckpointJson);
}

export interface ExecuteRecoverOptions {
  cwd: string;
  changeId: string;
  transactionId: string;
  acceptGitEdits?: boolean;
  prompt: InteractivePromptPort;
}

export interface RecoverResultData {
  transactionId: string;
  operation: TransactionJournalRecord['operation'];
  claimKind?: TransactionJournalRecord['claimKind'];
  pauseKind?: TransactionJournalRecord['pauseKind'];
  reapprovalKind?: TransactionJournalRecord['reapprovalKind'];
  changeId: string;
  revision: string;
  fromRevision?: string;
  phase: 'completed';
  generation: number;
  grantId?: string;
  sourceCheckpointId?: string | null;
  targetCheckpointId?: string | null;
  handoffRef?: string;
  decisionNumber?: number;
  idempotentReplay?: boolean;
}

export async function executeRecover(
  options: ExecuteRecoverOptions,
): Promise<RecoverResultData> {
  const changeId = options.changeId.trim();
  const transactionId = options.transactionId.trim().toLowerCase();
  const acceptGitEdits = Boolean(options.acceptGitEdits);

  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      '"missionspec recover" requires interactive developer confirmation in a terminal.',
      { relatedIds: [changeId] },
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

  const journals = listTransactionJournals(ws.missionSpecGitDir);
  const journal = journals.find((j) => j.transactionId.toLowerCase() === transactionId);

  // Check for idempotent replay of an already-completed recovery transaction
  if (!journal) {
    const completed = readCompletedRecoveryReceipt(ws.missionSpecGitDir, transactionId);
    if (completed && completed.changeId === changeId) {
      if (completed.sourceWorktreeId !== ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Transaction ${transactionId} belongs to worktree ${completed.sourceWorktreeId}, not ${ws.sourceWorktreeId}.`,
          { relatedIds: [changeId] },
        );
      }
      const confirmed = await options.prompt.confirm(
        `Confirm idempotent recovery replay for "${changeId}" (transaction ${transactionId})`,
      );
      if (!confirmed) {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          'Recovery replay cancelled by developer.',
        );
      }
      return {
        transactionId: completed.transactionId,
        operation: completed.operation,
        ...(completed.claimKind ? { claimKind: completed.claimKind } : {}),
        ...(completed.pauseKind ? { pauseKind: completed.pauseKind } : {}),
        ...(completed.reapprovalKind ? { reapprovalKind: completed.reapprovalKind } : {}),
        changeId: completed.changeId,
        revision: completed.revision,
        ...(completed.fromRevision ? { fromRevision: completed.fromRevision } : {}),
        phase: 'completed',
        generation: completed.generation,
        ...(completed.grantId ? { grantId: completed.grantId } : {}),
        ...(completed.sourceCheckpointId !== undefined
          ? { sourceCheckpointId: completed.sourceCheckpointId }
          : {}),
        ...(completed.targetCheckpointId !== undefined
          ? { targetCheckpointId: completed.targetCheckpointId }
          : {}),
        ...(completed.handoffRef ? { handoffRef: completed.handoffRef } : {}),
        ...(completed.decisionNumber !== undefined
          ? { decisionNumber: completed.decisionNumber }
          : {}),
        idempotentReplay: true,
      };
    }

    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `No pending transaction journal with ID "${transactionId}" found for change "${changeId}".`,
      { relatedIds: [changeId] },
    );
  }

  if (journal.changeId !== changeId) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Transaction ${transactionId} belongs to change "${journal.changeId}", not "${changeId}".`,
      { relatedIds: [changeId, journal.changeId] },
    );
  }

  if (journal.operation === 'archive') {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Use "missionspec archive recover <finish|rollback>" to recover an Archive transaction.',
      { relatedIds: [changeId] },
    );
  }

  const changeDirRel = `.missionspec/changes/${changeId}`;
  const changeDirAbs = ws.resolveSafeRelativePath(changeDirRel, '.missionspec/changes');

  // =========================================================================
  // 1. CLAIM RECOVERY (first, handoff, takeover: A20, A23, A32, A62)
  // =========================================================================
  if (journal.operation === 'claim') {
    const claimKind = journal.claimKind ?? 'first';

    const verifyClaimState = async () => {
      assertWriteCompatibility(ws);
      if (journal.sourceWorktreeId !== ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Claim transaction ${transactionId} belongs to worktree ${journal.sourceWorktreeId}, not ${ws.sourceWorktreeId}.`,
          { relatedIds: [changeId] },
        );
      }

      const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
      if (JSON.stringify(liveCheckout) !== JSON.stringify(journal.sourceCheckout)) {
        throw new MissionSpecError(
          'HANDOFF_CHECKOUT_MISMATCH',
          `Claim transaction ${transactionId} is bound to checkout ${JSON.stringify(journal.sourceCheckout)}, not ${JSON.stringify(liveCheckout)}.`,
          {
            relatedIds: [changeId],
            data: {
              expectedCheckout: journal.sourceCheckout,
              actualCheckout: liveCheckout,
            },
          },
        );
      }

      if (
        !journal.grantId ||
        !journal.receiverHost ||
        !journal.receiverSessionId
      ) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Claim transaction ${transactionId} is missing required receiver or grantId fields.`,
          { relatedIds: [changeId] },
        );
      }

      const approvalPath = path.join(changeDirAbs, 'approval.json');
      if (!fs.existsSync(approvalPath)) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Approval record is missing for change "${changeId}" during claim recovery.`,
          { relatedIds: [changeId] },
        );
      }
      const approval = readJsonSync<ApprovalRecord>('approval', approvalPath);
      if (approval.revision !== journal.revision) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Approved revision (${approval.revision}) no longer matches claim journal revision (${journal.revision}).`,
          { relatedIds: [changeId] },
        );
      }

      const writer = readVerifiedWriterRecord(ws, false);
      const priorGen = journal.expectedPriorGeneration ?? journal.expectedGeneration - 1;

      const isPriorState =
        writer.generation === priorGen &&
        JSON.stringify(writer.owner) === JSON.stringify(journal.expectedOwner);
      const isIntendedState =
        writer.generation === journal.expectedGeneration &&
        matchesIntendedReceiverOwner(writer.owner, journal);

      if (!isPriorState && !isIntendedState) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Writer state (generation ${writer.generation}) does not match prior (${priorGen}) or intended (${journal.expectedGeneration}) claim state.`,
          { relatedIds: [changeId] },
        );
      }

      if (claimKind === 'first') {
        const progressPath = path.join(changeDirAbs, 'progress.json');
        if (fs.existsSync(progressPath)) {
          const progress = readJsonSync<ProgressRecord>('progress', progressPath);
          if (progress.implementationStarted) {
            const m = progress.implementationStarted;
            if (
              m.firstGrantId !== journal.grantId ||
              m.sourceWorktreeId !== journal.sourceWorktreeId ||
              m.firstRevision !== journal.revision ||
              m.firstGeneration !== journal.expectedGeneration
            ) {
              throw new MissionSpecError(
                'RECOVERY_REQUIRED',
                `Existing implementationStarted marker in progress.json conflicts with first-claim journal ${transactionId}.`,
                { path: `${changeDirRel}/progress.json`, relatedIds: [changeId] },
              );
            }
          }
        }
      } else if (claimKind === 'handoff') {
        if (!journal.sourceCheckpointId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Handoff claim journal ${transactionId} is missing sourceCheckpointId.`,
            { relatedIds: [changeId] },
          );
        }
        const handoffs = readHandoffsFile(ws);
        const existingRes = handoffs.entries[changeId];
        if (existingRes && existingRes.checkpointId !== journal.sourceCheckpointId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Handoff reservation for "${changeId}" points to ${existingRes.checkpointId}, expected ${journal.sourceCheckpointId}.`,
            { relatedIds: [changeId] },
          );
        }
      } else if (claimKind === 'takeover') {
        // A32: Verify previousGrantId and shutdownProofId
        if (!journal.previousGrantId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Takeover journal ${transactionId} is missing previousGrantId.`,
            { relatedIds: [changeId] },
          );
        }
        const prevGrantPath = path.join(ws.missionSpecGitDir, 'grants', `${priorGen}.json`);
        if (!fs.existsSync(prevGrantPath)) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Prior grant receipt for generation ${priorGen} is missing during takeover recovery.`,
            { relatedIds: [changeId] },
          );
        }
        const prevGrant = readJsonSync<GrantReceiptRecord>('grant-receipt', prevGrantPath);
        if (prevGrant.grantId !== journal.previousGrantId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Prior grant receipt ID (${prevGrant.grantId}) does not match takeover journal previousGrantId (${journal.previousGrantId}).`,
            { relatedIds: [changeId] },
          );
        }

        if (journal.shutdownProofId) {
          const proof = readShutdownProof(ws.missionSpecGitDir, journal.shutdownProofId);
          if (
            !proof ||
            proof.generation !== priorGen ||
            proof.changeId !== changeId
          ) {
            throw new MissionSpecError(
              'RECOVERY_REQUIRED',
              `Independent shutdown proof ${journal.shutdownProofId} is missing or mismatched for takeover recovery.`,
              { relatedIds: [changeId] },
            );
          }
        }

        if (journal.checkpointPayloadBase64) {
          const baselineCp = decodeVerifiedCheckpoint(
            journal.checkpointPayloadBase64,
            journal.checkpointSha256,
            changeId,
          );
          const cmp = await compareGitLayersWithCheckpoint(ws.worktreeRoot, baselineCp);
          if (!cmp.headMatched || !cmp.layersMatched) {
            throw new MissionSpecError(
              'RECOVERY_REQUIRED',
              `Git working tree or index drifted from reviewed takeover baseline for "${changeId}".`,
              { relatedIds: [changeId] },
            );
          }
        }
      }

      return { writer };
    };

    await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      verifyClaimState,
    );

    const confirmed = await options.prompt.confirm(
      `Confirm completion of interrupted ${claimKind} claim transaction ${transactionId} for "${changeId}" (generation ${journal.expectedGeneration})`,
    );
    if (!confirmed) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Claim recovery for "${changeId}" was cancelled by the developer.`,
        { relatedIds: [changeId] },
      );
    }

    return await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      async () => {
        const { writer } = await verifyClaimState();
        const now = new Date().toISOString();

        if (claimKind === 'first') {
          const progressPath = path.join(changeDirAbs, 'progress.json');
          const existingProgress = fs.existsSync(progressPath)
            ? readJsonSync<ProgressRecord>('progress', progressPath)
            : null;
          const nextProgress: ProgressRecord = {
            schemaVersion: 1,
            changeId,
            revision: journal.revision,
            implementationStarted: existingProgress?.implementationStarted ?? {
              firstGrantId: journal.grantId!,
              sourceWorktreeId: journal.sourceWorktreeId,
              firstRevision: journal.revision,
              firstGeneration: journal.expectedGeneration,
              startedAt: now,
            },
            tasks: existingProgress?.tasks ?? {},
          };
          writeJsonAtomicSync('progress', progressPath, nextProgress);
        }

        if (claimKind === 'takeover' && journal.checkpointPayloadBase64) {
          const baselineCp = decodeVerifiedCheckpoint(
            journal.checkpointPayloadBase64,
            journal.checkpointSha256,
            changeId,
          );
          writeJsonAtomicSync(
            'checkpoint',
            path.join(changeDirAbs, 'checkpoint.json'),
            baselineCp,
          );
        }

        // Preserve checkout_stopped if writer was already published and stopped (A62)
        const preserveStoppedOwner =
          writer.generation === journal.expectedGeneration &&
          writer.owner &&
          writer.owner.editState === 'checkout_stopped'
            ? writer.owner
            : null;

        const targetOwner: WriterOwner = preserveStoppedOwner ?? {
          changeId,
          sessionId: journal.receiverSessionId!,
          host: journal.receiverHost!,
          revision: journal.revision,
          sourceCheckout: journal.sourceCheckout,
          editState: 'active',
          acquiredAt: writer.owner?.acquiredAt ?? now,
          ...(journal.adapterInstanceId
            ? { adapterInstanceId: journal.adapterInstanceId }
            : {}),
        };

        writeBothWriterRecords(ws, {
          schemaVersion: 1,
          sourceWorktreeId: journal.sourceWorktreeId,
          generation: journal.expectedGeneration,
          owner: targetOwner,
        });

        if (claimKind === 'handoff') {
          const handoffs = readHandoffsFile(ws);
          if (handoffs.entries[changeId]) {
            delete handoffs.entries[changeId];
            writeHandoffsFile(ws, handoffs);
          }
        }

        // Write immutable A37 grant receipt
        const grantReceiptPath = path.join(
          ws.missionSpecGitDir,
          'grants',
          `${journal.expectedGeneration}.json`,
        );
        if (!fs.existsSync(grantReceiptPath)) {
          const grantReceipt: GrantReceiptRecord = {
            schemaVersion: 1,
            transactionId,
            claimKind,
            grantId: journal.grantId!,
            sourceWorktreeId: journal.sourceWorktreeId,
            sourceCheckout: journal.sourceCheckout,
            generation: journal.expectedGeneration,
            changeId,
            revision: journal.revision,
            receiverHost: journal.receiverHost!,
            receiverSessionId: journal.receiverSessionId!,
            ...(journal.adapterInstanceId
              ? { adapterInstanceId: journal.adapterInstanceId }
              : {}),
            issuedAt: now,
          };
          writeJsonAtomicSync('grant-receipt', grantReceiptPath, grantReceipt);
        }

        writeCompletedRecoveryReceipt(ws.missionSpecGitDir, {
          schemaVersion: 1,
          transactionId,
          operation: 'claim',
          claimKind,
          changeId,
          revision: journal.revision,
          sourceWorktreeId: journal.sourceWorktreeId,
          generation: journal.expectedGeneration,
          grantId: journal.grantId,
          sourceCheckpointId: journal.sourceCheckpointId ?? null,
          completedAt: now,
        });

        retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

        return {
          transactionId,
          operation: 'claim',
          claimKind,
          changeId,
          revision: journal.revision,
          phase: 'completed',
          generation: journal.expectedGeneration,
          grantId: journal.grantId,
          ...(journal.sourceCheckpointId
            ? { sourceCheckpointId: journal.sourceCheckpointId }
            : {}),
        };
      },
    );
  }

  // =========================================================================
  // 2. PAUSE RECOVERY (sender, capture_release + A24, A28, A35, A50, A53)
  // =========================================================================
  if (journal.operation === 'pause') {
    const pauseKind = journal.pauseKind ?? 'sender';

    const evaluatePauseState = async () => {
      assertWriteCompatibility(ws);
      if (journal.sourceWorktreeId !== ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Pause transaction ${transactionId} belongs to worktree ${journal.sourceWorktreeId}, not ${ws.sourceWorktreeId}.`,
          { relatedIds: [changeId] },
        );
      }

      const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
      if (JSON.stringify(liveCheckout) !== JSON.stringify(journal.sourceCheckout)) {
        throw new MissionSpecError(
          'HANDOFF_CHECKOUT_MISMATCH',
          `Pause transaction ${transactionId} is bound to checkout ${JSON.stringify(journal.sourceCheckout)}, not ${JSON.stringify(liveCheckout)}.`,
          {
            relatedIds: [changeId],
            data: {
              expectedCheckout: journal.sourceCheckout,
              actualCheckout: liveCheckout,
            },
          },
        );
      }

      // Verify shutdown evidence (shutdownReceiptId for sender, shutdownProofId for capture_release)
      if (pauseKind === 'sender') {
        if (!journal.shutdownReceiptId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Sender Pause journal ${transactionId} is missing shutdownReceiptId.`,
            { relatedIds: [changeId] },
          );
        }
        const receipt = readShutdownReceipt(ws.missionSpecGitDir, journal.shutdownReceiptId);
        if (
          !receipt ||
          receipt.changeId !== changeId ||
          receipt.generation !== journal.expectedGeneration ||
          receipt.sourceWorktreeId !== ws.sourceWorktreeId
        ) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Shutdown receipt ${journal.shutdownReceiptId} is missing or invalid for Pause recovery.`,
            { relatedIds: [changeId] },
          );
        }
      } else {
        if (!journal.shutdownProofId) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Capture-release Pause journal ${transactionId} is missing shutdownProofId.`,
            { relatedIds: [changeId] },
          );
        }
        const proof = readShutdownProof(ws.missionSpecGitDir, journal.shutdownProofId);
        if (
          !proof ||
          proof.changeId !== changeId ||
          proof.generation !== journal.expectedGeneration ||
          proof.sourceWorktreeId !== ws.sourceWorktreeId
        ) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Independent shutdown proof ${journal.shutdownProofId} is missing or invalid for Pause recovery.`,
            { relatedIds: [changeId] },
          );
        }
      }

      // Decode initial checkpoint C from checkpointPayloadBase64 (A28)
      const checkpointC = decodeVerifiedCheckpoint(
        journal.checkpointPayloadBase64,
        journal.checkpointSha256,
        changeId,
      );
      const rawCheckpointC = Buffer.from(
        journal.checkpointPayloadBase64!,
        'base64',
      ).toString('utf8');

      // Check writer ownership/generation consistency
      const writer = readVerifiedWriterRecord(ws, false);
      if (writer.generation !== journal.expectedGeneration) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Writer generation (${writer.generation}) does not match Pause journal generation (${journal.expectedGeneration}).`,
          { relatedIds: [changeId] },
        );
      }
      if (
        writer.owner !== null &&
        (!journal.expectedOwner ||
          JSON.stringify(writer.owner) !== JSON.stringify(journal.expectedOwner))
      ) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Current writer owner does not match Pause journal expectedOwner for "${changeId}".`,
          { relatedIds: [changeId] },
        );
      }

      // Verify plan draftDigest and approval have not drifted since Pause preparation (A50)
      const currentDigests = computeChangeDigests(changeDirAbs);
      if (currentDigests.draftDigest !== checkpointC.observedDraftDigest) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Plan draft digest changed during interrupted Pause (${currentDigests.draftDigest} !== ${checkpointC.observedDraftDigest}).`,
          { relatedIds: [changeId] },
        );
      }

      const approvalPath = path.join(changeDirAbs, 'approval.json');
      const approval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath)
        : null;
      if (!approval || approval.revision !== journal.revision) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Approval record revision does not match Pause journal revision (${journal.revision}).`,
          { relatedIds: [changeId] },
        );
      }

      // Determine latest reviewed checkpoint (either C or the last confirmed decision D/E in journal.decisions)
      const decisions = journal.decisions ?? [];
      const latestDecision =
        decisions.length > 0 ? decisions[decisions.length - 1]! : null;
      const latestCheckpoint = latestDecision
        ? decodeVerifiedCheckpoint(
            latestDecision.checkpointBytesBase64,
            undefined,
            changeId,
          )
        : checkpointC;

      const cmp = await compareGitLayersWithCheckpoint(ws.worktreeRoot, latestCheckpoint);
      if (!cmp.headMatched) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Git HEAD moved during interrupted Pause (${cmp.liveSnapshot.headSha} !== ${latestCheckpoint.headSha}); inspect recovery state.`,
          { relatedIds: [changeId] },
        );
      }

      return {
        checkpointC,
        rawCheckpointC,
        decisions,
        latestDecision,
        latestCheckpoint,
        gitDrifted: !cmp.layersMatched,
        liveSnapshot: cmp.liveSnapshot,
      };
    };

    const pre = await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      evaluatePauseState,
    );

    if (pre.gitDrifted && !acceptGitEdits) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Git index or working-tree layers changed since checkpoint ${pre.latestCheckpoint.checkpointId}. Run "missionspec recover ${changeId} --transaction ${transactionId} --accept-git-edits" to review and confirm.`,
        { relatedIds: [changeId, pre.latestCheckpoint.checkpointId] },
      );
    }

    const promptMsg = pre.gitDrifted
      ? `Review and accept Git layer edits since checkpoint ${pre.latestCheckpoint.checkpointId} for Pause transaction ${transactionId} on "${changeId}"`
      : `Confirm completion of interrupted Pause transaction ${transactionId} for "${changeId}"`;

    const confirmed = await options.prompt.confirm(promptMsg);
    if (!confirmed) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Pause recovery for "${changeId}" was cancelled by the developer.`,
        { relatedIds: [changeId] },
      );
    }

    return await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      async () => {
        const post = await evaluatePauseState();
        const priorDecisionCount = pre.decisions.length;

        if (post.decisions.length !== priorDecisionCount) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'A competing recovery decision was recorded while confirmation was open.',
            { relatedIds: [changeId] },
          );
        }

        if (post.liveSnapshot.digest !== pre.liveSnapshot.digest) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'Git index or working-tree files changed while the confirmation prompt was open; re-run recovery to review the new comparison.',
            { relatedIds: [changeId] },
          );
        }

        let finalCp = post.latestCheckpoint;
        let finalRawCp = post.latestDecision
          ? Buffer.from(post.latestDecision.checkpointBytesBase64, 'base64').toString('utf8')
          : post.rawCheckpointC;
        let finalDecisionNumber = post.latestDecision?.decisionNumber;

        // If Git layers drifted and developer confirmed --accept-git-edits, append a numbered decision (A50, A53)
        if (post.gitDrifted) {
          const nextDecisionNumber = (post.latestDecision?.decisionNumber ?? 0) + 1;
          const targetCheckpointId = crypto.randomUUID().toLowerCase();
          const successorCp: ImplementCheckpointRecord = {
            ...post.latestCheckpoint,
            checkpointId: targetCheckpointId,
            parentCheckpointId: post.latestCheckpoint.checkpointId,
            indexLayer: post.liveSnapshot.indexLayer,
            workingLayer: post.liveSnapshot.workingLayer,
            createdAt: new Date().toISOString(),
          };
          const successorRaw = `${JSON.stringify(successorCp, null, 2)}\n`;
          const reservationEntry: HandoffReservationEntry = {
            checkpointId: targetCheckpointId,
            revision: successorCp.revision,
            writerGeneration: successorCp.writerGeneration,
            savedHead: successorCp.headSha,
            sourceCheckout: successorCp.sourceCheckout,
            requiresReapproval: successorCp.requiresReapproval,
            protectedPaths: post.liveSnapshot.dirtyPaths,
            taskPaths: post.liveSnapshot.dirtyPaths,
          };

          const decision: NumberedGitDecision = {
            decisionNumber: nextDecisionNumber,
            priorDecisionNumber: post.latestDecision?.decisionNumber ?? 0,
            reviewedGitDigest: post.liveSnapshot.digest,
            targetCheckpointId,
            checkpointBytesBase64: Buffer.from(successorRaw, 'utf8').toString('base64'),
            reservationEntry,
          };

          journal.decisions = [...(journal.decisions ?? []), decision];
          journal.sourceCheckpointId = post.checkpointC.checkpointId;
          journal.targetCheckpointId = targetCheckpointId;
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('recover_pause_after_decision_recorded');

          finalCp = successorCp;
          finalRawCp = successorRaw;
          finalDecisionNumber = nextDecisionNumber;
        }

        // Preserve C and any intermediate confirmed checkpoints in history/<revision>/checkpoints/
        if ((journal.decisions?.length ?? 0) > 0) {
          preserveHistoricalCheckpoint(
            changeDirAbs,
            journal.revision,
            post.checkpointC.checkpointId,
            post.rawCheckpointC,
          );
          for (let i = 0; i < (journal.decisions?.length ?? 0) - 1; i++) {
            const d = journal.decisions![i]!;
            const rawD = Buffer.from(d.checkpointBytesBase64, 'base64').toString('utf8');
            preserveHistoricalCheckpoint(
              changeDirAbs,
              journal.revision,
              d.targetCheckpointId,
              rawD,
            );
          }
        }

        // 1. Publish final checkpoint (preserving exact bytes of C when no decisions were added, A28)
        const cpPath = path.join(changeDirAbs, 'checkpoint.json');
        writeTextAtomicSync(cpPath, finalRawCp);
        journal.phase = 'checkpoint_published';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_pause_after_successor_published');

        // 2. Record reservation for finalCp in handoffs.json
        const handoffs = readHandoffsFile(ws);
        const dirtyForFinal = Array.from(
          new Set([
            ...Object.keys(finalCp.indexLayer),
            ...Object.keys(finalCp.workingLayer),
          ]),
        ).sort();
        handoffs.entries[changeId] = {
          checkpointId: finalCp.checkpointId,
          revision: finalCp.revision,
          writerGeneration: finalCp.writerGeneration,
          savedHead: finalCp.headSha,
          sourceCheckout: finalCp.sourceCheckout,
          requiresReapproval: finalCp.requiresReapproval,
          protectedPaths: dirtyForFinal,
          taskPaths: dirtyForFinal,
        };
        writeHandoffsFile(ws, handoffs);
        journal.phase = 'reservation_recorded';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_pause_after_reservation_replaced');

        // 3. Release writer owner once at expectedGeneration
        const currentWriter = readVerifiedWriterRecord(ws, false);
        if (currentWriter.owner !== null) {
          writeBothWriterRecords(ws, {
            schemaVersion: 1,
            sourceWorktreeId: currentWriter.sourceWorktreeId,
            generation: journal.expectedGeneration,
            owner: null,
          });
        }
        journal.phase = 'writer_released';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_pause_after_writer_released');

        const handoffRef = encodeHandoffRef({
          sourceWorktreeId: journal.sourceWorktreeId,
          changeId,
          revision: finalCp.revision,
          checkpointId: finalCp.checkpointId,
          writerGeneration: finalCp.writerGeneration,
        });

        writeCompletedRecoveryReceipt(ws.missionSpecGitDir, {
          schemaVersion: 1,
          transactionId,
          operation: 'pause',
          pauseKind,
          changeId,
          revision: finalCp.revision,
          sourceWorktreeId: journal.sourceWorktreeId,
          generation: journal.expectedGeneration,
          sourceCheckpointId: post.checkpointC.checkpointId,
          targetCheckpointId: finalCp.checkpointId,
          handoffRef,
          ...(finalDecisionNumber !== undefined
            ? { decisionNumber: finalDecisionNumber }
            : {}),
          completedAt: new Date().toISOString(),
        });

        retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

        return {
          transactionId,
          operation: 'pause',
          pauseKind,
          changeId,
          revision: finalCp.revision,
          phase: 'completed',
          generation: journal.expectedGeneration,
          sourceCheckpointId: post.checkpointC.checkpointId,
          targetCheckpointId: finalCp.checkpointId,
          handoffRef,
          ...(finalDecisionNumber !== undefined
            ? { decisionNumber: finalDecisionNumber }
            : {}),
        };
      },
    );
  }

  // =========================================================================
  // 3. REAPPROVAL RECOVERY (A21, A39, A60)
  // =========================================================================
  if (journal.operation === 'reapproval') {
    const evaluateReapprovalState = async () => {
      assertWriteCompatibility(ws);
      if (journal.sourceWorktreeId !== ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Reapproval transaction ${transactionId} belongs to worktree ${journal.sourceWorktreeId}, not ${ws.sourceWorktreeId}.`,
          { relatedIds: [changeId] },
        );
      }

      const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
      if (JSON.stringify(liveCheckout) !== JSON.stringify(journal.sourceCheckout)) {
        throw new MissionSpecError(
          'HANDOFF_CHECKOUT_MISMATCH',
          `Reapproval transaction ${transactionId} is bound to checkout ${JSON.stringify(journal.sourceCheckout)}, not ${JSON.stringify(liveCheckout)}.`,
          {
            relatedIds: [changeId],
            data: {
              expectedCheckout: journal.sourceCheckout,
              actualCheckout: liveCheckout,
            },
          },
        );
      }

      // Verify current plan still validates and matches journal.revision (R2 or restored R1)
      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      if (!val.valid || val.revision !== journal.revision) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Plan revision (${val.revision ?? 'invalid'}) no longer matches reapproval journal revision (${journal.revision}).`,
          { relatedIds: [changeId] },
        );
      }

      const writer = readVerifiedWriterRecord(ws, false);
      if (writer.owner !== null || writer.generation !== journal.expectedGeneration) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Writer state does not match free writer at generation ${journal.expectedGeneration} during reapproval recovery.`,
          { relatedIds: [changeId] },
        );
      }

      const intendedCp = decodeVerifiedCheckpoint(
        journal.checkpointPayloadBase64,
        journal.checkpointSha256,
        changeId,
      );
      const rawIntendedCp = Buffer.from(
        journal.checkpointPayloadBase64!,
        'base64',
      ).toString('utf8');

      const decisions = journal.decisions ?? [];
      const latestDecision =
        decisions.length > 0 ? decisions[decisions.length - 1]! : null;
      const latestCheckpoint = latestDecision
        ? decodeVerifiedCheckpoint(
            latestDecision.checkpointBytesBase64,
            undefined,
            changeId,
          )
        : intendedCp;

      const cmp = await compareGitLayersWithCheckpoint(ws.worktreeRoot, latestCheckpoint);
      if (!cmp.headMatched) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Git HEAD moved during interrupted reapproval (${cmp.liveSnapshot.headSha} !== ${latestCheckpoint.headSha}).`,
          { relatedIds: [changeId] },
        );
      }

      return {
        intendedCp,
        rawIntendedCp,
        decisions,
        latestDecision,
        latestCheckpoint,
        gitDrifted: !cmp.layersMatched,
        liveSnapshot: cmp.liveSnapshot,
      };
    };

    const pre = await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      evaluateReapprovalState,
    );

    if (pre.gitDrifted && !acceptGitEdits) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Git layers changed during interrupted reapproval. Run "missionspec recover ${changeId} --transaction ${transactionId} --accept-git-edits" to review and confirm.`,
        { relatedIds: [changeId, pre.latestCheckpoint.checkpointId] },
      );
    }

    const confirmed = await options.prompt.confirm(
      pre.gitDrifted
        ? `Confirm new Git staging/working edits during reapproval recovery for "${changeId}" (revision ${journal.revision})`
        : `Confirm completion of interrupted reapproval recovery for "${changeId}" (revision ${journal.revision})`,
    );
    if (!confirmed) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Reapproval recovery for "${changeId}" was cancelled by the developer.`,
        { relatedIds: [changeId] },
      );
    }

    return await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      async () => {
        const post = await evaluateReapprovalState();
        if (post.decisions.length !== pre.decisions.length) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'A competing reapproval recovery decision was recorded while confirmation was open.',
            { relatedIds: [changeId] },
          );
        }
        if (post.liveSnapshot.digest !== pre.liveSnapshot.digest) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'Git layers changed while the confirmation prompt was open; re-run recovery.',
            { relatedIds: [changeId] },
          );
        }

        let finalCp = post.latestCheckpoint;
        let finalRawCp = post.latestDecision
          ? Buffer.from(post.latestDecision.checkpointBytesBase64, 'base64').toString('utf8')
          : post.rawIntendedCp;
        let finalDecisionNumber = post.latestDecision?.decisionNumber;

        if (post.gitDrifted) {
          const nextDecisionNumber = (post.latestDecision?.decisionNumber ?? 0) + 1;
          const targetCheckpointId = crypto.randomUUID().toLowerCase();
          const successorCp: ImplementCheckpointRecord = {
            ...post.latestCheckpoint,
            checkpointId: targetCheckpointId,
            parentCheckpointId: post.latestCheckpoint.checkpointId,
            indexLayer: post.liveSnapshot.indexLayer,
            workingLayer: post.liveSnapshot.workingLayer,
            createdAt: new Date().toISOString(),
          };
          const successorRaw = `${JSON.stringify(successorCp, null, 2)}\n`;
          const decision: NumberedGitDecision = {
            decisionNumber: nextDecisionNumber,
            priorDecisionNumber: post.latestDecision?.decisionNumber ?? 0,
            reviewedGitDigest: post.liveSnapshot.digest,
            targetCheckpointId,
            checkpointBytesBase64: Buffer.from(successorRaw, 'utf8').toString('base64'),
          };
          journal.decisions = [...(journal.decisions ?? []), decision];
          journal.targetCheckpointId = targetCheckpointId;
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('recover_reapproval_after_decision_recorded');

          finalCp = successorCp;
          finalRawCp = successorRaw;
          finalDecisionNumber = nextDecisionNumber;
        }

        if ((journal.decisions?.length ?? 0) > 0) {
          preserveHistoricalCheckpoint(
            changeDirAbs,
            journal.revision,
            post.intendedCp.checkpointId,
            post.rawIntendedCp,
          );
          for (let i = 0; i < (journal.decisions?.length ?? 0) - 1; i++) {
            const d = journal.decisions![i]!;
            const rawD = Buffer.from(d.checkpointBytesBase64, 'base64').toString('utf8');
            preserveHistoricalCheckpoint(
              changeDirAbs,
              journal.revision,
              d.targetCheckpointId,
              rawD,
            );
          }
        }

        // 1. Publish checkpoint.json
        writeTextAtomicSync(path.join(changeDirAbs, 'checkpoint.json'), finalRawCp);
        journal.phase = 'checkpoint_published';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_reapproval_after_checkpoint_published');

        // 2. Replace reservation in handoffs.json
        const handoffs = readHandoffsFile(ws);
        const dirtyPaths = Array.from(
          new Set([
            ...Object.keys(finalCp.indexLayer),
            ...Object.keys(finalCp.workingLayer),
          ]),
        ).sort();
        handoffs.entries[changeId] = {
          checkpointId: finalCp.checkpointId,
          revision: journal.revision,
          writerGeneration: journal.expectedGeneration,
          savedHead: finalCp.headSha,
          sourceCheckout: journal.sourceCheckout,
          requiresReapproval: false,
          protectedPaths: dirtyPaths,
          taskPaths: dirtyPaths,
        };
        writeHandoffsFile(ws, handoffs);
        journal.phase = 'reservation_replaced';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_reapproval_after_reservation_replaced');

        // 3. Ensure progress.json is updated for new revision when fromRevision !== revision (A16, A21)
        const progressPath = path.join(changeDirAbs, 'progress.json');
        if (fs.existsSync(progressPath)) {
          const existingProg = readJsonSync<ProgressRecord>('progress', progressPath);
          if (existingProg.revision !== journal.revision) {
            const tasksFile = readJsonSync<TasksFile>(
              'tasks',
              path.join(changeDirAbs, 'tasks.json'),
            );
            const now = new Date().toISOString();
            const resetTasks: ProgressRecord['tasks'] = {};
            for (const t of tasksFile.tasks) {
              resetTasks[t.id] = { state: 'pending', updatedAt: now };
            }
            writeJsonAtomicSync('progress', progressPath, {
              schemaVersion: 1,
              changeId,
              revision: journal.revision,
              ...(existingProg.implementationStarted
                ? { implementationStarted: existingProg.implementationStarted }
                : {}),
              tasks: resetTasks,
            });
          }
        }

        // 4. Publish approval.json last (preserving staged bytes if present in journal.entries)
        const approvalPath = path.join(changeDirAbs, 'approval.json');
        const approvalEntry = journal.entries.find((e) =>
          e.path.endsWith('/approval.json'),
        );
        if (approvalEntry?.stagingPath && fs.existsSync(approvalEntry.stagingPath)) {
          const stagedApproval = fs.readFileSync(approvalEntry.stagingPath, 'utf8');
          writeTextAtomicSync(approvalPath, stagedApproval);
        } else {
          const existingApproval = fs.existsSync(approvalPath)
            ? readJsonSync<ApprovalRecord>('approval', approvalPath)
            : null;
          if (!existingApproval || existingApproval.revision !== journal.revision) {
            const actorLabel = await resolveGitUserName(ws.worktreeRoot);
            const newApproval: ApprovalRecord = {
              schemaVersion: 1,
              changeId,
              revision: journal.revision,
              approvedAt: new Date().toISOString(),
              actorLabel,
              ...(journal.reapprovalKind
                ? {
                    reapprovalKind: journal.reapprovalKind,
                    transactionId,
                    sourceCheckpointId: journal.sourceCheckpointId ?? undefined,
                    targetCheckpointId: finalCp.checkpointId,
                  }
                : {}),
            };
            writeJsonAtomicSync('approval', approvalPath, newApproval);
          }
        }

        if (
          journal.reapprovalKind === 'restored_revision' &&
          journal.sourceCheckpointId
        ) {
          const reapprovalHistPath = path.join(
            changeDirAbs,
            'history',
            journal.revision,
            'reapprovals',
            `${journal.sourceCheckpointId}.json`,
          );
          const currentApp = readJsonSync<ApprovalRecord>('approval', approvalPath);
          writeJsonAtomicSync('approval', reapprovalHistPath, {
            ...currentApp,
            reapprovalKind: 'restored_revision',
            transactionId,
            sourceCheckpointId: journal.sourceCheckpointId,
            targetCheckpointId: finalCp.checkpointId,
          });
        }

        journal.phase = 'approval_published';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_reapproval_after_approval_published');

        const handoffRef = encodeHandoffRef({
          sourceWorktreeId: journal.sourceWorktreeId,
          changeId,
          revision: journal.revision,
          checkpointId: finalCp.checkpointId,
          writerGeneration: journal.expectedGeneration,
        });

        writeCompletedRecoveryReceipt(ws.missionSpecGitDir, {
          schemaVersion: 1,
          transactionId,
          operation: 'reapproval',
          ...(journal.reapprovalKind ? { reapprovalKind: journal.reapprovalKind } : {}),
          changeId,
          revision: journal.revision,
          ...(journal.fromRevision ? { fromRevision: journal.fromRevision } : {}),
          sourceWorktreeId: journal.sourceWorktreeId,
          generation: journal.expectedGeneration,
          sourceCheckpointId: journal.sourceCheckpointId ?? null,
          targetCheckpointId: finalCp.checkpointId,
          handoffRef,
          ...(finalDecisionNumber !== undefined
            ? { decisionNumber: finalDecisionNumber }
            : {}),
          completedAt: new Date().toISOString(),
        });

        retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

        return {
          transactionId,
          operation: 'reapproval',
          ...(journal.reapprovalKind ? { reapprovalKind: journal.reapprovalKind } : {}),
          changeId,
          revision: journal.revision,
          ...(journal.fromRevision ? { fromRevision: journal.fromRevision } : {}),
          phase: 'completed',
          generation: journal.expectedGeneration,
          sourceCheckpointId: journal.sourceCheckpointId ?? null,
          targetCheckpointId: finalCp.checkpointId,
          handoffRef,
          ...(finalDecisionNumber !== undefined
            ? { decisionNumber: finalDecisionNumber }
            : {}),
        };
      },
    );
  }

  // =========================================================================
  // 4. RECONCILE RECOVERY (A33, A56)
  // =========================================================================
  if (journal.operation === 'reconcile') {
    const evaluateReconcileState = async () => {
      assertWriteCompatibility(ws);
      if (journal.sourceWorktreeId !== ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Reconcile transaction ${transactionId} belongs to worktree ${journal.sourceWorktreeId}, not ${ws.sourceWorktreeId}.`,
          { relatedIds: [changeId] },
        );
      }

      const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
      if (JSON.stringify(liveCheckout) !== JSON.stringify(journal.sourceCheckout)) {
        throw new MissionSpecError(
          'HANDOFF_CHECKOUT_MISMATCH',
          `Reconcile transaction ${transactionId} is bound to checkout ${JSON.stringify(journal.sourceCheckout)}, not ${JSON.stringify(liveCheckout)}.`,
          {
            relatedIds: [changeId],
            data: {
              expectedCheckout: journal.sourceCheckout,
              actualCheckout: liveCheckout,
            },
          },
        );
      }

      const writer = readVerifiedWriterRecord(ws, false);
      if (writer.owner !== null || writer.generation !== journal.expectedGeneration) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Writer is not free at expected generation ${journal.expectedGeneration} during reconcile recovery.`,
          { relatedIds: [changeId] },
        );
      }

      const approvalPath = path.join(changeDirAbs, 'approval.json');
      const approval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath)
        : null;
      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      if (!approval || approval.revision !== journal.revision || val.revision !== journal.revision) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Plan or approval revision drifted during interrupted checkpoint reconciliation.`,
          { relatedIds: [changeId] },
        );
      }

      const handoffs = readHandoffsFile(ws);
      const currentRes = handoffs.entries[changeId];
      const allowedCheckpointIds = new Set<string>([
        ...(journal.sourceCheckpointId ? [journal.sourceCheckpointId] : []),
        ...(journal.targetCheckpointId ? [journal.targetCheckpointId] : []),
        ...(journal.decisions ?? []).map((d) => d.targetCheckpointId),
      ]);
      if (!currentRes || !allowedCheckpointIds.has(currentRes.checkpointId)) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Worktree reservation for "${changeId}" (${currentRes?.checkpointId ?? 'missing'}) does not match reconcile journal.`,
          { relatedIds: [changeId] },
        );
      }

      const checkpointD = decodeVerifiedCheckpoint(
        journal.checkpointPayloadBase64,
        journal.checkpointSha256,
        changeId,
      );
      const rawCheckpointD = Buffer.from(
        journal.checkpointPayloadBase64!,
        'base64',
      ).toString('utf8');

      const decisions = journal.decisions ?? [];
      const latestDecision =
        decisions.length > 0 ? decisions[decisions.length - 1]! : null;
      const latestCheckpoint = latestDecision
        ? decodeVerifiedCheckpoint(
            latestDecision.checkpointBytesBase64,
            undefined,
            changeId,
          )
        : checkpointD;

      const cmp = await compareGitLayersWithCheckpoint(ws.worktreeRoot, latestCheckpoint);
      if (!cmp.headMatched) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Git HEAD moved during interrupted checkpoint reconciliation (${cmp.liveSnapshot.headSha} !== ${latestCheckpoint.headSha}).`,
          { relatedIds: [changeId] },
        );
      }

      return {
        checkpointD,
        rawCheckpointD,
        decisions,
        latestDecision,
        latestCheckpoint,
        gitDrifted: !cmp.layersMatched,
        liveSnapshot: cmp.liveSnapshot,
      };
    };

    const pre = await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      evaluateReconcileState,
    );

    if (pre.gitDrifted && !acceptGitEdits) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Git layers changed during interrupted checkpoint reconciliation. Run "missionspec recover ${changeId} --transaction ${transactionId} --accept-git-edits" to review and confirm.`,
        { relatedIds: [changeId, pre.latestCheckpoint.checkpointId] },
      );
    }

    const confirmed = await options.prompt.confirm(
      pre.gitDrifted
        ? `Confirm new Git staging/working edits during checkpoint reconciliation recovery for "${changeId}"`
        : `Confirm completion of interrupted checkpoint reconciliation for "${changeId}"`,
    );
    if (!confirmed) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Checkpoint reconciliation recovery for "${changeId}" was cancelled by the developer.`,
        { relatedIds: [changeId] },
      );
    }

    return await withOrderedLocks(
      ws.missionSpecGitDir,
      [
        { kind: 'writer' },
        { kind: 'change', targetId: changeId },
        { kind: 'transaction', targetId: transactionId },
      ],
      async () => {
        const post = await evaluateReconcileState();
        if (post.decisions.length !== pre.decisions.length) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'A competing reconciliation decision was recorded while confirmation was open.',
            { relatedIds: [changeId] },
          );
        }
        if (post.liveSnapshot.digest !== pre.liveSnapshot.digest) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'Git layers changed while confirmation was open; re-run recovery.',
            { relatedIds: [changeId] },
          );
        }

        const cpPath = path.join(changeDirAbs, 'checkpoint.json');
        if (fs.existsSync(cpPath) && journal.sourceCheckpointId) {
          const existingRaw = fs.readFileSync(cpPath, 'utf8');
          try {
            const existingCp = parseStrictJson<ImplementCheckpointRecord>(existingRaw, cpPath);
            if (existingCp.checkpointId === journal.sourceCheckpointId) {
              preserveHistoricalCheckpoint(
                changeDirAbs,
                journal.revision,
                existingCp.checkpointId,
                existingRaw,
              );
            }
          } catch {
            // Ignore
          }
        }

        let finalCp = post.latestCheckpoint;
        let finalRawCp = post.latestDecision
          ? Buffer.from(post.latestDecision.checkpointBytesBase64, 'base64').toString('utf8')
          : post.rawCheckpointD;
        let finalDecisionNumber = post.latestDecision?.decisionNumber;

        if (post.gitDrifted) {
          const nextDecisionNumber = (post.latestDecision?.decisionNumber ?? 0) + 1;
          const targetCheckpointId = crypto.randomUUID().toLowerCase();
          const successorCp: ImplementCheckpointRecord = {
            ...post.latestCheckpoint,
            checkpointId: targetCheckpointId,
            parentCheckpointId: post.latestCheckpoint.checkpointId,
            indexLayer: post.liveSnapshot.indexLayer,
            workingLayer: post.liveSnapshot.workingLayer,
            createdAt: new Date().toISOString(),
          };
          const successorRaw = `${JSON.stringify(successorCp, null, 2)}\n`;
          const decision: NumberedGitDecision = {
            decisionNumber: nextDecisionNumber,
            priorDecisionNumber: post.latestDecision?.decisionNumber ?? 0,
            reviewedGitDigest: post.liveSnapshot.digest,
            targetCheckpointId,
            checkpointBytesBase64: Buffer.from(successorRaw, 'utf8').toString('base64'),
          };
          journal.decisions = [...(journal.decisions ?? []), decision];
          journal.targetCheckpointId = targetCheckpointId;
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('recover_reconcile_after_decision_recorded');

          finalCp = successorCp;
          finalRawCp = successorRaw;
          finalDecisionNumber = nextDecisionNumber;
        }

        if ((journal.decisions?.length ?? 0) > 0) {
          preserveHistoricalCheckpoint(
            changeDirAbs,
            journal.revision,
            post.checkpointD.checkpointId,
            post.rawCheckpointD,
          );
          for (let i = 0; i < (journal.decisions?.length ?? 0) - 1; i++) {
            const d = journal.decisions![i]!;
            const rawD = Buffer.from(d.checkpointBytesBase64, 'base64').toString('utf8');
            preserveHistoricalCheckpoint(
              changeDirAbs,
              journal.revision,
              d.targetCheckpointId,
              rawD,
            );
          }
        }

        // 1. Publish final checkpoint (D or E)
        writeTextAtomicSync(cpPath, finalRawCp);
        journal.phase = 'checkpoint_published';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_reconcile_after_checkpoint_published');

        // 2. Replace reservation for this change in handoffs.json (preserving other changes)
        const handoffs = readHandoffsFile(ws);
        const dirtyPaths = Array.from(
          new Set([
            ...Object.keys(finalCp.indexLayer),
            ...Object.keys(finalCp.workingLayer),
          ]),
        ).sort();
        handoffs.entries[changeId] = {
          checkpointId: finalCp.checkpointId,
          revision: finalCp.revision,
          writerGeneration: finalCp.writerGeneration,
          savedHead: finalCp.headSha,
          sourceCheckout: finalCp.sourceCheckout,
          requiresReapproval: finalCp.requiresReapproval,
          protectedPaths: dirtyPaths,
          taskPaths: dirtyPaths,
        };
        writeHandoffsFile(ws, handoffs);
        journal.phase = 'reservation_replaced';
        writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
        await faultInjector.hit('recover_reconcile_after_reservation_replaced');

        const handoffRef = encodeHandoffRef({
          sourceWorktreeId: journal.sourceWorktreeId,
          changeId,
          revision: finalCp.revision,
          checkpointId: finalCp.checkpointId,
          writerGeneration: finalCp.writerGeneration,
        });

        writeCompletedRecoveryReceipt(ws.missionSpecGitDir, {
          schemaVersion: 1,
          transactionId,
          operation: 'reconcile',
          changeId,
          revision: finalCp.revision,
          sourceWorktreeId: journal.sourceWorktreeId,
          generation: journal.expectedGeneration,
          sourceCheckpointId: journal.sourceCheckpointId ?? null,
          targetCheckpointId: finalCp.checkpointId,
          handoffRef,
          ...(finalDecisionNumber !== undefined
            ? { decisionNumber: finalDecisionNumber }
            : {}),
          completedAt: new Date().toISOString(),
        });

        retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

        return {
          transactionId,
          operation: 'reconcile',
          changeId,
          revision: finalCp.revision,
          phase: 'completed',
          generation: journal.expectedGeneration,
          sourceCheckpointId: journal.sourceCheckpointId ?? null,
          targetCheckpointId: finalCp.checkpointId,
          handoffRef,
          ...(finalDecisionNumber !== undefined
            ? { decisionNumber: finalDecisionNumber }
            : {}),
        };
      },
    );
  }

  throw new MissionSpecError(
    'SCHEMA_UNSUPPORTED',
    `Unsupported transaction journal operation "${String(journal.operation)}".`,
    { relatedIds: [changeId] },
  );
}
