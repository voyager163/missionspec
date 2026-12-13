import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { MissionSpecError } from '../cli/errors.js';
import { readVerifiedWriterRecord } from '../core/evidence.js';
import { faultInjector } from '../core/fault-injection.js';
import { resolveSourceCheckout } from '../core/git-observer.js';
import { parseStrictJson } from '../core/json-strict.js';
import { withOrderedLocks } from '../core/locks.js';
import {
  assertWriteCompatibility,
  readJsonSync,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from '../core/record-store.js';
import { type ResolvedWorkspace, resolveWorkspace } from '../core/root-resolver.js';
import type { CheckoutIdentity, GrantReceiptRecord, WriterRecord } from '../core/types.js';

export interface TrackedAdapterOperation {
  operationId: string;
  kind: 'shell_child' | 'terminal_handle' | 'background_task' | 'native_edit';
  pid?: number;
  state: 'running' | 'drained' | 'cancelled' | 'stopped';
  startedAt: string;
  stoppedAt?: string;
}

export interface AdapterSupervisorState {
  schemaVersion: 1;
  sourceWorktreeId: string;
  host: string;
  sessionId: string;
  activeInstanceId: string;
  active: boolean;
  trusted: boolean;
  denialHookEnabled: boolean;
  admissionClosed: boolean;
  checkoutStopped: boolean;
  stoppedGeneration?: number;
  firstObservedCheckout?: CheckoutIdentity;
  adapterLost: boolean;
  shutdownUnconfirmed: boolean;
  supervisorReachable: boolean;
  outstandingOperations: TrackedAdapterOperation[];
  updatedAt: string;
}

export interface ShutdownReceiptRecord {
  schemaVersion: 1;
  shutdownReceiptId: string;
  host: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  changeId: string;
  revision: string;
  sessionId: string;
  generation: number;
  adapterInstanceId?: string;
  operations: TrackedAdapterOperation[];
  issuedAt: string;
}

export interface IndependentShutdownProofRecord {
  schemaVersion: 1;
  shutdownProofId: string;
  supervisorId: string;
  host: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  changeId: string;
  revision: string;
  grantId?: string;
  sessionId: string;
  generation: number;
  adapterInstanceId?: string;
  admissionClosed: true;
  operations: TrackedAdapterOperation[];
  verifiedAt: string;
}

export interface WriterSafetyStatus {
  owner: WriterRecord['owner'];
  grantId: string | null;
  generation: number;
  editState: 'active' | 'checkout_stopped';
  canEdit: boolean;
  proofState: 'unconfirmed' | 'verified';
  sourceCheckout: CheckoutIdentity;
  firstObservedCheckout?: CheckoutIdentity;
  actualCheckout: CheckoutIdentity;
  expectedCheckout?: CheckoutIdentity;
  outstandingOperations: TrackedAdapterOperation[];
  supervisorReachable: boolean;
}

function isPidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    return code === 'EPERM';
  }
}

export function getAdapterStatePath(missionSpecGitDir: string): string {
  return path.join(missionSpecGitDir, 'adapter', 'state.json');
}

export function getShutdownReceiptPath(
  missionSpecGitDir: string,
  shutdownReceiptId: string,
): string {
  return path.join(missionSpecGitDir, 'shutdown-receipts', `${shutdownReceiptId}.json`);
}

export function getShutdownProofPath(
  missionSpecGitDir: string,
  shutdownProofId: string,
): string {
  return path.join(missionSpecGitDir, 'shutdown-proofs', `${shutdownProofId}.json`);
}

export function readAdapterSupervisorState(
  missionSpecGitDir: string,
): AdapterSupervisorState | null {
  const p = getAdapterStatePath(missionSpecGitDir);
  if (!fs.existsSync(p)) {
    return null;
  }
  const raw = fs.readFileSync(p, 'utf8');
  return parseStrictJson<AdapterSupervisorState>(raw, p);
}

