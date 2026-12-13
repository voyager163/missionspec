import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import { canonicalizeJsonRfc8785, computeChangeDigests } from './digest.js';
import { faultInjector } from './fault-injection.js';
import { captureGitTwoLayerSnapshot, compareGitTwoLayerSnapshot } from './git-snapshot.js';
import { encodeHandoffRef } from './handoff-ref.js';
import {
  listTransactionJournals,
  retireTransactionJournal,
  writeTransactionJournal,
} from './journal.js';
import { withOrderedLocks } from './locks.js';
import { parseStrictJson } from './json-strict.js';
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
  CheckoutIdentity,
  DiscoveryCheckpointRecord,
  ImplementCheckpointRecord,
  PendingPlanningRecord,
  PlanningCheckpointRecord,
  TransactionJournalRecord,
} from './types.js';
import {
  checkoutIdentityEquals,
  enforceActiveWriterCheckoutBinding,
  readGrantReceipt,
  readHandoffsFile,
  readWriterRecord,
  resolveChangeTaskCursor,
  writeHandoffsFile,
  writeWriterRecord,
} from './writer.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_REGEX = /^[0-9a-f]{64}$/i;

function isValidCheckoutIdentity(val: unknown): val is CheckoutIdentity {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  if (obj.kind === 'branch') {
    return typeof obj.ref === 'string' && obj.ref.startsWith('refs/heads/');
  }
  if (obj.kind === 'detached') {
    return typeof obj.oid === 'string' && /^[0-9a-f]{40}$/i.test(obj.oid);
  }
  return false;
}

export interface PauseImplementStdinPayload {
  schemaVersion?: number;
  shutdownReceiptId?: string;
  nextAction?: string;
  sessionId?: string;
  generation?: number;
  changeId?: string;
  revision?: string;
  confirmed?: boolean;
}

export interface PauseImplementOptions {
  cwd: string;
  changeId: string;
  revision: string;
  sessionId: string;
  generation: number;
  stdin?: string;
  shutdownReceiptId?: string;
  nextAction?: string;
}

export interface PauseImplementResult {
  changeId: string;
  handoffRef: string;
  checkpointId: string;
  releasedGeneration: number;
  taskCursor: string | null;
  observedDraftDigest: string;
  requiresReapproval: boolean;
}

/**
 * Completes an interrupted `pause` transaction journal (`sender` or `capture_release`)
 * under held `writer -> change -> transaction` locks (A24, A28, A35, A46).
 */
export function completeInterruptedPauseJournalSync(
  ws: ResolvedWorkspace,
  tx: TransactionJournalRecord,
): PauseImplementResult {
  if (
    tx.operation !== 'pause' ||
    !tx.targetCheckpointId ||
    !tx.checkpointPayloadBase64 ||
    !tx.checkpointSha256
  ) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Malformed pause recovery journal "${tx.transactionId}".`,
    );
  }

  if (!checkoutIdentityEquals(tx.sourceCheckout, ws.sourceCheckout)) {
    throw new MissionSpecError(
      'WRITER_CHECKOUT_MISMATCH',
      `Interrupted pause transaction "${tx.transactionId}" belongs to checkout ${JSON.stringify(tx.sourceCheckout)}, not ${JSON.stringify(ws.sourceCheckout)}.`,
      {
        data: {
          expectedCheckout: tx.sourceCheckout,
          actualCheckout: ws.sourceCheckout,
        },
      },
    );
  }

  const cpBuf = Buffer.from(tx.checkpointPayloadBase64, 'base64');
  if (sha256Hex(cpBuf) !== tx.checkpointSha256) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Corrupted checkpoint payload digest in pause journal "${tx.transactionId}".`,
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

  // Verify writer state matches either expectedOwner at expectedGeneration or already released (null) at expectedGeneration
  const currentWriter = readWriterRecord(ws);
  if (currentWriter.generation !== tx.expectedGeneration) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Writer generation ${currentWriter.generation} conflicts with pause journal "${tx.transactionId}" (expected ${tx.expectedGeneration}).`,
    );
  }
  if (currentWriter.owner !== null) {
    const exp = tx.expectedOwner as { changeId?: string; sessionId?: string } | null;
    if (
      !exp ||
      currentWriter.owner.changeId !== exp.changeId ||
      currentWriter.owner.sessionId !== exp.sessionId
    ) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Writer owner conflicts with pause journal "${tx.transactionId}".`,
      );
    }
  }

  writeTextAtomicSync(historyCpPath, cpText);
  writeTextAtomicSync(cpPath, cpText);

  const dirtyPaths = tx.entries.map((e) => e.path).sort();

  const handoffs = readHandoffsFile(ws);
  if (
    !handoffs.entries[tx.changeId] ||
    handoffs.entries[tx.changeId]!.checkpointId !== tx.targetCheckpointId
  ) {
    handoffs.entries[tx.changeId] = {
      checkpointId: tx.targetCheckpointId,
      revision: tx.revision,
      writerGeneration: tx.expectedGeneration,
      savedHead: cpRecord.headSha,
      sourceCheckout: tx.sourceCheckout,
      requiresReapproval: Boolean(tx.requiresReapproval),
      protectedPaths: dirtyPaths,
      taskPaths: dirtyPaths,
    };
    writeHandoffsFile(ws, handoffs);
  }

  if (currentWriter.owner !== null) {
    writeWriterRecord(ws, {
      schemaVersion: 1,
      sourceWorktreeId: ws.sourceWorktreeId!,
      generation: tx.expectedGeneration,
      owner: null,
    });
  }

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
    handoffRef,
    checkpointId: tx.targetCheckpointId,
    releasedGeneration: tx.expectedGeneration,
    taskCursor: cpRecord.taskCursor,
    observedDraftDigest: cpRecord.observedDraftDigest,
    requiresReapproval: cpRecord.requiresReapproval,
  };
}

export async function executePauseImplement(
  options: PauseImplementOptions,
): Promise<PauseImplementResult> {
  const changeId = options.changeId.trim();
  const revision = options.revision.trim().toLowerCase();
  const sessionId = options.sessionId.trim().toLowerCase();
  const generation = options.generation;

  if (!UUID_REGEX.test(sessionId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid session UUID "${options.sessionId}".`);
  }
  if (!SHA256_REGEX.test(revision)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid revision SHA-256 "${options.revision}".`);
  }
  if (!Number.isInteger(generation) || generation < 1) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --generation "${String(generation)}": must be a positive integer.`,
    );
  }

  let parsedStdin: PauseImplementStdinPayload = {};
  if (options.stdin && options.stdin.trim().length > 0) {
    try {
      parsedStdin = parseStrictJson<PauseImplementStdinPayload>(options.stdin, 'stdin');
    } catch {
      throw new MissionSpecError(
        'USAGE_ERROR',
        'Invalid JSON on stdin for "missionspec pause".',
      );
    }
    if (parsedStdin.schemaVersion !== undefined && parsedStdin.schemaVersion !== 1) {
      throw new MissionSpecError(
        'SCHEMA_UNSUPPORTED',
        `Unsupported stdin schemaVersion ${String(parsedStdin.schemaVersion)}.`,
      );
    }
  }

  const shutdownReceiptId = (
    options.shutdownReceiptId ??
    parsedStdin.shutdownReceiptId ??
    ''
  ).trim();
  const nextAction = options.nextAction ?? parsedStdin.nextAction;

  if (
    !shutdownReceiptId ||
    parsedStdin.confirmed === false ||
    (parsedStdin.generation !== undefined && parsedStdin.generation !== generation) ||
    (parsedStdin.sessionId !== undefined &&
      parsedStdin.sessionId.toLowerCase() !== sessionId) ||
    (parsedStdin.changeId !== undefined && parsedStdin.changeId !== changeId) ||
    (parsedStdin.revision !== undefined &&
      parsedStdin.revision.toLowerCase() !== revision)
  ) {
    throw new MissionSpecError(
      'WRITER_SHUTDOWN_UNCONFIRMED',
      `Writer shutdown is unconfirmed or shutdownReceiptId is missing/mismatched for change "${changeId}" at generation ${generation}.`,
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

  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);

      // Check if an outstanding operation file blocks shutdown confirmation
      const outstandingPath = path.join(ws.missionSpecGitDir, 'adapter', 'outstanding.json');
      if (fs.existsSync(outstandingPath)) {
        const out = JSON.parse(fs.readFileSync(outstandingPath, 'utf8')) as {
          operations?: unknown[];
        };
        if (Array.isArray(out.operations) && out.operations.length > 0) {
          throw new MissionSpecError(
            'WRITER_SHUTDOWN_UNCONFIRMED',
            `Writer shutdown is unconfirmed: active writer operations are still running.`,
            { relatedIds: [changeId] },
          );
        }
      }

      const writer = readWriterRecord(ws);
      const handoffs = readHandoffsFile(ws);

      // Check for an interrupted Pause journal (A24, A28)
      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        const tx = pendingJournals[0]!;
        const expOwner = tx.expectedOwner as { sessionId?: string } | null;
        const canSenderRetry =
          tx.operation === 'pause' &&
          tx.pauseKind === 'sender' &&
          tx.changeId === changeId &&
          tx.revision === revision &&
          tx.expectedGeneration === generation &&
          tx.shutdownReceiptId === shutdownReceiptId &&
          expOwner?.sessionId === sessionId;

        if (!canSenderRetry) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Worktree has an unfinished ${tx.operation} transaction (${tx.transactionId}).`,
            { relatedIds: [tx.changeId, tx.transactionId] },
          );
        }

        return await withOrderedLocks(
          ws.missionSpecGitDir,
          [{ kind: 'transaction', targetId: tx.transactionId }],
          async () => completeInterruptedPauseJournalSync(ws, tx),
        );
      }

      const receiptFilePath = path.join(
        ws.missionSpecGitDir,
        'shutdown-receipts',
        `${shutdownReceiptId}.json`,
      );

      // Check if this exact Pause was already completed and is being retried idempotently (A15)
      if (writer.owner === null && writer.generation === generation) {
        const cpPath = path.join(ws.missionSpecRoot, 'changes', changeId, 'checkpoint.json');
        const reservation = handoffs.entries[changeId];
        if (fs.existsSync(receiptFilePath) && fs.existsSync(cpPath) && reservation) {
          const savedReceipt = JSON.parse(fs.readFileSync(receiptFilePath, 'utf8')) as {
            changeId?: string;
            sessionId?: string;
            generation?: number;
            checkpointId?: string;
          };
          const cp = readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath);
          if (
            savedReceipt.changeId === changeId &&
            savedReceipt.sessionId === sessionId &&
            savedReceipt.generation === generation &&
            savedReceipt.checkpointId === cp.checkpointId &&
            reservation.checkpointId === cp.checkpointId
          ) {
            return {
              changeId,
              handoffRef: encodeHandoffRef({
                checkpointId: cp.checkpointId,
                sourceWorktreeId: ws.sourceWorktreeId!,
                changeId,
                revision: cp.revision,
                writerGeneration: cp.writerGeneration,
              }),
              checkpointId: cp.checkpointId,
              releasedGeneration: generation,
              taskCursor: cp.taskCursor,
              observedDraftDigest: cp.observedDraftDigest,
              requiresReapproval: cp.requiresReapproval,
            };
          }
        }
        throw new MissionSpecError(
          'WRITER_STALE',
          `Worktree writer at generation ${generation} is already free.`,
          { relatedIds: [changeId] },
        );
      }

      if (writer.generation !== generation) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Writer generation mismatch (requested: ${generation}, current: ${writer.generation}).`,
          { relatedIds: [changeId] },
        );
      }

      if (!writer.owner) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Worktree writer is not currently owned by session "${sessionId}".`,
          { relatedIds: [changeId] },
        );
      }

      if (writer.owner.changeId !== changeId) {
        throw new MissionSpecError(
          'WRITER_ACTIVE',
          `Worktree writer is owned by change "${writer.owner.changeId}", not "${changeId}".`,
          { relatedIds: [writer.owner.changeId, changeId] },
        );
      }

      if (writer.owner.sessionId !== sessionId) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Worktree writer for "${changeId}" is owned by session "${writer.owner.sessionId}", not "${sessionId}".`,
          { relatedIds: [changeId] },
        );
      }

      // Enforce checkout binding on active writer (A55)
      await enforceActiveWriterCheckoutBinding(ws, writer);

      if (writer.owner.revision !== revision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Held writer revision (${writer.owner.revision}) does not match requested revision (${revision}).`,
          { relatedIds: [changeId] },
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

      // A46: Compare current draft digest / validation with held revision R1
      const digests = computeChangeDigests(changeDirAbs);
      let isPlanValid = false;
      try {
        const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
        isPlanValid = val.valid;
      } catch {
        isPlanValid = false;
      }
      const observedDraftDigest = digests.draftDigest;
      const requiresReapproval =
        !isPlanValid || !digests.isCompleteAndValid || digests.revision !== revision;

      const snap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
      const taskCursor = resolveChangeTaskCursor(changeDirAbs, revision);
      const transactionId = crypto.randomUUID();
      const checkpointId = crypto.randomUUID();
      const now = new Date().toISOString();

      // Persist verified shutdown receipt before preparing Pause journal
      writeTextAtomicSync(
        receiptFilePath,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            shutdownReceiptId,
            changeId,
            revision,
            sessionId,
            generation,
            sourceWorktreeId: ws.sourceWorktreeId,
            sourceCheckout: ws.sourceCheckout,
            checkpointId,
            recordedAt: now,
          },
          null,
          2,
        )}\n`,
      );

      const checkpointRecord: ImplementCheckpointRecord = {
        schemaVersion: 1,
        kind: 'implement',
        checkpointId,
        changeId,
        revision,
        observedDraftDigest,
        requiresReapproval,
        sourceWorktreeId: ws.sourceWorktreeId!,
        sourceCheckout: ws.sourceCheckout,
        writerGeneration: generation,
        taskCursor,
        headSha: snap.headSha,
        indexLayer: snap.indexLayer,
        workingLayer: snap.workingLayer,
        ...(nextAction ? { nextAction } : {}),
        createdAt: now,
      };
      const cpSerialized = `${JSON.stringify(checkpointRecord, null, 2)}\n`;
      const cpBuf = Buffer.from(cpSerialized, 'utf8');

      return await withOrderedLocks(
        ws.missionSpecGitDir,
        [{ kind: 'transaction', targetId: transactionId }],
        async () => {
          const journal: TransactionJournalRecord = {
            schemaVersion: 1,
            transactionFormatVersion: 1,
            transactionId,
            operation: 'pause',
            pauseKind: 'sender',
            changeId,
            revision,
            phase: 'prepared',
            sourceWorktreeId: ws.sourceWorktreeId!,
            sourceCheckout: ws.sourceCheckout,
            expectedOwner: writer.owner,
            expectedGeneration: generation,
            targetCheckpointId: checkpointId,
            checkpointPayloadBase64: cpBuf.toString('base64'),
            checkpointSha256: sha256Hex(cpBuf),
            observedDraftDigest,
            requiresReapproval,
            shutdownReceiptId,
            entries: snap.dirtyPaths.map((p) => ({
              path: p,
              priorHash: null,
              nextHash: snap.workingLayer[p]?.sha256 ?? null,
            })),
          };
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_prepared');

          const historyCpPath = path.join(
            changeDirAbs,
            'history',
            revision,
            'checkpoints',
            `${checkpointId}.json`,
          );
          writeJsonAtomicSync('checkpoint', historyCpPath, checkpointRecord);
          writeJsonAtomicSync(
            'checkpoint',
            path.join(changeDirAbs, 'checkpoint.json'),
            checkpointRecord,
          );

          journal.phase = 'checkpoint_published';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_checkpoint_published');

          handoffs.entries[changeId] = {
            checkpointId,
            revision,
            writerGeneration: generation,
            savedHead: snap.headSha,
            sourceCheckout: ws.sourceCheckout,
            requiresReapproval,
            protectedPaths: snap.dirtyPaths,
            taskPaths: snap.dirtyPaths,
          };
          writeHandoffsFile(ws, handoffs);

          journal.phase = 'reservation_recorded';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_reservation_recorded');

          writeWriterRecord(ws, {
            schemaVersion: 1,
            sourceWorktreeId: ws.sourceWorktreeId!,
            generation,
            owner: null,
          });

          journal.phase = 'writer_released';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_writer_released');

          retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

          const handoffRef = encodeHandoffRef({
            checkpointId,
            sourceWorktreeId: ws.sourceWorktreeId!,
            changeId,
            revision,
            writerGeneration: generation,
          });

          return {
            changeId,
            handoffRef,
            checkpointId,
            releasedGeneration: generation,
            taskCursor,
            observedDraftDigest,
            requiresReapproval,
          };
        },
      );
    },
  );
}

export interface PauseCaptureReleaseOptions {
  cwd: string;
  changeId: string;
  revision: string;
  expectedGeneration: number;
  stdin?: string;
  shutdownProofId?: string;
  nextAction?: string;
  prompt: InteractivePromptPort;
}

function resolveCaptureReleaseProofId(
  ws: ResolvedWorkspace,
  changeId: string,
  expectedGeneration: number,
  grantId: string,
  explicitProofId?: string,
  stdinText?: string,
): string {
  const outstandingPath = path.join(ws.missionSpecGitDir, 'adapter', 'outstanding.json');
  if (fs.existsSync(outstandingPath)) {
    const out = JSON.parse(fs.readFileSync(outstandingPath, 'utf8')) as {
      operations?: unknown[];
    };
    if (Array.isArray(out.operations) && out.operations.length > 0) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Cannot capture and release at generation ${expectedGeneration}: writer still has active operations.`,
        { relatedIds: [changeId] },
      );
    }
  }

  let candidateProofId = explicitProofId?.trim();
  if (!candidateProofId && stdinText && stdinText.trim().length > 0) {
    try {
      const parsed = parseStrictJson<{
        schemaVersion?: number;
        shutdownProofId?: string;
        generation?: number;
        confirmed?: boolean;
      }>(stdinText, 'stdin');
      if (parsed.confirmed === false) {
        throw new MissionSpecError(
          'WRITER_SHUTDOWN_UNCONFIRMED',
          'Shutdown proof on stdin reports confirmed=false.',
          { relatedIds: [changeId] },
        );
      }
      if (parsed.generation !== undefined && parsed.generation !== expectedGeneration) {
        throw new MissionSpecError(
          'WRITER_SHUTDOWN_UNCONFIRMED',
          `Shutdown proof generation (${parsed.generation}) does not match expected generation (${expectedGeneration}).`,
          { relatedIds: [changeId] },
        );
      }
      candidateProofId = parsed.shutdownProofId?.trim();
    } catch (err) {
      if (err instanceof MissionSpecError) throw err;
      throw new MissionSpecError('USAGE_ERROR', 'Invalid JSON on stdin for --capture-release.');
    }
  }

  const proofsDir = path.join(ws.missionSpecGitDir, 'shutdown-proofs');
  if (candidateProofId) {
    const proofPath = path.join(proofsDir, `${candidateProofId}.json`);
    if (fs.existsSync(proofPath)) {
      const rec = JSON.parse(fs.readFileSync(proofPath, 'utf8')) as {
        changeId?: string;
        generation?: number;
        grantId?: string;
        confirmed?: boolean;
      };
      if (
        rec.confirmed === false ||
        (rec.changeId && rec.changeId !== changeId) ||
        (typeof rec.generation === 'number' && rec.generation !== expectedGeneration) ||
        (rec.grantId && rec.grantId !== grantId)
      ) {
        throw new MissionSpecError(
          'WRITER_SHUTDOWN_UNCONFIRMED',
          `Shutdown proof "${candidateProofId}" does not match change "${changeId}" at generation ${expectedGeneration}.`,
          { relatedIds: [changeId] },
        );
      }
    }
    return candidateProofId;
  }

  // Check if proof file was deposited by supervisor under grantId or gen-<g>
  const byGrant = path.join(proofsDir, `${grantId}.json`);
  const byGen = path.join(proofsDir, `gen-${expectedGeneration}.json`);
  const foundPath = fs.existsSync(byGrant) ? byGrant : fs.existsSync(byGen) ? byGen : null;
  if (foundPath) {
    const rec = JSON.parse(fs.readFileSync(foundPath, 'utf8')) as {
      shutdownProofId?: string;
      changeId?: string;
      generation?: number;
      confirmed?: boolean;
    };
    if (
      rec.confirmed === false ||
      (rec.changeId && rec.changeId !== changeId) ||
      (typeof rec.generation === 'number' && rec.generation !== expectedGeneration)
    ) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Recorded shutdown proof does not match generation ${expectedGeneration}.`,
        { relatedIds: [changeId] },
      );
    }
    return rec.shutdownProofId ?? grantId;
  }

  throw new MissionSpecError(
    'WRITER_SHUTDOWN_UNCONFIRMED',
    `Independent shutdown proof is required for "missionspec pause ${changeId} --capture-release" at generation ${expectedGeneration}.`,
    { relatedIds: [changeId] },
  );
}

export async function executePauseCaptureRelease(
  options: PauseCaptureReleaseOptions,
): Promise<PauseImplementResult> {
  const changeId = options.changeId.trim();
  const revision = options.revision.trim().toLowerCase();
  const expectedGeneration = options.expectedGeneration;

  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      'Interactive developer terminal confirmation is required for "missionspec pause --capture-release".',
    );
  }
  if (!SHA256_REGEX.test(revision)) {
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
      readHandoffsFile(ws);

      if (writer.generation !== expectedGeneration || !writer.owner) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Expected active writer at generation ${expectedGeneration}, but found generation ${writer.generation} (owner: ${writer.owner?.sessionId ?? 'none'}).`,
          { relatedIds: [changeId] },
        );
      }

      if (writer.owner.changeId !== changeId) {
        throw new MissionSpecError(
          'WRITER_ACTIVE',
          `Writer at generation ${expectedGeneration} is owned by "${writer.owner.changeId}", not "${changeId}".`,
          { relatedIds: [writer.owner.changeId, changeId] },
        );
      }

      await enforceActiveWriterCheckoutBinding(ws, writer);

      if (writer.owner.revision !== revision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Held writer revision (${writer.owner.revision}) does not match --revision (${revision}).`,
          { relatedIds: [changeId] },
        );
      }

      const grantReceipt = readGrantReceipt(
        ws.missionSpecGitDir,
        ws.sourceWorktreeId!,
        expectedGeneration,
      );
      if (!grantReceipt || grantReceipt.receiverSessionId !== writer.owner.sessionId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Missing or inconsistent grant receipt for generation ${expectedGeneration}.`,
        );
      }

      const shutdownProofId = resolveCaptureReleaseProofId(
        ws,
        changeId,
        expectedGeneration,
        grantReceipt.grantId,
        options.shutdownProofId,
        options.stdin,
      );

      const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
      const digests = computeChangeDigests(changeDirAbs);
      const snap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);

      return {
        owner: writer.owner,
        grantReceipt,
        shutdownProofId,
        observedDraftDigest: digests.draftDigest,
        snap,
      };
    },
  );

  // Prompt developer outside locks!
  const confirmed = await options.prompt.confirm(
    `Capture and release change "${changeId}" (held revision ${revision}, observed draft ${preflight.observedDraftDigest}) at generation ${expectedGeneration}?`,
  );
  if (!confirmed) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Capture and release cancelled by developer.',
    );
  }

  return await withOrderedLocks(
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

      if (
        writer.generation !== expectedGeneration ||
        !writer.owner ||
        writer.owner.changeId !== changeId ||
        writer.owner.sessionId !== preflight.owner.sessionId
      ) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Writer state changed while capture-release confirmation was open.`,
          { relatedIds: [changeId] },
        );
      }

      await enforceActiveWriterCheckoutBinding(ws, writer);

      const shutdownProofId = resolveCaptureReleaseProofId(
        ws,
        changeId,
        expectedGeneration,
        preflight.grantReceipt.grantId,
        options.shutdownProofId,
        options.stdin,
      );

      const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
      const postDigests = computeChangeDigests(changeDirAbs);
      if (postDigests.draftDigest !== preflight.observedDraftDigest) {
        throw new MissionSpecError(
          'HANDOFF_WORKTREE_DRIFT',
          'Plan draft changed while capture-release confirmation was open; re-run to review.',
          { relatedIds: [changeId] },
        );
      }

      const postSnap = await captureGitTwoLayerSnapshot(ws.worktreeRoot);
      const gitDrift = compareGitTwoLayerSnapshot(preflight.snap, postSnap);
      if (gitDrift.hasAnyDrift) {
        throw new MissionSpecError(
          'HANDOFF_WORKTREE_DRIFT',
          'Git state changed while capture-release confirmation was open; re-run to review.',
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

      const taskCursor = resolveChangeTaskCursor(changeDirAbs, revision);
      const transactionId = crypto.randomUUID();
      const checkpointId = crypto.randomUUID();
      const now = new Date().toISOString();
      const observedDraftDigest = postDigests.draftDigest;
      const requiresReapproval = true;

      const checkpointRecord: ImplementCheckpointRecord = {
        schemaVersion: 1,
        kind: 'implement',
        checkpointId,
        changeId,
        revision,
        observedDraftDigest,
        requiresReapproval,
        sourceWorktreeId: ws.sourceWorktreeId!,
        sourceCheckout: ws.sourceCheckout,
        writerGeneration: expectedGeneration,
        taskCursor,
        headSha: postSnap.headSha,
        indexLayer: postSnap.indexLayer,
        workingLayer: postSnap.workingLayer,
        ...(options.nextAction ? { nextAction: options.nextAction } : {}),
        createdAt: now,
      };
      const cpSerialized = `${JSON.stringify(checkpointRecord, null, 2)}\n`;
      const cpBuf = Buffer.from(cpSerialized, 'utf8');

      return await withOrderedLocks(
        ws.missionSpecGitDir,
        [{ kind: 'transaction', targetId: transactionId }],
        async () => {
          const journal: TransactionJournalRecord = {
            schemaVersion: 1,
            transactionFormatVersion: 1,
            transactionId,
            operation: 'pause',
            pauseKind: 'capture_release',
            changeId,
            revision,
            phase: 'prepared',
            sourceWorktreeId: ws.sourceWorktreeId!,
            sourceCheckout: ws.sourceCheckout,
            expectedOwner: writer.owner,
            expectedGeneration,
            targetCheckpointId: checkpointId,
            checkpointPayloadBase64: cpBuf.toString('base64'),
            checkpointSha256: sha256Hex(cpBuf),
            observedDraftDigest,
            requiresReapproval,
            shutdownProofId,
            entries: postSnap.dirtyPaths.map((p) => ({
              path: p,
              priorHash: null,
              nextHash: postSnap.workingLayer[p]?.sha256 ?? null,
            })),
          };
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_prepared');

          const historyCpPath = path.join(
            changeDirAbs,
            'history',
            revision,
            'checkpoints',
            `${checkpointId}.json`,
          );
          writeJsonAtomicSync('checkpoint', historyCpPath, checkpointRecord);
          writeJsonAtomicSync(
            'checkpoint',
            path.join(changeDirAbs, 'checkpoint.json'),
            checkpointRecord,
          );

          journal.phase = 'checkpoint_published';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_checkpoint_published');

          handoffs.entries[changeId] = {
            checkpointId,
            revision,
            writerGeneration: expectedGeneration,
            savedHead: postSnap.headSha,
            sourceCheckout: ws.sourceCheckout,
            requiresReapproval,
            protectedPaths: postSnap.dirtyPaths,
            taskPaths: postSnap.dirtyPaths,
          };
          writeHandoffsFile(ws, handoffs);

          journal.phase = 'reservation_recorded';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_reservation_recorded');

          writeWriterRecord(ws, {
            schemaVersion: 1,
            sourceWorktreeId: ws.sourceWorktreeId!,
            generation: expectedGeneration,
            owner: null,
          });

          journal.phase = 'writer_released';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('pause_after_writer_released');

          retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, transactionId);

          const handoffRef = encodeHandoffRef({
            checkpointId,
            sourceWorktreeId: ws.sourceWorktreeId!,
            changeId,
            revision,
            writerGeneration: expectedGeneration,
          });

          return {
            changeId,
            handoffRef,
            checkpointId,
            releasedGeneration: expectedGeneration,
            taskCursor,
            observedDraftDigest,
            requiresReapproval,
          };
        },
      );
    },
  );
}

// ============================================================================
// Planning Pause (A36, A40, A47, A51, A54, A57, A61, A65) & Discovery Pause (A48)
// ============================================================================

export interface PlanningPauseInputPayload {
  schemaVersion: 1;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  requestId: string;
  expectedCheckpointId: string | null;
  draftDigest: string;
  openQuestion: string | null;
  nextAction: string;
}

export interface PlanningPauseOptions {
  cwd: string;
  changeId: string;
  step: 'draft' | 'review';
  stdin?: string;
  payload?: Partial<PlanningPauseInputPayload>;
}

export interface PlanningPauseResult {
  requestId: string;
  changeId: string;
  step: 'draft' | 'review';
  checkpointId: string;
  updatedAt: string;
}

export interface DiscoveryPauseInputPayload {
  schemaVersion: 1;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  requestId: string;
  expectedCheckpointId: string | null;
  question: string;
  findings: string[];
  openQuestions: string[];
  evidenceRefs: string[];
  nextAction: string;
  observedRevision?: string | null;
  continuedByChangeId?: string | null;
}

export interface DiscoveryPauseOptions {
  cwd: string;
  mode: 'create' | 'update';
  title?: string;
  topicId?: string;
  stdin?: string;
  payload?: Partial<DiscoveryPauseInputPayload>;
}

export interface DiscoveryPauseResult {
  requestId: string;
  topicId: string;
  checkpointId: string;
  updatedAt: string;
}

function getPendingPlanningPath(missionSpecGitDir: string, requestId: string): string {
  return path.join(missionSpecGitDir, 'pending-planning', `${requestId.toLowerCase()}.json`);
}

function verifyPlanningOriginBindings(
  ws: ResolvedWorkspace,
  sourceWorktreeIdRaw: unknown,
  sourceCheckoutRaw: unknown,
): { sourceWorktreeId: string; sourceCheckout: CheckoutIdentity } {
  if (typeof sourceWorktreeIdRaw !== 'string' || !UUID_REGEX.test(sourceWorktreeIdRaw)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Planning Pause requires a valid UUID sourceWorktreeId.',
    );
  }
  if (!isValidCheckoutIdentity(sourceCheckoutRaw)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Planning Pause requires a valid sourceCheckout ({kind:"branch",ref:"refs/heads/..."} or {kind:"detached",oid:"..."}).',
    );
  }

  const reqWorktreeId = sourceWorktreeIdRaw.toLowerCase();
  const reqCheckout: CheckoutIdentity =
    sourceCheckoutRaw.kind === 'branch'
      ? { kind: 'branch', ref: sourceCheckoutRaw.ref }
      : { kind: 'detached', oid: sourceCheckoutRaw.oid.toLowerCase() };

  // A47: Check sourceWorktreeId first
  if (reqWorktreeId !== ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'PLANNING_WORKTREE_MISMATCH',
      `Planning request is bound to source worktree "${reqWorktreeId}", but current worktree is "${ws.sourceWorktreeId}".`,
      {
        data: {
          expectedWorktreeId: reqWorktreeId,
          actualWorktreeId: ws.sourceWorktreeId,
        },
      },
    );
  }

  // A51: Check sourceCheckout second before reading any receipt or target
  if (!checkoutIdentityEquals(reqCheckout, ws.sourceCheckout)) {
    throw new MissionSpecError(
      'PLANNING_CHECKOUT_MISMATCH',
      `Planning request is bound to checkout ${JSON.stringify(reqCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
      {
        data: {
          expectedCheckout: reqCheckout,
          actualCheckout: ws.sourceCheckout,
        },
      },
    );
  }

  return { sourceWorktreeId: reqWorktreeId, sourceCheckout: reqCheckout };
}