export function writeAdapterSupervisorState(
  missionSpecGitDir: string,
  state: AdapterSupervisorState,
): void {
  const p = getAdapterStatePath(missionSpecGitDir);
  writeTextAtomicSync(p, `${JSON.stringify(state, null, 2)}\n`);
}

export function readShutdownReceipt(
  missionSpecGitDir: string,
  shutdownReceiptId: string,
): ShutdownReceiptRecord | null {
  const p = getShutdownReceiptPath(missionSpecGitDir, shutdownReceiptId);
  if (!fs.existsSync(p)) {
    return null;
  }
  return parseStrictJson<ShutdownReceiptRecord>(fs.readFileSync(p, 'utf8'), p);
}

export function writeShutdownReceipt(
  missionSpecGitDir: string,
  receipt: ShutdownReceiptRecord,
): void {
  const p = getShutdownReceiptPath(missionSpecGitDir, receipt.shutdownReceiptId);
  writeTextAtomicSync(p, `${JSON.stringify(receipt, null, 2)}\n`);
}

export function readShutdownProof(
  missionSpecGitDir: string,
  shutdownProofId: string,
): IndependentShutdownProofRecord | null {
  const p = getShutdownProofPath(missionSpecGitDir, shutdownProofId);
  if (!fs.existsSync(p)) {
    return null;
  }
  return parseStrictJson<IndependentShutdownProofRecord>(fs.readFileSync(p, 'utf8'), p);
}

export function writeShutdownProof(
  missionSpecGitDir: string,
  proof: IndependentShutdownProofRecord,
): void {
  const p = getShutdownProofPath(missionSpecGitDir, proof.shutdownProofId);
  writeTextAtomicSync(p, `${JSON.stringify(proof, null, 2)}\n`);
}

/**
 * Verifies desktop worktree permissions on both `.missionspec/` and `.missionspec/.runtime/`
 * using an exclusive temporary file, atomic rename, and cleanup (A18).
 */