function registerPendingPlanningRequestSync(
  ws: ResolvedWorkspace,
  record: PendingPlanningRecord,
): void {
  const pendingPath = getPendingPlanningPath(ws.missionSpecGitDir, record.requestId);
  if (fs.existsSync(pendingPath)) {
    const existing = readJsonSync<PendingPlanningRecord>('pending-planning', pendingPath);
    if (existing.state === 'dismissed') {
      throw new MissionSpecError(
        'RECEIPT_CONFLICT',
        `Planning request "${record.requestId}" was already dismissed.`,
        { relatedIds: [record.requestId, record.targetId] },
      );
    }
    if (
      existing.payloadDigest !== record.payloadDigest ||
      existing.operation !== record.operation ||
      existing.targetId !== record.targetId ||
      existing.sourceWorktreeId !== record.sourceWorktreeId ||
      !checkoutIdentityEquals(existing.sourceCheckout, record.sourceCheckout)
    ) {
      throw new MissionSpecError(
        'RECEIPT_CONFLICT',
        `Planning request "${record.requestId}" was already registered with different contents.`,
        { relatedIds: [record.requestId, record.targetId] },
      );
    }
    return;
  }
  writeJsonAtomicSync('pending-planning', pendingPath, record);
}

export async function executePlanningPause(
  options: PlanningPauseOptions,
): Promise<PlanningPauseResult> {
  const changeId = options.changeId.trim();
  const step = options.step;
  if (step !== 'draft' && step !== 'review') {
    throw new MissionSpecError('USAGE_ERROR', '--step must be "draft" or "review".');
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  let rawInput: Record<string, unknown> = {};
  if (options.stdin && options.stdin.trim().length > 0) {
    try {
      rawInput = parseStrictJson<Record<string, unknown>>(options.stdin, 'stdin');
    } catch {
      throw new MissionSpecError('USAGE_ERROR', 'Invalid JSON on stdin for planning Pause.');
    }
  } else if (options.payload) {
    rawInput = { ...options.payload };
  } else {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Planning Pause requires JSON input on stdin.',
    );
  }

  if (rawInput.schemaVersion !== 1) {
    throw new MissionSpecError(
      rawInput.schemaVersion === undefined ? 'USAGE_ERROR' : 'SCHEMA_UNSUPPORTED',
      `Invalid or unsupported schemaVersion on planning Pause input: ${String(rawInput.schemaVersion)}.`,
    );
  }

  const requestIdRaw = rawInput.requestId;
  if (typeof requestIdRaw !== 'string' || !UUID_REGEX.test(requestIdRaw)) {
    throw new MissionSpecError('USAGE_ERROR', 'Planning Pause requires a valid UUID requestId.');
  }
  const requestId = requestIdRaw.toLowerCase();

  const expectedCheckpointIdRaw = rawInput.expectedCheckpointId;
  if (
    expectedCheckpointIdRaw !== null &&
    (typeof expectedCheckpointIdRaw !== 'string' || !UUID_REGEX.test(expectedCheckpointIdRaw))
  ) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'expectedCheckpointId must be null or a valid UUID.',
    );
  }
  const expectedCheckpointId =
    typeof expectedCheckpointIdRaw === 'string'
      ? expectedCheckpointIdRaw.toLowerCase()
      : null;

  const draftDigest = rawInput.draftDigest;
  if (typeof draftDigest !== 'string' || draftDigest.trim().length === 0) {
    throw new MissionSpecError('USAGE_ERROR', 'Planning Pause requires a non-empty draftDigest.');
  }

  const openQuestion =
    rawInput.openQuestion === null || rawInput.openQuestion === undefined
      ? null
      : typeof rawInput.openQuestion === 'string'
        ? rawInput.openQuestion
        : null;

  const nextAction = rawInput.nextAction;
  if (typeof nextAction !== 'string' || nextAction.trim().length === 0) {
    throw new MissionSpecError('USAGE_ERROR', 'Planning Pause requires a non-empty nextAction.');
  }

  const { sourceWorktreeId, sourceCheckout } = verifyPlanningOriginBindings(
    ws,
    rawInput.sourceWorktreeId,
    rawInput.sourceCheckout,
  );

  const canonicalPayload = canonicalizeJsonRfc8785({
    schemaVersion: 1,
    sourceWorktreeId,
    sourceCheckout,
    step,
    changeId,
    expectedCheckpointId,
    draftDigest,
    openQuestion,
    nextAction,
  });
  const payloadDigest = sha256Hex(Buffer.from(canonicalPayload, 'utf8'));

  // A54: Register pending planning request before dispatch
  const pendingRec: PendingPlanningRecord = {
    schemaVersion: 1,
    state: 'pending',
    requestId,
    operation: step,
    targetId: changeId,
    sourceWorktreeId,
    sourceCheckout,
    expectedCheckpointId,
    draftDigest,
    question: openQuestion,
    nextAction,
    payloadDigest,
    rawRequest: {
      schemaVersion: 1,
      changeId,
      step,
      sourceWorktreeId,
      sourceCheckout,
      requestId,
      expectedCheckpointId,
      draftDigest,
      openQuestion,
      nextAction,
    },
  };
  registerPendingPlanningRequestSync(ws, pendingRec);
  await faultInjector.hit('planning_pause_after_pending_registered');

  // A65: Serialize under stable change lock
  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);
      const refreshedWs = await resolveWorkspace(options.cwd);
      verifyPlanningOriginBindings(refreshedWs, sourceWorktreeId, sourceCheckout);

      // Re-check pending-planning record has not been dismissed
      const pendingPath = getPendingPlanningPath(ws.missionSpecGitDir, requestId);
      if (fs.existsSync(pendingPath)) {
        const currentPending = readJsonSync<PendingPlanningRecord>(
          'pending-planning',
          pendingPath,
        );
        if (currentPending.state === 'dismissed') {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Planning request "${requestId}" was dismissed.`,
            { relatedIds: [requestId, changeId] },
          );
        }
      }

      // Check if an Archive transaction is currently pending for this change (A65)
      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.some((j) => j.operation === 'archive' && j.changeId === changeId)) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Change "${changeId}" has a pending Archive transaction.`,
          { relatedIds: [changeId] },
        );
      }

      const receiptKey = `${sourceWorktreeId}/${requestId}`;
      const activeChangeDir = path.join(ws.missionSpecRoot, 'changes', changeId);
      const archivedChangeDir = path.join(ws.missionSpecRoot, 'archive', changeId);

      // A61 / A65: If change was already archived, inspect archived planning-checkpoint.json
      if (!fs.existsSync(activeChangeDir) && fs.existsSync(archivedChangeDir)) {
        const archivedPlanningPath = path.join(archivedChangeDir, 'planning-checkpoint.json');
        if (fs.existsSync(archivedPlanningPath)) {
          const archivedCp = readJsonSync<PlanningCheckpointRecord>(
            'planning-checkpoint',
            archivedPlanningPath,
          );
          const archivedReceipt = archivedCp.receipts[receiptKey];
          if (archivedReceipt) {
            if (
              archivedReceipt.payloadDigest !== payloadDigest ||
              !checkoutIdentityEquals(archivedReceipt.sourceCheckout, sourceCheckout)
            ) {
              throw new MissionSpecError(
                'RECEIPT_CONFLICT',
                `Archived receipt for request "${requestId}" does not match payload digest.`,
                { relatedIds: [requestId, changeId] },
              );
            }
            return {
              requestId,
              changeId,
              step,
              checkpointId: archivedReceipt.checkpointId,
              updatedAt: archivedReceipt.updatedAt,
            };
          }
        }
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Change "${changeId}" has been archived without publishing planning request "${requestId}".`,
          { relatedIds: [requestId, changeId] },
        );
      }

      if (!fs.existsSync(activeChangeDir)) {
        throw new MissionSpecError(
          'CHANGE_NOT_FOUND',
          `Change "${changeId}" does not exist at .missionspec/changes/${changeId}.`,
          { path: `.missionspec/changes/${changeId}`, relatedIds: [changeId] },
        );
      }

      const planningCpPath = path.join(activeChangeDir, 'planning-checkpoint.json');
      const existingCp = fs.existsSync(planningCpPath)
        ? readJsonSync<PlanningCheckpointRecord>('planning-checkpoint', planningCpPath)
        : null;

      // A40: Check receipt map BEFORE checking expectedCheckpointId or current draftDigest
      const existingReceipt = existingCp?.receipts[receiptKey];
      if (existingReceipt) {
        if (
          existingReceipt.payloadDigest !== payloadDigest ||
          !checkoutIdentityEquals(existingReceipt.sourceCheckout, sourceCheckout)
        ) {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Request ID "${requestId}" was already used with different planning contents.`,
            { relatedIds: [requestId, changeId] },
          );
        }
        return {
          requestId,
          changeId,
          step,
          checkpointId: existingReceipt.checkpointId,
          updatedAt: existingReceipt.updatedAt,
        };
      }

      // New request: verify expectedCheckpointId and current draftDigest
      const currentCheckpointId = existingCp?.checkpointId ?? null;
      if (currentCheckpointId !== expectedCheckpointId) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Stale expectedCheckpointId (${expectedCheckpointId ?? 'null'}) for change "${changeId}"; current planning checkpoint is "${currentCheckpointId ?? 'null'}".`,
          {
            relatedIds: [requestId, changeId],
            data: {
              currentCheckpointId,
            },
          },
        );
      }

      const liveDigests = computeChangeDigests(activeChangeDir);
      if (liveDigests.draftDigest !== draftDigest) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Draft digest mismatch for change "${changeId}" (submitted: ${draftDigest}, current: ${liveDigests.draftDigest}).`,
          {
            relatedIds: [requestId, changeId],
            data: {
              currentCheckpointId,
              currentDraftDigest: liveDigests.draftDigest,
            },
          },
        );
      }

      const checkpointId = crypto.randomUUID();
      const updatedAt = new Date().toISOString();

      await faultInjector.hit('planning_pause_before_publish');

      const nextRecord: PlanningCheckpointRecord = {
        schemaVersion: 1,
        kind: 'planning',
        checkpointId,
        changeId,
        step,
        draftDigest,
        openQuestion,
        nextAction,
        updatedAt,
        receipts: {
          ...(existingCp?.receipts ?? {}),
          [receiptKey]: {
            sourceCheckout,
            payloadDigest,
            checkpointId,
            updatedAt,
          },
        },
      };

      writeJsonAtomicSync('planning-checkpoint', planningCpPath, nextRecord);
      await faultInjector.hit('planning_pause_after_publish');

      return {
        requestId,
        changeId,
        step,
        checkpointId,
        updatedAt,
      };
    },
  );
}