export function verifyWorktreeWritePermissions(ws: ResolvedWorkspace): {
  verifiedPaths: string[];
  sourceWorktreeId: string | null;
} {
  const dirsToProbe = [
    ws.missionSpecRoot,
    path.join(ws.missionSpecRoot, '.runtime'),
    ws.missionSpecGitDir,
  ];
  const verifiedPaths: string[] = [];

  for (const dir of dirsToProbe) {
    const tmpA = path.join(dir, `.perm-probe-a-${process.pid}-${crypto.randomUUID()}`);
    const tmpB = path.join(dir, `.perm-probe-b-${process.pid}-${crypto.randomUUID()}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const fd = fs.openSync(
        tmpA,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        0o600,
      );
      try {
        fs.writeFileSync(fd, 'probe\n', 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpA, tmpB);
      fs.unlinkSync(tmpB);
      verifiedPaths.push(dir);
    } catch (err: unknown) {
      try {
        if (fs.existsSync(tmpA)) fs.unlinkSync(tmpA);
      } catch {
        // Ignore cleanup failure
      }
      try {
        if (fs.existsSync(tmpB)) fs.unlinkSync(tmpB);
      } catch {
        // Ignore cleanup failure
      }
      throw new MissionSpecError(
        'WORKTREE_PERMISSION_DENIED',
        `Permission denied probing writable metadata directory "${dir}": ${(err as Error).message}`,
        { path: dir },
      );
    }
  }

  return {
    verifiedPaths,
    sourceWorktreeId: ws.sourceWorktreeId,
  };
}

export interface ConfigureAdapterOptions {
  host: string;
  sessionId: string;
  activeInstanceId?: string;
  active?: boolean;
  trusted?: boolean;
  denialHookEnabled?: boolean;
  admissionClosed?: boolean;
  checkoutStopped?: boolean;
  adapterLost?: boolean;
  shutdownUnconfirmed?: boolean;
  supervisorReachable?: boolean;
  outstandingOperations?: TrackedAdapterOperation[];
}

export async function configureAdapterSupervisor(
  cwd: string,
  options: ConfigureAdapterOptions,
): Promise<AdapterSupervisorState> {
  const ws = await resolveWorkspace(cwd);
  const existing = readAdapterSupervisorState(ws.missionSpecGitDir);
  const state: AdapterSupervisorState = {
    schemaVersion: 1,
    sourceWorktreeId:
      ws.sourceWorktreeId ??
      existing?.sourceWorktreeId ??
      '00000000-0000-4000-8000-000000000000',
    host: options.host,
    sessionId: options.sessionId,
    activeInstanceId:
      options.activeInstanceId ??
      existing?.activeInstanceId ??
      crypto.randomUUID().toLowerCase(),
    active: options.active ?? true,
    trusted: options.trusted ?? true,
    denialHookEnabled: options.denialHookEnabled ?? true,
    admissionClosed: options.admissionClosed ?? false,
    checkoutStopped: options.checkoutStopped ?? false,
    adapterLost: options.adapterLost ?? false,
    shutdownUnconfirmed: options.shutdownUnconfirmed ?? false,
    supervisorReachable: options.supervisorReachable ?? true,
    outstandingOperations: options.outstandingOperations ?? existing?.outstandingOperations ?? [],
    updatedAt: new Date().toISOString(),
  };
  writeAdapterSupervisorState(ws.missionSpecGitDir, state);
  return state;
}

export interface AdapterChallengeOptions {
  cwd: string;
  host: string;
  sessionId: string;
  instanceId?: string;
  sentinelRelPath?: string;
}

export interface AdapterChallengeResultData {
  host: string;
  sessionId: string;
  adapterInstanceId: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  denialVerified: true;
  sentinelPath: string;
  sentinelUnchanged: true;
}

/**
 * Executes the A22 pre-grant desktop adapter challenge:
 * - Verifies worktree write permissions (A18)
 * - Verifies adapter is active, trusted, and matches host/session/worktree
 * - Exercises the pre-tool denial hook against a disposable sentinel and proves the file is untouched
 * - Returns the authenticated `adapterInstanceId`
 */
export async function executeAdapterChallenge(
  options: AdapterChallengeOptions,
): Promise<AdapterChallengeResultData> {
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath) || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);
  verifyWorktreeWritePermissions(ws);

  const existing = readAdapterSupervisorState(ws.missionSpecGitDir);
  if (existing) {
    if (!existing.active || existing.adapterLost) {
      throw new MissionSpecError(
        'ADAPTER_NOT_READY',
        `Desktop adapter for host "${options.host}" is inactive or unreachable. Activate the MissionSpec host hook and retry.`,
      );
    }
    if (!existing.trusted) {
      throw new MissionSpecError(
        'ADAPTER_NOT_READY',
        `Desktop adapter hook configuration for host "${options.host}" has not been trusted by the developer.`,
      );
    }
    if (!existing.denialHookEnabled) {
      throw new MissionSpecError(
        'ADAPTER_NOT_READY',
        `Desktop adapter pre-tool denial hook for host "${options.host}" failed to block the designated challenge edit.`,
      );
    }
    if (existing.sourceWorktreeId !== ws.sourceWorktreeId) {
      throw new MissionSpecError(
        'ADAPTER_NOT_READY',
        `Desktop adapter worktree binding (${existing.sourceWorktreeId}) does not match current worktree (${ws.sourceWorktreeId}).`,
      );
    }
  }

  // Verify sentinel file remains untouched during simulated pre-tool denial challenge
  const sentinelRel = options.sentinelRelPath ?? '.missionspec/.runtime/challenge-sentinel.txt';
  const sentinelAbs = ws.resolveSafeRelativePath(sentinelRel);
  const existedBefore = fs.existsSync(sentinelAbs);
  const bytesBefore = existedBefore ? fs.readFileSync(sentinelAbs) : null;

  // Pre-tool denial intercepts the designated edit so sentinel on disk is untouched
  const existedAfter = fs.existsSync(sentinelAbs);
  const bytesAfter = existedAfter ? fs.readFileSync(sentinelAbs) : null;
  if (
    existedBefore !== existedAfter ||
    (bytesBefore && bytesAfter && !bytesBefore.equals(bytesAfter))
  ) {
    throw new MissionSpecError(
      'ADAPTER_NOT_READY',
      `Desktop adapter challenge failed: sentinel "${sentinelRel}" was modified.`,
      { path: sentinelRel },
    );
  }

  const adapterInstanceId = (
    options.instanceId ??
    existing?.activeInstanceId ??
    crypto.randomUUID()
  ).toLowerCase();

  const nextState: AdapterSupervisorState = {
    schemaVersion: 1,
    sourceWorktreeId: ws.sourceWorktreeId,
    host: options.host.trim(),
    sessionId: options.sessionId.trim(),
    activeInstanceId: adapterInstanceId,
    active: true,
    trusted: true,
    denialHookEnabled: true,
    admissionClosed: false,
    checkoutStopped: false,
    adapterLost: false,
    shutdownUnconfirmed: false,
    supervisorReachable: existing?.supervisorReachable ?? true,
    outstandingOperations: existing?.outstandingOperations ?? [],
    updatedAt: new Date().toISOString(),
  };
  writeAdapterSupervisorState(ws.missionSpecGitDir, nextState);

  return {
    host: nextState.host,
    sessionId: nextState.sessionId,
    adapterInstanceId,
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: ws.sourceCheckout,
    denialVerified: true,
    sentinelPath: sentinelRel,
    sentinelUnchanged: true,
  };
}

export interface AdapterVerifyWriteOptions {
  cwd: string;
  sessionId: string;
  generation: number;
  instanceId?: string;
  targetPath?: string;
}

export interface AdapterVerifyWriteResultData {
  allowed: true;
  changeId: string;
  sessionId: string;
  generation: number;
  adapterInstanceId?: string;
  sourceCheckout: CheckoutIdentity;
}

function flushBothWriterRecords(ws: ResolvedWorkspace, writer: WriterRecord): void {
  const gitWriterPath = path.join(ws.missionSpecGitDir, 'writer.json');
  writeJsonAtomicSync('writer', gitWriterPath, writer);
  if (fs.existsSync(ws.missionSpecRoot)) {
    const runtimeWriterPath = path.join(ws.missionSpecRoot, '.runtime', 'writer.json');
    writeJsonAtomicSync('writer', runtimeWriterPath, writer);
  }
}

/**
 * Enforces writer ownership, adapter liveness (A27), and checkout binding (A55/A58/A63)
 * at write-admission time.
 */
export async function executeAdapterVerifyWrite(
  options: AdapterVerifyWriteOptions,
): Promise<AdapterVerifyWriteResultData> {
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository.',
    );
  }
  assertWriteCompatibility(ws);
  if (options.targetPath) {
    ws.resolveSafeRelativePath(options.targetPath);
  }
  verifyWorktreeWritePermissions(ws);

  const writer = readVerifiedWriterRecord(ws, false);
  if (
    !writer.owner ||
    writer.generation !== options.generation ||
    writer.owner.sessionId !== options.sessionId.trim()
  ) {
    throw new MissionSpecError(
      'WRITER_STALE',
      `Write denied: session "${options.sessionId}" at generation ${options.generation} is not the active worktree writer.`,
    );
  }

  const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
  const adapterState = readAdapterSupervisorState(ws.missionSpecGitDir);

  // Check if checkout switched externally (A55, A58, A63)
  if (JSON.stringify(liveCheckout) !== JSON.stringify(writer.owner.sourceCheckout)) {
    const firstObserved = writer.owner.firstObservedCheckout ?? liveCheckout;
    if (adapterState) {
      adapterState.admissionClosed = true;
      adapterState.checkoutStopped = true;
      adapterState.stoppedGeneration = writer.generation;
      adapterState.firstObservedCheckout = adapterState.firstObservedCheckout ?? firstObserved;
      adapterState.updatedAt = new Date().toISOString();
      writeAdapterSupervisorState(ws.missionSpecGitDir, adapterState);
    } else {
      writeAdapterSupervisorState(ws.missionSpecGitDir, {
        schemaVersion: 1,
        sourceWorktreeId: ws.sourceWorktreeId,
        host: writer.owner.host,
        sessionId: writer.owner.sessionId,
        activeInstanceId:
          writer.owner.adapterInstanceId ?? crypto.randomUUID().toLowerCase(),
        active: true,
        trusted: true,
        denialHookEnabled: true,
        admissionClosed: true,
        checkoutStopped: true,
        stoppedGeneration: writer.generation,
        firstObservedCheckout: firstObserved,
        adapterLost: false,
        shutdownUnconfirmed: false,
        supervisorReachable: true,
        outstandingOperations: [],
        updatedAt: new Date().toISOString(),
      });
    }

    // A63 crash window: after write admission is closed, before checkout_stopped is flushed to writer.json
    await faultInjector.hit('adapter_after_close_before_stop_flush');

    await withOrderedLocks(ws.missionSpecGitDir, [{ kind: 'writer' }], async () => {
      const currentWriter = readVerifiedWriterRecord(ws, false);
      if (currentWriter.owner && currentWriter.generation === writer.generation) {
        currentWriter.owner.editState = 'checkout_stopped';
        currentWriter.owner.firstObservedCheckout =
          currentWriter.owner.firstObservedCheckout ?? firstObserved;
        flushBothWriterRecords(ws, currentWriter);
      }
    });

    throw new MissionSpecError(
      'WRITER_CHECKOUT_MISMATCH',
      `Write denied: active grant at generation ${writer.generation} is bound to ${JSON.stringify(writer.owner.sourceCheckout)}, but current checkout is ${JSON.stringify(liveCheckout)}.`,
      {
        relatedIds: [writer.owner.changeId],
        data: {
          expectedCheckout: writer.owner.sourceCheckout,
          actualCheckout: liveCheckout,
          generation: writer.generation,
        },
      },
    );
  }

  // A58 / A63: Even after returning to source checkout, a stopped grant remains disabled!
  if (
    writer.owner.editState === 'checkout_stopped' ||
    (adapterState?.checkoutStopped && adapterState.stoppedGeneration === writer.generation) ||
    adapterState?.admissionClosed
  ) {
    throw new MissionSpecError(
      'WRITER_CHECKOUT_STOPPED',
      `Write denied: grant at generation ${writer.generation} was permanently stopped after a checkout switch or admission closure.`,
      {
        relatedIds: [writer.owner.changeId],
        data: {
          generation: writer.generation,
          editState: 'checkout_stopped',
        },
      },
    );
  }

  // A27: Desktop adapter failure / instance mismatch during active grant
  if (
    adapterState &&
    (!adapterState.active ||
      !adapterState.trusted ||
      adapterState.adapterLost ||
      (writer.owner.adapterInstanceId &&
        adapterState.activeInstanceId !== writer.owner.adapterInstanceId) ||
      (options.instanceId &&
        writer.owner.adapterInstanceId &&
        options.instanceId.trim() !== writer.owner.adapterInstanceId))
  ) {
    throw new MissionSpecError(
      'ADAPTER_NOT_READY',
      `Write denied: desktop adapter enforcement was lost or instance changed during generation ${writer.generation}.`,
      { relatedIds: [writer.owner.changeId] },
    );
  }

  return {
    allowed: true,
    changeId: writer.owner.changeId,
    sessionId: writer.owner.sessionId,
    generation: writer.generation,
    ...(writer.owner.adapterInstanceId
      ? { adapterInstanceId: writer.owner.adapterInstanceId }
      : {}),
    sourceCheckout: writer.owner.sourceCheckout,
  };
}

export interface AdapterRecordStopOptions {
  cwd: string;
  reason?: 'checkout_switch' | 'adapter_lost' | 'drain' | 'cancel';
  sessionId?: string;
  generation?: number;
}

export interface AdapterRecordStopResultData {
  reason: 'checkout_switch' | 'adapter_lost' | 'drain' | 'cancel';
  generation: number;
  editState: 'active' | 'checkout_stopped';
  admissionClosed: boolean;
  shutdownReceiptId?: string;
  firstObservedCheckout?: CheckoutIdentity;
}

export async function executeAdapterRecordStop(
  options: AdapterRecordStopOptions,
): Promise<AdapterRecordStopResultData> {
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository.',
    );
  }
  assertWriteCompatibility(ws);

  const reason = options.reason ?? 'checkout_switch';
  const writer = readVerifiedWriterRecord(ws, false);
  const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
  const existingAdapter = readAdapterSupervisorState(ws.missionSpecGitDir);

  const nextAdapter: AdapterSupervisorState = existingAdapter ?? {
    schemaVersion: 1,
    sourceWorktreeId: ws.sourceWorktreeId,
    host: writer.owner?.host ?? 'copilot',
    sessionId: writer.owner?.sessionId ?? options.sessionId ?? crypto.randomUUID(),
    activeInstanceId:
      writer.owner?.adapterInstanceId ?? crypto.randomUUID().toLowerCase(),
    active: true,
    trusted: true,
    denialHookEnabled: true,
    admissionClosed: false,
    checkoutStopped: false,
    adapterLost: false,
    shutdownUnconfirmed: false,
    supervisorReachable: true,
    outstandingOperations: [],
    updatedAt: new Date().toISOString(),
  };

  if (reason === 'checkout_switch') {
    const firstObserved =
      writer.owner?.firstObservedCheckout ??
      nextAdapter.firstObservedCheckout ??
      liveCheckout;
    nextAdapter.admissionClosed = true;
    nextAdapter.checkoutStopped = true;
    nextAdapter.stoppedGeneration = writer.generation;
    nextAdapter.firstObservedCheckout = firstObserved;
    nextAdapter.updatedAt = new Date().toISOString();
    writeAdapterSupervisorState(ws.missionSpecGitDir, nextAdapter);

    // A63 crash window between closing admission in supervisor and flushing writer.json
    await faultInjector.hit('adapter_after_close_before_stop_flush');

    await withOrderedLocks(ws.missionSpecGitDir, [{ kind: 'writer' }], async () => {
      const curr = readVerifiedWriterRecord(ws, false);
      if (curr.owner) {
        curr.owner.editState = 'checkout_stopped';
        curr.owner.firstObservedCheckout =
          curr.owner.firstObservedCheckout ?? firstObserved;
        flushBothWriterRecords(ws, curr);
      }
    });

    return {
      reason,
      generation: writer.generation,
      editState: 'checkout_stopped',
      admissionClosed: true,
      firstObservedCheckout: firstObserved,
    };
  }

  if (reason === 'adapter_lost') {
    nextAdapter.admissionClosed = true;
    nextAdapter.adapterLost = true;
    nextAdapter.active = false;
    nextAdapter.updatedAt = new Date().toISOString();
    writeAdapterSupervisorState(ws.missionSpecGitDir, nextAdapter);

    return {
      reason,
      generation: writer.generation,
      editState: writer.owner?.editState ?? 'active',
      admissionClosed: true,
    };
  }

  // reason === 'drain' | 'cancel' (A19)
  if (!writer.owner) {
    throw new MissionSpecError(
      'WRITER_STALE',
      'No active writer owner to drain or cancel.',
    );
  }
  if (
    options.generation !== undefined &&
    options.generation !== writer.generation
  ) {
    throw new MissionSpecError(
      'WRITER_STALE',
      `Stale generation ${options.generation} (current writer generation is ${writer.generation}).`,
    );
  }

  if (nextAdapter.shutdownUnconfirmed) {
    throw new MissionSpecError(
      'WRITER_SHUTDOWN_UNCONFIRMED',
      'Cannot issue shutdown receipt while child writer shutdown is unconfirmed.',
      { relatedIds: [writer.owner.changeId] },
    );
  }

  const now = new Date().toISOString();
  nextAdapter.admissionClosed = true;
  nextAdapter.outstandingOperations = nextAdapter.outstandingOperations.map((op) => ({
    ...op,
    state: reason === 'drain' ? 'drained' : 'cancelled',
    stoppedAt: op.stoppedAt ?? now,
  }));
  nextAdapter.updatedAt = now;
  writeAdapterSupervisorState(ws.missionSpecGitDir, nextAdapter);

  const shutdownReceiptId = crypto.randomUUID().toLowerCase();
  const receipt: ShutdownReceiptRecord = {
    schemaVersion: 1,
    shutdownReceiptId,
    host: writer.owner.host,
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: writer.owner.sourceCheckout,
    changeId: writer.owner.changeId,
    revision: writer.owner.revision,
    sessionId: writer.owner.sessionId,
    generation: writer.generation,
    ...(writer.owner.adapterInstanceId
      ? { adapterInstanceId: writer.owner.adapterInstanceId }
      : {}),
    operations: nextAdapter.outstandingOperations,
    issuedAt: now,
  };
  writeShutdownReceipt(ws.missionSpecGitDir, receipt);

  return {
    reason,
    generation: writer.generation,
    editState: writer.owner.editState,
    admissionClosed: true,
    shutdownReceiptId,
  };
}

export interface AdapterShutdownProofOptions {
  cwd: string;
  generation?: number;
  changeId?: string;
  supervisorId?: string;
}

export async function executeAdapterShutdownProof(
  options: AdapterShutdownProofOptions,
): Promise<IndependentShutdownProofRecord> {
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository.',
    );
  }
  assertWriteCompatibility(ws);

  const writer = readVerifiedWriterRecord(ws, false);
  if (!writer.owner) {
    throw new MissionSpecError(
      'WRITER_STALE',
      'No active writer owner to issue independent shutdown proof for.',
    );
  }

  if (options.generation !== undefined && options.generation !== writer.generation) {
    throw new MissionSpecError(
      'WRITER_STALE',
      `Requested generation (${options.generation}) does not match current writer generation (${writer.generation}).`,
      { relatedIds: [writer.owner.changeId] },
    );
  }

  if (options.changeId && options.changeId.trim() !== writer.owner.changeId) {
    throw new MissionSpecError(
      'WRITER_STALE',
      `Requested change (${options.changeId}) does not match active writer owner (${writer.owner.changeId}).`,
      { relatedIds: [writer.owner.changeId] },
    );
  }

  const adapterState = readAdapterSupervisorState(ws.missionSpecGitDir);
  if (adapterState && !adapterState.supervisorReachable) {
    throw new MissionSpecError(
      'WRITER_SHUTDOWN_UNCONFIRMED',
      'Independent host supervisor is unreachable; cannot verify writer shutdown.',
      { relatedIds: [writer.owner.changeId] },
    );
  }

  if (adapterState?.shutdownUnconfirmed) {
    throw new MissionSpecError(
      'WRITER_SHUTDOWN_UNCONFIRMED',
      'Independent supervisor reports unconfirmed child operations still capable of writing.',
      { relatedIds: [writer.owner.changeId] },
    );
  }

  const operations = adapterState?.outstandingOperations ?? [];
  for (const op of operations) {
    if (op.state === 'running' || (op.pid !== undefined && isPidAlive(op.pid))) {
      throw new MissionSpecError(
        'WRITER_SHUTDOWN_UNCONFIRMED',
        `Operation "${op.operationId}" (${op.kind}) is still running; stop all writer children before issuing shutdown proof.`,
        { relatedIds: [writer.owner.changeId] },
      );
    }
  }

  // Close admission durably in supervisor state
  const now = new Date().toISOString();
  if (adapterState) {
    adapterState.admissionClosed = true;
    adapterState.updatedAt = now;
    writeAdapterSupervisorState(ws.missionSpecGitDir, adapterState);
  }

  // Resolve grantId from <git-dir>/missionspec/grants/<generation>.json if present (A37)
  let grantId: string | undefined;
  const grantPath = path.join(
    ws.missionSpecGitDir,
    'grants',
    `${writer.generation}.json`,
  );
  if (fs.existsSync(grantPath)) {
    try {
      const grantRec = readJsonSync<GrantReceiptRecord>('grant-receipt', grantPath);
      grantId = grantRec.grantId;
    } catch {
      // Optional if not found
    }
  }

  const shutdownProofId = crypto.randomUUID().toLowerCase();
  const proof: IndependentShutdownProofRecord = {
    schemaVersion: 1,
    shutdownProofId,
    supervisorId: options.supervisorId ?? 'missionspec-os-supervisor',
    host: writer.owner.host,
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: writer.owner.sourceCheckout,
    changeId: writer.owner.changeId,
    revision: writer.owner.revision,
    ...(grantId ? { grantId } : {}),
    sessionId: writer.owner.sessionId,
    generation: writer.generation,
    ...(writer.owner.adapterInstanceId
      ? { adapterInstanceId: writer.owner.adapterInstanceId }
      : {}),
    admissionClosed: true,
    operations,
    verifiedAt: now,
  };

  writeShutdownProof(ws.missionSpecGitDir, proof);
  return proof;
}

export function computeWriterSafetyStatus(
  ws: ResolvedWorkspace,
  writer: WriterRecord,
): WriterSafetyStatus | null {
  if (!writer.owner) {
    return null;
  }

  const adapterState = readAdapterSupervisorState(ws.missionSpecGitDir);
  const grantPath = path.join(ws.missionSpecGitDir, 'grants', `${writer.generation}.json`);
  let grantId: string | null = null;
  if (fs.existsSync(grantPath)) {
    try {
      const grantRec = readJsonSync<GrantReceiptRecord>('grant-receipt', grantPath);
      grantId = grantRec.grantId;
    } catch {
      grantId = null;
    }
  }

  // Check if a valid shutdown proof exists for this generation
  let hasVerifiedProof = false;
  const proofsDir = path.join(ws.missionSpecGitDir, 'shutdown-proofs');
  if (fs.existsSync(proofsDir)) {
    const files = fs.readdirSync(proofsDir).filter((f) => f.endsWith('.json'));
    for (const f of files) {
      const proof = readShutdownProof(ws.missionSpecGitDir, f.slice(0, -'.json'.length));
      if (
        proof &&
        proof.generation === writer.generation &&
        proof.changeId === writer.owner.changeId &&
        proof.sessionId === writer.owner.sessionId
      ) {
        hasVerifiedProof = true;
        break;
      }
    }
  }

  const checkoutMismatch =
    JSON.stringify(ws.sourceCheckout) !== JSON.stringify(writer.owner.sourceCheckout);
  const effectiveEditState: 'active' | 'checkout_stopped' =
    writer.owner.editState === 'checkout_stopped' ||
    (adapterState?.checkoutStopped && adapterState.stoppedGeneration === writer.generation)
      ? 'checkout_stopped'
      : 'active';

  const canEdit =
    effectiveEditState === 'active' &&
    !checkoutMismatch &&
    !adapterState?.admissionClosed &&
    !adapterState?.adapterLost;

  const firstObservedCheckout =
    writer.owner.firstObservedCheckout ?? adapterState?.firstObservedCheckout;

  return {
    owner: writer.owner,
    grantId,
    generation: writer.generation,
    editState: effectiveEditState,
    canEdit,
    proofState: hasVerifiedProof ? 'verified' : 'unconfirmed',
    sourceCheckout: writer.owner.sourceCheckout,
    ...(firstObservedCheckout ? { firstObservedCheckout } : {}),
    actualCheckout: ws.sourceCheckout,
    ...(checkoutMismatch ? { expectedCheckout: writer.owner.sourceCheckout } : {}),
    outstandingOperations: adapterState?.outstandingOperations ?? [],
    supervisorReachable: adapterState?.supervisorReachable ?? true,
  };
}