export async function executeDiscoveryPause(
  options: DiscoveryPauseOptions,
): Promise<DiscoveryPauseResult> {
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  let rawInput: Record<string, unknown> = {};
  if (options.stdin && options.stdin.trim().length > 0) {
    try {
      rawInput = parseStrictJson<Record<string, unknown>>(options.stdin, 'stdin');
    } catch {
      throw new MissionSpecError('USAGE_ERROR', 'Invalid JSON on stdin for Discovery Pause.');
    }
  } else if (options.payload) {
    rawInput = { ...options.payload };
  } else {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Discovery Pause requires JSON input on stdin.',
    );
  }

  if (rawInput.schemaVersion !== 1) {
    throw new MissionSpecError(
      rawInput.schemaVersion === undefined ? 'USAGE_ERROR' : 'SCHEMA_UNSUPPORTED',
      `Invalid or unsupported schemaVersion on Discovery Pause input: ${String(rawInput.schemaVersion)}.`,
    );
  }

  const requestIdRaw = rawInput.requestId;
  if (typeof requestIdRaw !== 'string' || !UUID_REGEX.test(requestIdRaw)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Discovery Pause requires a valid UUID requestId.',
    );
  }
  const requestId = requestIdRaw.toLowerCase();

  const expectedCheckpointIdRaw = rawInput.expectedCheckpointId;
  if (
    expectedCheckpointIdRaw !== null &&
    (typeof expectedCheckpointIdRaw !== 'string' || !UUID_REGEX.test(expectedCheckpointIdRaw))
  ) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'expectedCheckpointId must be null or a valid UUID.',
    );
  }
  const expectedCheckpointId =
    typeof expectedCheckpointIdRaw === 'string'
      ? expectedCheckpointIdRaw.toLowerCase()
      : null;

  const isCreate = options.mode === 'create';
  const title = isCreate
    ? (options.title ?? (typeof rawInput.title === 'string' ? rawInput.title : '')).trim()
    : undefined;

  if (isCreate) {
    if (!title) {
      throw new MissionSpecError(
        'USAGE_ERROR',
        'Discovery create Pause requires a non-empty --title.',
      );
    }
    if (expectedCheckpointId !== null) {
      throw new MissionSpecError(
        'USAGE_ERROR',
        'First Discovery Pause (--discovery) requires expectedCheckpointId: null.',
      );
    }
  }

  const topicId = isCreate
    ? requestId
    : (options.topicId ?? (typeof rawInput.topicId === 'string' ? rawInput.topicId : ''))
        .trim()
        .toLowerCase();

  if (!UUID_REGEX.test(topicId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid Discovery topicId "${topicId}".`);
  }

  const question = rawInput.question;
  if (typeof question !== 'string' || question.trim().length === 0) {
    throw new MissionSpecError('USAGE_ERROR', 'Discovery Pause requires a non-empty question.');
  }
  const findings = Array.isArray(rawInput.findings)
    ? rawInput.findings.map((x) => String(x))
    : null;
  const openQuestions = Array.isArray(rawInput.openQuestions)
    ? rawInput.openQuestions.map((x) => String(x))
    : null;
  const evidenceRefs = Array.isArray(rawInput.evidenceRefs)
    ? rawInput.evidenceRefs.map((x) => String(x))
    : null;
  if (!findings || !openQuestions || !evidenceRefs) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Discovery Pause requires findings, openQuestions, and evidenceRefs arrays.',
    );
  }

  const nextAction = rawInput.nextAction;
  if (typeof nextAction !== 'string' || nextAction.trim().length === 0) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Discovery Pause requires a non-empty nextAction.',
    );
  }

  const observedRevision =
    typeof rawInput.observedRevision === 'string' ? rawInput.observedRevision : null;
  const continuedByChangeId =
    typeof rawInput.continuedByChangeId === 'string' ? rawInput.continuedByChangeId : null;

  const { sourceWorktreeId, sourceCheckout } = verifyPlanningOriginBindings(
    ws,
    rawInput.sourceWorktreeId,
    rawInput.sourceCheckout,
  );

  const operation = isCreate ? 'discovery_create' : 'discovery_update';
  const canonicalPayload = canonicalizeJsonRfc8785({
    operation,
    schemaVersion: 1,
    sourceWorktreeId,
    sourceCheckout,
    topicId,
    expectedCheckpointId,
    ...(isCreate ? { title } : {}),
    question,
    findings,
    openQuestions,
    evidenceRefs,
    nextAction,
    ...(observedRevision ? { observedRevision } : {}),
    ...(continuedByChangeId ? { continuedByChangeId } : {}),
  });
  const payloadDigest = sha256Hex(Buffer.from(canonicalPayload, 'utf8'));

  // A54: Register pending planning request before dispatch
  const pendingRec: PendingPlanningRecord = {
    schemaVersion: 1,
    state: 'pending',
    requestId,
    operation,
    targetId: topicId,
    sourceWorktreeId,
    sourceCheckout,
    expectedCheckpointId,
    question,
    nextAction,
    payloadDigest,
    rawRequest: {
      schemaVersion: 1,
      mode: options.mode,
      ...(title ? { title } : {}),
      topicId,
      sourceWorktreeId,
      sourceCheckout,
      requestId,
      expectedCheckpointId,
      question,
      findings,
      openQuestions,
      evidenceRefs,
      nextAction,
      ...(observedRevision ? { observedRevision } : {}),
      ...(continuedByChangeId ? { continuedByChangeId } : {}),
    },
  };
  registerPendingPlanningRequestSync(ws, pendingRec);
  await faultInjector.hit('planning_pause_after_pending_registered');

  // A48: Serialize under topic lock
  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'topic', targetId: topicId }],
    async () => {
      assertWriteCompatibility(ws);
      const refreshedWs = await resolveWorkspace(options.cwd);
      verifyPlanningOriginBindings(refreshedWs, sourceWorktreeId, sourceCheckout);

      const pendingPath = getPendingPlanningPath(ws.missionSpecGitDir, requestId);
      if (fs.existsSync(pendingPath)) {
        const currentPending = readJsonSync<PendingPlanningRecord>(
          'pending-planning',
          pendingPath,
        );
        if (currentPending.state === 'dismissed') {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Discovery request "${requestId}" was dismissed.`,
            { relatedIds: [requestId, topicId] },
          );
        }
      }

      const topicDirAbs = path.join(ws.missionSpecRoot, 'discovery', topicId);
      const topicCpPath = path.join(topicDirAbs, 'checkpoint.json');
      const existingTopic = fs.existsSync(topicCpPath)
        ? readJsonSync<DiscoveryCheckpointRecord>('discovery-checkpoint', topicCpPath)
        : null;

      const receiptKey = `${sourceWorktreeId}/${requestId}`;
      const existingReceipt = existingTopic?.receipts[receiptKey];
      if (existingReceipt) {
        if (
          existingReceipt.payloadDigest !== payloadDigest ||
          !checkoutIdentityEquals(existingReceipt.sourceCheckout, sourceCheckout)
        ) {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Discovery request "${requestId}" was already used with different contents.`,
            { relatedIds: [requestId, topicId] },
          );
        }
        return {
          requestId,
          topicId: existingReceipt.topicId,
          checkpointId: existingReceipt.checkpointId,
          updatedAt: existingReceipt.updatedAt,
        };
      }

      if (isCreate && existingTopic) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Discovery topic "${topicId}" already exists with different contents.`,
          { relatedIds: [requestId, topicId] },
        );
      }

      if (!isCreate && !existingTopic) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Discovery topic "${topicId}" does not exist.`,
          { relatedIds: [requestId, topicId] },
        );
      }

      const currentCheckpointId = existingTopic?.checkpointId ?? null;
      if (currentCheckpointId !== expectedCheckpointId) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Stale expectedCheckpointId (${expectedCheckpointId ?? 'null'}) for Discovery topic "${topicId}"; current checkpoint is "${currentCheckpointId ?? 'null'}".`,
          {
            relatedIds: [requestId, topicId],
            data: {
              currentCheckpointId,
            },
          },
        );
      }

      const checkpointId = crypto.randomUUID();
      const updatedAt = new Date().toISOString();

      await faultInjector.hit('discovery_pause_before_publish');

      const nextRecord: DiscoveryCheckpointRecord = {
        schemaVersion: 1,
        kind: 'discovery',
        topicId,
        checkpointId,
        title: isCreate ? title! : existingTopic!.title,
        updatedAt,
        question,
        findings,
        openQuestions,
        evidenceRefs,
        nextAction,
        ...(observedRevision !== null
          ? { observedRevision }
          : existingTopic?.observedRevision !== undefined
            ? { observedRevision: existingTopic.observedRevision }
            : {}),
        ...(continuedByChangeId !== null
          ? { continuedByChangeId }
          : existingTopic?.continuedByChangeId !== undefined
            ? { continuedByChangeId: existingTopic.continuedByChangeId }
            : {}),
        receipts: {
          ...(existingTopic?.receipts ?? {}),
          [receiptKey]: {
            sourceCheckout,
            payloadDigest,
            topicId,
            checkpointId,
            updatedAt,
          },
        },
      };

      if (isCreate && !fs.existsSync(topicDirAbs)) {
        const discoveryRoot = path.join(ws.missionSpecRoot, 'discovery');
        fs.mkdirSync(discoveryRoot, { recursive: true });
        const tmpDir = path.join(discoveryRoot, `.tmp-${process.pid}-${crypto.randomUUID()}`);
        fs.mkdirSync(tmpDir, { recursive: true });
        try {
          writeJsonAtomicSync(
            'discovery-checkpoint',
            path.join(tmpDir, 'checkpoint.json'),
            nextRecord,
          );
          fs.renameSync(tmpDir, topicDirAbs);
        } catch (err) {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          throw err;
        }
      } else {
        writeJsonAtomicSync('discovery-checkpoint', topicCpPath, nextRecord);
      }

      await faultInjector.hit('planning_pause_after_publish');

      return {
        requestId,
        topicId,
        checkpointId,
        updatedAt,
      };
    },
  );
}

export async function executePauseRetry(options: {
  cwd: string;
  requestId: string;
}): Promise<PlanningPauseResult | DiscoveryPauseResult> {
  const requestId = options.requestId.trim().toLowerCase();
  if (!UUID_REGEX.test(requestId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid request UUID "${options.requestId}".`);
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  const pendingPath = getPendingPlanningPath(ws.missionSpecGitDir, requestId);
  if (!fs.existsSync(pendingPath)) {
    throw new MissionSpecError(
      'RECEIPT_CONFLICT',
      `No pending planning request found for requestId "${requestId}".`,
      { relatedIds: [requestId] },
    );
  }

  const pending = readJsonSync<PendingPlanningRecord>('pending-planning', pendingPath);
  verifyPlanningOriginBindings(ws, pending.sourceWorktreeId, pending.sourceCheckout);

  if (pending.state === 'dismissed') {
    throw new MissionSpecError(
      'RECEIPT_CONFLICT',
      `Planning request "${requestId}" was dismissed and cannot be retried.`,
      { relatedIds: [requestId, pending.targetId] },
    );
  }

  if (pending.state === 'acknowledged' && pending.receipt) {
    if (
      pending.operation === 'discovery_create' ||
      pending.operation === 'discovery_update'
    ) {
      return {
        requestId,
        topicId: pending.receipt.topicId ?? pending.targetId,
        checkpointId: pending.receipt.checkpointId,
        updatedAt: pending.receipt.updatedAt,
      };
    }
    return {
      requestId,
      changeId: pending.targetId,
      step: pending.operation,
      checkpointId: pending.receipt.checkpointId,
      updatedAt: pending.receipt.updatedAt,
    };
  }

  if (pending.operation === 'discovery_create' || pending.operation === 'discovery_update') {
    const raw = pending.rawRequest;
    return await executeDiscoveryPause({
      cwd: options.cwd,
      mode: pending.operation === 'discovery_create' ? 'create' : 'update',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      topicId: pending.targetId,
      payload: raw as unknown as Partial<DiscoveryPauseInputPayload>,
    });
  }

  return await executePlanningPause({
    cwd: options.cwd,
    changeId: pending.targetId,
    step: pending.operation,
    payload: pending.rawRequest as unknown as Partial<PlanningPauseInputPayload>,
  });
}

export interface PauseAckResult {
  requestId: string;
  acknowledged: true;
  targetId: string;
  topicId?: string;
  changeId?: string;
  checkpointId: string;
  updatedAt: string;
}

export async function executePauseAck(options: {
  cwd: string;
  requestId: string;
  checkpointId: string;
}): Promise<PauseAckResult> {
  const requestId = options.requestId.trim().toLowerCase();
  const checkpointId = options.checkpointId.trim().toLowerCase();
  if (!UUID_REGEX.test(requestId) || !UUID_REGEX.test(checkpointId)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Both --ack <request-id> and --checkpoint <checkpoint-id> must be valid UUIDs.',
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

  const pendingPath = getPendingPlanningPath(ws.missionSpecGitDir, requestId);
  if (!fs.existsSync(pendingPath)) {
    throw new MissionSpecError(
      'RECEIPT_CONFLICT',
      `No pending planning record found for requestId "${requestId}".`,
      { relatedIds: [requestId] },
    );
  }

  const pending = readJsonSync<PendingPlanningRecord>('pending-planning', pendingPath);
  verifyPlanningOriginBindings(ws, pending.sourceWorktreeId, pending.sourceCheckout);

  if (pending.state === 'dismissed') {
    throw new MissionSpecError(
      'RECEIPT_CONFLICT',
      `Planning request "${requestId}" was dismissed and cannot be acknowledged.`,
      { relatedIds: [requestId, pending.targetId] },
    );
  }

  const isDiscovery =
    pending.operation === 'discovery_create' || pending.operation === 'discovery_update';
  const lockReq = isDiscovery
    ? ({ kind: 'topic' as const, targetId: pending.targetId })
    : ({ kind: 'change' as const, targetId: pending.targetId });

  return await withOrderedLocks(ws.missionSpecGitDir, [lockReq], async () => {
    const receiptKey = `${ws.sourceWorktreeId}/${requestId}`;
    let verifiedReceipt: {
      checkpointId: string;
      updatedAt: string;
      payloadDigest: string;
      sourceCheckout: CheckoutIdentity;
      topicId?: string;
    } | null = null;

    if (isDiscovery) {
      const topicCpPath = path.join(
        ws.missionSpecRoot,
        'discovery',
        pending.targetId,
        'checkpoint.json',
      );
      if (fs.existsSync(topicCpPath)) {
        const topicCp = readJsonSync<DiscoveryCheckpointRecord>(
          'discovery-checkpoint',
          topicCpPath,
        );
        verifiedReceipt = topicCp.receipts[receiptKey] ?? null;
      }
    } else {
      const activePath = path.join(
        ws.missionSpecRoot,
        'changes',
        pending.targetId,
        'planning-checkpoint.json',
      );
      const archivedPath = path.join(
        ws.missionSpecRoot,
        'archive',
        pending.targetId,
        'planning-checkpoint.json',
      );
      const targetPath = fs.existsSync(activePath)
        ? activePath
        : fs.existsSync(archivedPath)
          ? archivedPath
          : null;
      if (targetPath) {
        const planningCp = readJsonSync<PlanningCheckpointRecord>(
          'planning-checkpoint',
          targetPath,
        );
        verifiedReceipt = planningCp.receipts[receiptKey] ?? null;
      }
    }

    if (
      !verifiedReceipt ||
      verifiedReceipt.checkpointId !== checkpointId ||
      verifiedReceipt.payloadDigest !== pending.payloadDigest ||
      !checkoutIdentityEquals(verifiedReceipt.sourceCheckout, pending.sourceCheckout)
    ) {
      throw new MissionSpecError(
        'RECEIPT_CONFLICT',
        `Cannot acknowledge request "${requestId}": no matching published receipt found for checkpoint "${checkpointId}".`,
        { relatedIds: [requestId, checkpointId] },
      );
    }

    const updatedPending: PendingPlanningRecord = {
      ...pending,
      state: 'acknowledged',
      receipt: {
        ...(isDiscovery ? { topicId: pending.targetId } : {}),
        checkpointId: verifiedReceipt.checkpointId,
        updatedAt: verifiedReceipt.updatedAt,
      },
    };
    writeJsonAtomicSync('pending-planning', pendingPath, updatedPending);

    return {
      requestId,
      acknowledged: true,
      targetId: pending.targetId,
      ...(isDiscovery ? { topicId: pending.targetId } : { changeId: pending.targetId }),
      checkpointId: verifiedReceipt.checkpointId,
      updatedAt: verifiedReceipt.updatedAt,
    };
  });
}

export interface PauseDismissResult {
  requestId: string;
  dismissed: true;
  targetId: string;
  observedWinnerCheckpointId: string | null;
}

export async function executePauseDismiss(options: {
  cwd: string;
  requestId: string;
}): Promise<PauseDismissResult> {
  const requestId = options.requestId.trim().toLowerCase();
  if (!UUID_REGEX.test(requestId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid request UUID "${options.requestId}".`);
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  const pendingPath = getPendingPlanningPath(ws.missionSpecGitDir, requestId);
  if (!fs.existsSync(pendingPath)) {
    throw new MissionSpecError(
      'RECEIPT_CONFLICT',
      `No pending planning record found for requestId "${requestId}".`,
      { relatedIds: [requestId] },
    );
  }

  const initialPending = readJsonSync<PendingPlanningRecord>('pending-planning', pendingPath);
  verifyPlanningOriginBindings(
    ws,
    initialPending.sourceWorktreeId,
    initialPending.sourceCheckout,
  );

  const isDiscovery =
    initialPending.operation === 'discovery_create' ||
    initialPending.operation === 'discovery_update';
  const lockReq = isDiscovery
    ? ({ kind: 'topic' as const, targetId: initialPending.targetId })
    : ({ kind: 'change' as const, targetId: initialPending.targetId });

  return await withOrderedLocks(ws.missionSpecGitDir, [lockReq], async () => {
    const pending = readJsonSync<PendingPlanningRecord>('pending-planning', pendingPath);
    if (pending.state === 'dismissed') {
      return {
        requestId,
        dismissed: true,
        targetId: pending.targetId,
        observedWinnerCheckpointId: pending.observedWinnerCheckpointId ?? null,
      };
    }

    const receiptKey = `${ws.sourceWorktreeId}/${requestId}`;
    let observedWinnerCheckpointId: string | null = null;
    let isStaleOrArchivedUnpublished = false;

    if (isDiscovery) {
      const topicCpPath = path.join(
        ws.missionSpecRoot,
        'discovery',
        pending.targetId,
        'checkpoint.json',
      );
      const topicCp = fs.existsSync(topicCpPath)
        ? readJsonSync<DiscoveryCheckpointRecord>('discovery-checkpoint', topicCpPath)
        : null;
      if (topicCp?.receipts[receiptKey]) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Discovery request "${requestId}" was already published and cannot be dismissed as stale.`,
          { relatedIds: [requestId, pending.targetId] },
        );
      }
      observedWinnerCheckpointId = topicCp?.checkpointId ?? null;
      isStaleOrArchivedUnpublished =
        observedWinnerCheckpointId !== pending.expectedCheckpointId;
    } else {
      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (
        pendingJournals.some(
          (j) => j.operation === 'archive' && j.changeId === pending.targetId,
        )
      ) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Change "${pending.targetId}" has a pending Archive transaction.`,
          { relatedIds: [pending.targetId] },
        );
      }

      const activeChangeDir = path.join(ws.missionSpecRoot, 'changes', pending.targetId);
      const archivedChangeDir = path.join(ws.missionSpecRoot, 'archive', pending.targetId);

      if (!fs.existsSync(activeChangeDir) && fs.existsSync(archivedChangeDir)) {
        // A61: Archived change
        const archivedPlanningPath = path.join(archivedChangeDir, 'planning-checkpoint.json');
        const archivedCp = fs.existsSync(archivedPlanningPath)
          ? readJsonSync<PlanningCheckpointRecord>('planning-checkpoint', archivedPlanningPath)
          : null;
        if (archivedCp?.receipts[receiptKey]) {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Planning request "${requestId}" was published before Archive and cannot be dismissed as unpublished.`,
            { relatedIds: [requestId, pending.targetId] },
          );
        }
        observedWinnerCheckpointId = archivedCp?.checkpointId ?? null;
        isStaleOrArchivedUnpublished = true;
      } else if (fs.existsSync(activeChangeDir)) {
        const activePlanningPath = path.join(activeChangeDir, 'planning-checkpoint.json');
        const activeCp = fs.existsSync(activePlanningPath)
          ? readJsonSync<PlanningCheckpointRecord>('planning-checkpoint', activePlanningPath)
          : null;
        if (activeCp?.receipts[receiptKey]) {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Planning request "${requestId}" was already published and cannot be dismissed as stale.`,
            { relatedIds: [requestId, pending.targetId] },
          );
        }
        observedWinnerCheckpointId = activeCp?.checkpointId ?? null;
        const liveDigests = computeChangeDigests(activeChangeDir);
        isStaleOrArchivedUnpublished =
          observedWinnerCheckpointId !== pending.expectedCheckpointId ||
          liveDigests.draftDigest !== pending.draftDigest;
      } else {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Target change "${pending.targetId}" is missing from both active changes and archive.`,
          { relatedIds: [requestId, pending.targetId] },
        );
      }
    }

    if (!isStaleOrArchivedUnpublished) {
      throw new MissionSpecError(
        'RECEIPT_CONFLICT',
        `Planning request "${requestId}" is still eligible to retry and is not stale.`,
        { relatedIds: [requestId, pending.targetId] },
      );
    }

    const dismissedRecord: PendingPlanningRecord = {
      ...pending,
      state: 'dismissed',
      observedWinnerCheckpointId,
    };
    writeJsonAtomicSync('pending-planning', pendingPath, dismissedRecord);

    return {
      requestId,
      dismissed: true,
      targetId: pending.targetId,
      observedWinnerCheckpointId,
    };
  });
}

export interface ResumePlanningResult {
  changeId: string;
  kind: 'planning';
  checkpointId: string;
  step: 'draft' | 'review';
  savedDraftDigest: string;
  currentDraftDigest: string;
  draftDrifted: boolean;
  openQuestion: string | null;
  nextAction: string;
  updatedAt: string;
}

export async function executeResumePlanning(options: {
  cwd: string;
  changeId: string;
}): Promise<ResumePlanningResult> {
  const changeId = options.changeId.trim();
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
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

  const planningCpPath = path.join(changeDirAbs, 'planning-checkpoint.json');
  if (!fs.existsSync(planningCpPath)) {
    throw new MissionSpecError(
      'HANDOFF_CHECKPOINT_MISSING',
      `No planning checkpoint exists for change "${changeId}".`,
      { path: `.missionspec/changes/${changeId}/planning-checkpoint.json`, relatedIds: [changeId] },
    );
  }

  const planningCp = readJsonSync<PlanningCheckpointRecord>(
    'planning-checkpoint',
    planningCpPath,
    `.missionspec/changes/${changeId}/planning-checkpoint.json`,
  );
  const currentDigests = computeChangeDigests(changeDirAbs);

  return {
    changeId,
    kind: 'planning',
    checkpointId: planningCp.checkpointId,
    step: planningCp.step,
    savedDraftDigest: planningCp.draftDigest,
    currentDraftDigest: currentDigests.draftDigest,
    draftDrifted: currentDigests.draftDigest !== planningCp.draftDigest,
    openQuestion: planningCp.openQuestion,
    nextAction: planningCp.nextAction,
    updatedAt: planningCp.updatedAt,
  };
}

export interface ResumeTopicResult {
  topicId: string;
  kind: 'discovery';
  checkpointId: string;
  title: string;
  question: string;
  findings: string[];
  openQuestions: string[];
  evidenceRefs: string[];
  nextAction: string;
  observedRevision?: string | null;
  continuedByChangeId?: string | null;
  updatedAt: string;
}

export async function executeResumeTopic(options: {
  cwd: string;
  topicId: string;
}): Promise<ResumeTopicResult> {
  const topicId = options.topicId.trim().toLowerCase();
  if (!UUID_REGEX.test(topicId)) {
    throw new MissionSpecError('USAGE_ERROR', `Invalid Discovery topicId "${options.topicId}".`);
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  const topicCpPath = path.join(ws.missionSpecRoot, 'discovery', topicId, 'checkpoint.json');
  if (!fs.existsSync(topicCpPath)) {
    throw new MissionSpecError(
      'SPEC_NOT_FOUND',
      `Discovery topic "${topicId}" does not exist.`,
      { path: `.missionspec/discovery/${topicId}/checkpoint.json`, relatedIds: [topicId] },
    );
  }

  const rec = readJsonSync<DiscoveryCheckpointRecord>(
    'discovery-checkpoint',
    topicCpPath,
    `.missionspec/discovery/${topicId}/checkpoint.json`,
  );

  return {
    topicId: rec.topicId,
    kind: 'discovery',
    checkpointId: rec.checkpointId,
    title: rec.title,
    question: rec.question,
    findings: rec.findings,
    openQuestions: rec.openQuestions,
    evidenceRefs: rec.evidenceRefs,
    nextAction: rec.nextAction,
    ...(rec.observedRevision !== undefined ? { observedRevision: rec.observedRevision } : {}),
    ...(rec.continuedByChangeId !== undefined
      ? { continuedByChangeId: rec.continuedByChangeId }
      : {}),
    updatedAt: rec.updatedAt,
  };
}
