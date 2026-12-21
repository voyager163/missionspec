import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import { faultInjector } from './fault-injection.js';
import {
  computeApplicationTreeDigest,
  detectSubmoduleGitlinkDrift,
  findCleanLfsWorkingPathObservations,
  gitIndexStampSync,
  parseGitStatusV1,
  readPinnedRegularFileInRootSync,
  resolveGitWorktreeDirs,
  resolveGitUserName,
  resolveHeadSha,
  resolveSourceCheckout,
  runGit,
  withGitObservationScope,
  workingPathStamp,
} from './git-observer.js';
import { parseStrictJson } from './json-strict.js';
import { listTransactionJournals } from './journal.js';
import { withOrderedLocks } from './locks.js';
import { validateChangeDirectory } from './planner.js';
import {
  assertWriteCompatibility,
  readJsonSync,
  sha256Hex,
  writeJsonAtomicSync,
} from './record-store.js';
import { type ResolvedWorkspace, resolveSafeWorktreePath, resolveWorkspace, resolveWorktreeObservationPath } from './root-resolver.js';
import { parseAndValidateJson } from './schemas.js';
import type {
  ApprovalRecord,
  AttemptState,
  CheckDefinition,
  EvidenceAttemptRecord,
  EvidenceAttestationRecord,
  ImplementCheckpointRecord,
  ProgressRecord,
  RequirementsFile,
  TasksFile,
  WriterRecord,
} from './types.js';

interface ManagedPathObservation { stamp: string; sha256: string }
interface ManagedSkillState { hashes: Map<string, string>; stamp: string | null; sha256: string | null }

function observeManagedSkills(worktreeRoot: string): ManagedSkillState {
  const hashes = new Map<string, string>();
  const rel = '.missionspec/managed-skills.json', abs = resolveSafeWorktreePath(worktreeRoot, rel);
  const before = workingPathStamp(abs);
  if (!before) return { hashes, stamp: null, sha256: null };
  if (!fs.lstatSync(abs).isFile()) return { hashes, stamp: before, sha256: null };
  const read = readPinnedRegularFileInRootSync(worktreeRoot, rel, { required: false, label: rel });
  const stamp = workingPathStamp(abs);
  if (stamp !== before || !read) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during dirty-path observation.');
  const sha256 = sha256Hex(read.bytes);
  try {
    const parsed = parseStrictJson<{ files?: Array<{ path: string; sha256: string }> }>(read.bytes.toString('utf8'), abs);
    if (Array.isArray(parsed?.files)) for (const f of parsed.files) {
      if (f && typeof f.path === 'string' && typeof f.sha256 === 'string') hashes.set(f.path, f.sha256);
    }
  } catch (err: unknown) {
    if (!(err instanceof MissionSpecError) || (err.code !== 'SCHEMA_VALIDATION_FAILED' && err.code !== 'DUPLICATE_JSON_KEY')) throw err;
  }
  return { hashes, stamp, sha256 };
}

function observeManagedPath(worktreeRoot: string, relPath: string): ManagedPathObservation | null {
  const abs = resolveWorktreeObservationPath(worktreeRoot, relPath);
  if (!abs) return null;
  const before = workingPathStamp(abs);
  if (!before) return null;
  if (!fs.lstatSync(abs).isFile()) return null;
  const read = readPinnedRegularFileInRootSync(worktreeRoot, relPath, { required: false, label: `managed:${relPath}`, hashOnly: true });
  const stamp = workingPathStamp(abs);
  if (stamp !== before || !read?.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during dirty-path observation.');
  return { stamp, sha256: read.sha256 };
}

function isCleanMissionSpecPath(
  worktreeRoot: string,
  relPath: string,
  managedHashes: Map<string, string>,
  observations: Map<string, ManagedPathObservation>,
): boolean {
  if (isMissionSpecMetadata(relPath)) {
    return true;
  }
  if (observations.has(relPath)) return true;
  const expectedSha = managedHashes.get(relPath);
  if (!expectedSha) return false;
  const observation = observeManagedPath(worktreeRoot, relPath);
  if (!observation || observation.sha256 !== expectedSha) return false;
  observations.set(relPath, observation);
  return true;
}

function isMissionSpecMetadata(relPath: string): boolean {
  return !relPath || relPath === '.missionspec' || relPath.startsWith('.missionspec/');
}

function relevantDirtyStatus(stdout: string): string {
  return parseGitStatusV1(stdout)
    .filter((record) => !isMissionSpecMetadata(record.path) || !!record.original && !isMissionSpecMetadata(record.original))
    .map((record) => JSON.stringify([record.xy, record.path, record.original ?? null]))
    .sort()
    .join('\0');
}

/**
 * Checks whether the Git working tree and index outside `.missionspec/` have any
 * uncommitted modifications, staged changes, deletions, or non-ignored untracked files.
 * Returns the list of dirty non-`.missionspec` paths (empty if clean).
 */
export async function getDirtyApplicationPaths(worktreeRoot: string): Promise<string[]> {
  return withGitObservationScope(() => getDirtyApplicationPathsWithinScope(worktreeRoot), worktreeRoot, true);
}

async function getDirtyApplicationPathsWithinScope(worktreeRoot: string): Promise<string[]> {
  const dirs = await resolveGitWorktreeDirs(worktreeRoot);
  const [headSha, sourceCheckout] = await Promise.all([resolveHeadSha(worktreeRoot), resolveSourceCheckout(worktreeRoot)]);
  const beforeIndex = gitIndexStampSync(dirs.gitAdminDir);
  const [res, submoduleDrift] = await Promise.all([
    runGit(worktreeRoot, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=all',
    ]),
    detectSubmoduleGitlinkDrift(worktreeRoot),
  ]);

  const managed = observeManagedSkills(worktreeRoot), managedObservations = new Map<string, ManagedPathObservation>();
  const cleanManaged = (p: string): boolean => isCleanMissionSpecPath(worktreeRoot, p, managed.hashes, managedObservations);
  const dirtyPaths = submoduleDrift.dirtyPaths.filter((p) => !cleanManaged(p));
  const records = parseGitStatusV1(res.stdout);
  const candidates = records.filter((r) => r.xy[0] === ' ' && r.xy[1] === 'M' && !cleanManaged(r.path)).map((r) => r.path);
  const cleanLfs = await findCleanLfsWorkingPathObservations(worktreeRoot, candidates);
  for (const record of records) {
    if (!cleanLfs.has(record.path) && !cleanManaged(record.path)) dirtyPaths.push(record.path);
    if (record.original && !cleanManaged(record.original)) dirtyPaths.push(record.original);
  }

  const finalStatus = await runGit(worktreeRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all']);
  const [endHead, endCheckout] = await Promise.all([resolveHeadSha(worktreeRoot), resolveSourceCheckout(worktreeRoot)]);
  if (relevantDirtyStatus(res.stdout) !== relevantDirtyStatus(finalStatus.stdout) || gitIndexStampSync(dirs.gitAdminDir) !== beforeIndex || endHead !== headSha || JSON.stringify(endCheckout) !== JSON.stringify(sourceCheckout)) {
    throw new MissionSpecError('OPERATION_FAILED', 'Git index or working tree changed during dirty-path observation.');
  }
  const finalSubmoduleDrift = await detectSubmoduleGitlinkDrift(worktreeRoot);
  const relevantSubmodules = (paths: readonly string[]): string[] => paths.filter((p) => !isMissionSpecMetadata(p)).sort();
  if (JSON.stringify({
    staged: relevantSubmodules(submoduleDrift.stagedPaths),
    working: relevantSubmodules(submoduleDrift.workingPaths),
    dirty: relevantSubmodules(submoduleDrift.dirtyPaths),
    git: relevantSubmodules(submoduleDrift.gitPaths),
    skip: relevantSubmodules(submoduleDrift.skipWorktreePaths),
  }) !== JSON.stringify({
    staged: relevantSubmodules(finalSubmoduleDrift.stagedPaths),
    working: relevantSubmodules(finalSubmoduleDrift.workingPaths),
    dirty: relevantSubmodules(finalSubmoduleDrift.dirtyPaths),
    git: relevantSubmodules(finalSubmoduleDrift.gitPaths),
    skip: relevantSubmodules(finalSubmoduleDrift.skipWorktreePaths),
  })) {
    throw new MissionSpecError('OPERATION_FAILED', 'Git submodule state changed during dirty-path observation.');
  }
  const finalManaged = observeManagedSkills(worktreeRoot);
  if (finalManaged.stamp !== managed.stamp || finalManaged.sha256 !== managed.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during dirty-path observation.');
  for (const [p, observation] of managedObservations) {
    const current = observeManagedPath(worktreeRoot, p);
    if (!current || current.stamp !== observation.stamp || current.sha256 !== observation.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during dirty-path observation.');
  }
  for (const [p, observation] of cleanLfs) {
    const abs = resolveWorktreeObservationPath(worktreeRoot, p);
    if (!abs || workingPathStamp(abs) !== observation.stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git LFS working tree changed during dirty-path observation.');
  }
  return Array.from(new Set(dirtyPaths)).sort();
}

export async function assertCleanApplicationTree(
  worktreeRoot: string,
  operationLabel: string,
): Promise<void> {
  const dirty = await getDirtyApplicationPaths(worktreeRoot);
  if (dirty.length > 0) {
    throw new MissionSpecError(
      'EVIDENCE_REQUIRED',
      `Application working tree must be clean outside .missionspec/ before ${operationLabel} (dirty paths: ${dirty.join(', ')}).`,
      { path: dirty[0] },
    );
  }
}

export function readVerifiedWriterRecord(
  ws: ResolvedWorkspace,
  hasStartedChange = false,
): WriterRecord {
  const gitWriterPath = path.join(ws.missionSpecGitDir, 'writer.json');
  const runtimeWriterPath = path.join(ws.missionSpecRoot, '.runtime', 'writer.json');
  const gitExists = fs.existsSync(gitWriterPath);
  const runtimeExists = fs.existsSync(runtimeWriterPath);

  if (!gitExists) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Missing worktree writer record in Git administrative directory.',
      { path: gitWriterPath },
    );
  }

  if (fs.existsSync(ws.missionSpecRoot) && !runtimeExists && hasStartedChange) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Missing .missionspec/.runtime/writer.json for started worktree.',
      { path: '.missionspec/.runtime/writer.json' },
    );
  }

  const gitWriter = readJsonSync<WriterRecord>('writer', gitWriterPath);
  if (runtimeExists) {
    const runtimeWriter = readJsonSync<WriterRecord>(
      'writer',
      runtimeWriterPath,
      '.missionspec/.runtime/writer.json',
    );
    if (
      gitWriter.sourceWorktreeId !== runtimeWriter.sourceWorktreeId ||
      gitWriter.generation !== runtimeWriter.generation ||
      JSON.stringify(gitWriter.owner) !== JSON.stringify(runtimeWriter.owner)
    ) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        'Worktree writer records are out of sync between Git admin directory and .missionspec/.runtime/writer.json.',
        { path: '.missionspec/.runtime/writer.json' },
      );
    }
  }

  if (ws.sourceWorktreeId && gitWriter.sourceWorktreeId !== ws.sourceWorktreeId) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Writer record sourceWorktreeId (${gitWriter.sourceWorktreeId}) does not match worktree (${ws.sourceWorktreeId}).`,
      { path: gitWriterPath },
    );
  }

  return gitWriter;
}

export function verifyActiveWriterForMutation(
  ws: ResolvedWorkspace,
  changeId: string,
  revision: string,
  sessionId: string,
  generation: number,
  hasStartedChange: boolean,
): WriterRecord {
  const writer = readVerifiedWriterRecord(ws, hasStartedChange);
  if (!writer.owner) {
    throw new MissionSpecError(
      'WRITER_STALE',
      `No active implementation writer is currently granted in this worktree (requested generation ${generation}).`,
      { relatedIds: [changeId] },
    );
  }

  if (writer.owner.changeId !== changeId) {
    if (writer.generation === generation) {
      throw new MissionSpecError(
        'WRITER_ACTIVE',
        `Worktree writer is currently owned by change "${writer.owner.changeId}".`,
        { relatedIds: [changeId, writer.owner.changeId] },
      );
    }
    throw new MissionSpecError(
      'WRITER_STALE',
      `Stale writer credentials for change "${changeId}" (current owner is "${writer.owner.changeId}" at generation ${writer.generation}).`,
      { relatedIds: [changeId] },
    );
  }

  if (writer.generation !== generation || writer.owner.sessionId !== sessionId) {
    throw new MissionSpecError(
      'WRITER_STALE',
      `Stale writer session or generation for change "${changeId}" (expected generation ${writer.generation}, got ${generation}).`,
      { relatedIds: [changeId] },
    );
  }

  // Check if adapter runtime recorded a checkout stop or loss even before writer.json flush (A58, A63)
  const adapterStatePath = path.join(ws.missionSpecGitDir, 'adapter', 'state.json');
  if (fs.existsSync(adapterStatePath)) {
    try {
      const rawAdapter = parseStrictJson<{
        admissionClosed?: boolean;
        checkoutStopped?: boolean;
        stoppedGeneration?: number;
        adapterLost?: boolean;
        activeInstanceId?: string;
      }>(fs.readFileSync(adapterStatePath, 'utf8'), adapterStatePath);
      if (
        rawAdapter.checkoutStopped &&
        (rawAdapter.stoppedGeneration === undefined || rawAdapter.stoppedGeneration === generation)
      ) {
        if (JSON.stringify(ws.sourceCheckout) !== JSON.stringify(writer.owner.sourceCheckout)) {
          throw new MissionSpecError(
            'WRITER_CHECKOUT_MISMATCH',
            `Active writer grant is bound to ${JSON.stringify(writer.owner.sourceCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
            { relatedIds: [changeId] },
          );
        }
        throw new MissionSpecError(
          'WRITER_CHECKOUT_STOPPED',
          `Writer grant at generation ${generation} was stopped due to a checkout switch and cannot dispatch further work.`,
          { relatedIds: [changeId] },
        );
      }
      if (
        rawAdapter.adapterLost ||
        (writer.owner.adapterInstanceId &&
          rawAdapter.activeInstanceId &&
          rawAdapter.activeInstanceId !== writer.owner.adapterInstanceId)
      ) {
        throw new MissionSpecError(
          'ADAPTER_NOT_READY',
          'Desktop adapter instance is no longer active for this writer grant.',
          { relatedIds: [changeId] },
        );
      }
    } catch (err) {
      if (err instanceof MissionSpecError) throw err;
    }
  }

  if (writer.owner.editState === 'checkout_stopped') {
    if (JSON.stringify(ws.sourceCheckout) !== JSON.stringify(writer.owner.sourceCheckout)) {
      throw new MissionSpecError(
        'WRITER_CHECKOUT_MISMATCH',
        `Writer grant at generation ${generation} is bound to ${JSON.stringify(writer.owner.sourceCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
        { relatedIds: [changeId] },
      );
    }
    throw new MissionSpecError(
      'WRITER_CHECKOUT_STOPPED',
      `Writer grant at generation ${generation} is in checkout_stopped state and cannot execute checks or mutations.`,
      { relatedIds: [changeId] },
    );
  }

  if (JSON.stringify(ws.sourceCheckout) !== JSON.stringify(writer.owner.sourceCheckout)) {
    throw new MissionSpecError(
      'WRITER_CHECKOUT_MISMATCH',
      `Writer grant at generation ${generation} is bound to ${JSON.stringify(writer.owner.sourceCheckout)}, but current checkout is ${JSON.stringify(ws.sourceCheckout)}.`,
      { relatedIds: [changeId] },
    );
  }

  if (writer.owner.revision !== revision) {
    throw new MissionSpecError(
      'REVISION_MISMATCH',
      `Writer grant revision (${writer.owner.revision}) does not match requested revision (${revision}).`,
      { relatedIds: [changeId] },
    );
  }

  return writer;
}

export function loadAttemptsForChange(changeDirAbs: string): EvidenceAttemptRecord[] {
  const attemptsDir = path.join(changeDirAbs, 'evidence', 'attempts');
  if (!fs.existsSync(attemptsDir)) {
    return [];
  }
  const files = fs
    .readdirSync(attemptsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map((f) =>
    readJsonSync<EvidenceAttemptRecord>('evidence-attempt', path.join(attemptsDir, f)),
  );
}

export function loadAttestationsForChange(changeDirAbs: string): EvidenceAttestationRecord[] {
  const evidenceDir = path.join(changeDirAbs, 'evidence');
  if (!fs.existsSync(evidenceDir)) {
    return [];
  }
  const files = fs
    .readdirSync(evidenceDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map((f) =>
    readJsonSync<EvidenceAttestationRecord>('evidence-attestation', path.join(evidenceDir, f)),
  );
}

export interface CheckRunOptions {
  cwd: string;
  changeId: string;
  checkId: string;
  revision: string;
  sessionId: string;
  generation: number;
  asyncPending?: boolean;
  attemptId?: string;
}

export interface CheckRunResultData {
  attemptId: string;
  attemptNumber: number;
  runner: 'local' | 'liftoff';
  state: AttemptState;
  revision: string;
  treeDigest: string;
  criterionIds: string[];
  reason?: string;
  result?: EvidenceAttemptRecord['result'];
}

function runProcessDirect(
  argv: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<{
  outcome: 'passed' | 'failed' | 'unavailable';
  elapsedMs: number;
  exitCode?: number;
  logDigest?: string;
  reason?: string;
}> {
  const startMs = Date.now();
  const cmd = argv[0];
  if (!cmd) {
    return Promise.resolve({
      outcome: 'unavailable',
      elapsedMs: 0,
      reason: 'Check argv is empty.',
    });
  }

  return new Promise((resolve) => {
    execFile(
      cmd,
      argv.slice(1),
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        shell: false,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const elapsedMs = Math.max(0, Date.now() - startMs);
        const combinedLogs = `${stdout ?? ''}${stderr ?? ''}`;
        const logDigest =
          combinedLogs.length > 0
            ? sha256Hex(Buffer.from(combinedLogs, 'utf8'))
            : sha256Hex(Buffer.from('', 'utf8'));

        if (!err) {
          resolve({
            outcome: 'passed',
            elapsedMs,
            exitCode: 0,
            logDigest,
          });
          return;
        }

        const execErr = err as {
          code?: number | string;
          killed?: boolean;
          signal?: string | null;
          message?: string;
        };

        if (
          execErr.killed ||
          execErr.signal === 'SIGTERM' ||
          execErr.code === 'ETIMEDOUT' ||
          /timed out/i.test(execErr.message ?? '')
        ) {
          resolve({
            outcome: 'unavailable',
            elapsedMs,
            logDigest,
            reason: `Check timed out after ${Math.round(timeoutMs / 1000)}s.`,
          });
          return;
        }

        if (typeof execErr.code === 'string') {
          resolve({
            outcome: 'unavailable',
            elapsedMs,
            reason: `Failed to spawn check command "${cmd}": ${execErr.code} (${execErr.message ?? 'spawn error'}).`,
          });
          return;
        }

        if (typeof execErr.code === 'number') {
          resolve({
            outcome: 'failed',
            elapsedMs,
            exitCode: execErr.code,
            logDigest,
            reason: `Check exited with non-zero status ${execErr.code}.`,
          });
          return;
        }

        resolve({
          outcome: 'unavailable',
          elapsedMs,
          logDigest,
          reason: `Check process terminated abnormally (${execErr.signal ?? execErr.message ?? 'unknown'}).`,
        });
      },
    );
  });
}

export async function executeCheckRun(options: CheckRunOptions): Promise<CheckRunResultData> {
  const changeId = options.changeId.trim();
  const checkId = options.checkId.trim();
  const revision = options.revision.trim();
  const sessionId = options.sessionId.trim();
  const generation = options.generation;

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  const changeDirRel = `.missionspec/changes/${changeId}`;
  const changeDirAbs = ws.resolveSafeRelativePath(changeDirRel, '.missionspec/changes');

  // 1. Reserve attempt in state='pending' under writer -> change(id) locks
  const reserved = await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);

      const journals = listTransactionJournals(ws.missionSpecGitDir);
      if (journals.length > 0) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Cannot run checks while transaction ${journals[0]!.transactionId} (${journals[0]!.operation}) is pending.`,
          { relatedIds: [changeId] },
        );
      }

      if (!fs.existsSync(changeDirAbs)) {
        throw new MissionSpecError(
          'CHANGE_NOT_FOUND',
          `Change "${changeId}" does not exist at ${changeDirRel}.`,
          { path: changeDirRel, relatedIds: [changeId] },
        );
      }

      const approvalPath = path.join(changeDirAbs, 'approval.json');
      if (!fs.existsSync(approvalPath)) {
        throw new MissionSpecError(
          'APPROVAL_REQUIRED',
          `Change "${changeId}" must be approved before running checks.`,
          { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
        );
      }
      const approval = readJsonSync<ApprovalRecord>('approval', approvalPath);

      const cpPath = path.join(changeDirAbs, 'checkpoint.json');
      if (fs.existsSync(cpPath)) {
        const cp = readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath);
        if (cp.requiresReapproval) {
          throw new MissionSpecError(
            'APPROVAL_REQUIRED',
            `Change "${changeId}" has a restricted checkpoint requiring developer reapproval.`,
            { path: `${changeDirRel}/checkpoint.json`, relatedIds: [changeId] },
          );
        }
      }

      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      if (!val.valid || !val.revision || val.revision !== approval.revision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Current plan revision (${val.revision ?? 'invalid'}) does not match approved revision (${approval.revision}).`,
          { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
        );
      }
      if (revision !== approval.revision) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Requested --revision (${revision}) does not match approved revision (${approval.revision}).`,
          { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
        );
      }

      const progressPath = path.join(changeDirAbs, 'progress.json');
      const progress = fs.existsSync(progressPath)
        ? readJsonSync<ProgressRecord>('progress', progressPath)
        : null;

      verifyActiveWriterForMutation(
        ws,
        changeId,
        revision,
        sessionId,
        generation,
        Boolean(progress?.implementationStarted),
      );

      await assertCleanApplicationTree(ws.worktreeRoot, `running check "${checkId}"`);

      const reqsFile = readJsonSync<RequirementsFile>(
        'requirements',
        path.join(changeDirAbs, 'requirements.json'),
      );
      const tasksFile = readJsonSync<TasksFile>('tasks', path.join(changeDirAbs, 'tasks.json'));

      const checkDef = tasksFile.checks.find((c) => c.id === checkId);
      if (!checkDef) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Check "${checkId}" is not defined in ${changeDirRel}/tasks.json.`,
          { path: `${changeDirRel}/tasks.json`, relatedIds: [changeId, checkId] },
        );
      }

      const criterionIds: string[] = [];
      for (const edit of reqsFile.edits) {
        if (edit.op === 'retire') continue;
        for (const crit of edit.requirement.criteria) {
          if (crit.evidenceMode === 'runnable' && (crit.checkIds ?? []).includes(checkId)) {
            criterionIds.push(crit.id);
          }
        }
      }
      if (criterionIds.length === 0) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Check "${checkId}" is not mapped to any runnable criterion in ${changeDirRel}/requirements.json.`,
          { path: `${changeDirRel}/requirements.json`, relatedIds: [changeId, checkId] },
        );
      }

      const headSha = (await resolveHeadSha(ws.worktreeRoot)) ?? '0'.repeat(40);
      const treeDigest = await computeApplicationTreeDigest(ws.worktreeRoot);

      const existingAttempts = loadAttemptsForChange(changeDirAbs).filter(
        (a) =>
          a.changeId === changeId &&
          a.revision === revision &&
          a.checkId === checkId &&
          a.treeDigest === treeDigest,
      );
      const maxNum = existingAttempts.reduce((max, a) => Math.max(max, a.attemptNumber), 0);
      const attemptNumber = maxNum + 1;
      const attemptId = (options.attemptId ?? crypto.randomUUID()).toLowerCase();

      const runner: 'local' | 'liftoff' = checkDef.runner === 'liftoff' ? 'liftoff' : 'local';
      const pendingRecord: EvidenceAttemptRecord = {
        schemaVersion: 1,
        attemptId,
        attemptNumber,
        changeId,
        revision,
        checkId,
        criterionIds,
        runner,
        headSha,
        treeDigest,
        startedAt: new Date().toISOString(),
        state: 'pending',
      };

      const attemptPath = path.join(changeDirAbs, 'evidence', 'attempts', `${attemptId}.json`);
      writeJsonAtomicSync('evidence-attempt', attemptPath, pendingRecord);

      return {
        pendingRecord,
        attemptPath,
        checkDef,
      };
    },
  );

  await faultInjector.hit('check_run_after_reserve');
  await faultInjector.hit('check_after_pending');

  if (options.asyncPending) {
    return {
      attemptId: reserved.pendingRecord.attemptId,
      attemptNumber: reserved.pendingRecord.attemptNumber,
      runner: reserved.pendingRecord.runner,
      state: 'pending',
      revision: reserved.pendingRecord.revision,
      treeDigest: reserved.pendingRecord.treeDigest,
      criterionIds: reserved.pendingRecord.criterionIds,
    };
  }

  // 2. Execute runner outside locks
  let finalState: AttemptState;
  let finalReason: string | undefined;
  let finalResult: EvidenceAttemptRecord['result'] | undefined;

  if (reserved.checkDef.runner === 'liftoff') {
    await faultInjector.hit('check_run_during_exec');
    finalState = 'unavailable';
    finalReason = `Liftoff runner for journey "${reserved.checkDef.journeyRef.journeyId}" is unavailable in standalone v1.`;
  } else {
    const localDef = reserved.checkDef as Extract<CheckDefinition, { argv: string[] }>;
    const execCwd =
      localDef.cwd === '.' || localDef.cwd === ''
        ? ws.worktreeRoot
        : ws.resolveSafeRelativePath(localDef.cwd);

    await faultInjector.hit('check_run_during_exec');
    const execRes = await runProcessDirect(
      localDef.argv,
      execCwd,
      localDef.timeoutSeconds * 1000,
    );
    await faultInjector.hit('check_run_after_exec_before_record');

    finalState = execRes.outcome;
    finalReason = execRes.reason;
    finalResult = {
      elapsedMs: execRes.elapsedMs,
      ...(execRes.exitCode !== undefined ? { exitCode: execRes.exitCode } : {}),
      ...(execRes.logDigest !== undefined ? { logDigest: execRes.logDigest } : {}),
    };
  }

  // 3. Reacquire locks and persist terminal attempt outcome
  const completed = await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      const updatedRecord: EvidenceAttemptRecord = {
        ...reserved.pendingRecord,
        finishedAt: new Date().toISOString(),
        state: finalState,
        ...(finalReason ? { reason: finalReason } : {}),
        ...(finalResult ? { result: finalResult } : {}),
      };

      if (fs.existsSync(changeDirAbs)) {
        writeJsonAtomicSync('evidence-attempt', reserved.attemptPath, updatedRecord);
      }

      return updatedRecord;
    },
  );

  return {
    attemptId: completed.attemptId,
    attemptNumber: completed.attemptNumber,
    runner: completed.runner,
    state: completed.state,
    revision: completed.revision,
    treeDigest: completed.treeDigest,
    criterionIds: completed.criterionIds,
    ...(completed.reason ? { reason: completed.reason } : {}),
    ...(completed.result ? { result: completed.result } : {}),
  };
}

export interface CheckAttestOptions {
  cwd: string;
  changeId: string;
  criterionId: string;
  revision: string;
  outcome: 'passed' | 'failed';
  reason: string;
  prompt: InteractivePromptPort;
}

export async function executeCheckAttest(
  options: CheckAttestOptions,
): Promise<EvidenceAttestationRecord> {
  const changeId = options.changeId.trim();
  const criterionId = options.criterionId.trim();
  const revision = options.revision.trim();
  const outcome = options.outcome;
  const reason = options.reason.trim();

  if (outcome !== 'passed' && outcome !== 'failed') {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --outcome "${String(outcome)}". Expected "passed" or "failed".`,
    );
  }
  if (!reason) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Manual attestation requires a non-blank --reason.',
    );
  }
  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      'Manual attestation requires interactive developer confirmation in a terminal.',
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
  const changeDirAbs = ws.resolveSafeRelativePath(changeDirRel, '.missionspec/changes');

  const verifyAttestEligibility = async () => {
    assertWriteCompatibility(ws);
    const journals = listTransactionJournals(ws.missionSpecGitDir);
    if (journals.length > 0) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Cannot record attestation while transaction ${journals[0]!.transactionId} is pending.`,
        { relatedIds: [changeId] },
      );
    }
    if (!fs.existsSync(changeDirAbs)) {
      throw new MissionSpecError(
        'CHANGE_NOT_FOUND',
        `Change "${changeId}" does not exist at ${changeDirRel}.`,
        { path: changeDirRel, relatedIds: [changeId] },
      );
    }

    const approvalPath = path.join(changeDirAbs, 'approval.json');
    if (!fs.existsSync(approvalPath)) {
      throw new MissionSpecError(
        'APPROVAL_REQUIRED',
        `Change "${changeId}" must be approved before recording manual attestations.`,
        { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
      );
    }
    const approval = readJsonSync<ApprovalRecord>('approval', approvalPath);

    const cpPath = path.join(changeDirAbs, 'checkpoint.json');
    if (fs.existsSync(cpPath)) {
      const cp = readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath);
      if (cp.requiresReapproval) {
        throw new MissionSpecError(
          'APPROVAL_REQUIRED',
          `Change "${changeId}" requires developer reapproval before recording attestations.`,
          { path: `${changeDirRel}/checkpoint.json`, relatedIds: [changeId] },
        );
      }
    }

    const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
    if (!val.valid || !val.revision || val.revision !== approval.revision) {
      throw new MissionSpecError(
        'REVISION_MISMATCH',
        `Current plan revision (${val.revision ?? 'invalid'}) does not match approved revision (${approval.revision}).`,
        { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
      );
    }
    if (revision !== approval.revision) {
      throw new MissionSpecError(
        'REVISION_MISMATCH',
        `Requested --revision (${revision}) does not match approved revision (${approval.revision}).`,
        { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
      );
    }

    const reqsFile = readJsonSync<RequirementsFile>(
      'requirements',
      path.join(changeDirAbs, 'requirements.json'),
    );
    let foundManualCriterion = false;
    for (const edit of reqsFile.edits) {
      if (edit.op === 'retire') continue;
      for (const crit of edit.requirement.criteria) {
        if (crit.id === criterionId) {
          if (crit.evidenceMode !== 'manual') {
            throw new MissionSpecError(
              'SCHEMA_VALIDATION_FAILED',
              `Criterion "${criterionId}" has evidenceMode "${crit.evidenceMode}", not "manual".`,
              { path: `${changeDirRel}/requirements.json`, relatedIds: [changeId, criterionId] },
            );
          }
          foundManualCriterion = true;
        }
      }
    }
    if (!foundManualCriterion) {
      throw new MissionSpecError(
        'SCHEMA_VALIDATION_FAILED',
        `Manual criterion "${criterionId}" was not found in ${changeDirRel}/requirements.json.`,
        { path: `${changeDirRel}/requirements.json`, relatedIds: [changeId, criterionId] },
      );
    }

    await assertCleanApplicationTree(ws.worktreeRoot, `attesting criterion "${criterionId}"`);
  };

  // Preflight under locks before interactive prompt
  await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    verifyAttestEligibility,
  );

  // Release locks while prompting developer
  const confirmed = await options.prompt.confirm(
    `Confirm manual attestation (${outcome}) for criterion ${criterionId} on change "${changeId}" at revision ${revision}`,
  );
  if (!confirmed) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      `Manual attestation for "${criterionId}" was cancelled by the developer.`,
      { relatedIds: [changeId, criterionId] },
    );
  }

  // Reacquire locks and re-verify before writing
  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      await verifyAttestEligibility();

      const headSha = (await resolveHeadSha(ws.worktreeRoot)) ?? '0'.repeat(40);
      const treeDigest = await computeApplicationTreeDigest(ws.worktreeRoot);
      const actorLabel = await resolveGitUserName(ws.worktreeRoot);

      const existing = loadAttestationsForChange(changeDirAbs);
      const maxSeq = existing.reduce((m, a) => Math.max(m, a.sequence), 0);
      const sequence = maxSeq + 1;
      const recordId = crypto.randomUUID().toLowerCase();

      const record: EvidenceAttestationRecord = {
        schemaVersion: 1,
        recordId,
        sequence,
        changeId,
        revision,
        criterionId,
        method: 'manual',
        outcome,
        recordedAt: new Date().toISOString(),
        headSha,
        treeDigest,
        actorLabel,
        reason,
      };

      const recordPath = path.join(changeDirAbs, 'evidence', `${recordId}.json`);
      writeJsonAtomicSync('evidence-attestation', recordPath, record);
      return record;
    },
  );
}

export interface PairedCheckReceiptInput {
  schemaVersion?: number;
  sourceWorktreeId?: string;
  repositoryRef?: string;
  changeId: string;
  revision: string;
  attemptId: string;
  attemptNumber: number;
  criterionIds: string[];
  checkId: string;
  runner: 'local' | 'liftoff';
  headSha?: string;
  treeDigest: string;
  producerId: string;
  producerResultId: string;
  outcome: 'passed' | 'failed' | 'unavailable';
  finishedAt: string;
  evidenceRef: string;
  reason?: string;
}

export interface CheckReceiptOptions {
  cwd: string;
  changeId: string;
  checkId: string;
  attemptId: string;
  rawStdin: string;
}

export interface CheckReceiptResultData {
  attemptId: string;
  attemptNumber: number;
  runner: 'local' | 'liftoff';
  state: AttemptState;
  revision: string;
  treeDigest: string;
  criterionIds: string[];
  producerId: string;
  producerResultId: string;
  evidenceRef: string;
  deduplicated: boolean;
  ignoredAfterArchive?: boolean;
  reason?: string;
}

export async function executeCheckReceipt(
  options: CheckReceiptOptions,
): Promise<CheckReceiptResultData> {
  const changeId = options.changeId.trim();
  const checkId = options.checkId.trim();
  const attemptId = options.attemptId.trim();

  if (!options.rawStdin || options.rawStdin.trim().length === 0) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Check receipt payload is required on stdin.',
    );
  }

  const receipt = parseStrictJson<PairedCheckReceiptInput>(options.rawStdin, 'stdin');
  if (
    typeof receipt !== 'object' ||
    receipt === null ||
    (receipt.schemaVersion !== undefined && receipt.schemaVersion !== 1)
  ) {
    throw new MissionSpecError(
      'SCHEMA_VALIDATION_FAILED',
      'Invalid check receipt payload on stdin.',
    );
  }

  if (
    !receipt.producerId ||
    !receipt.producerResultId ||
    !receipt.evidenceRef ||
    !receipt.finishedAt ||
    !['passed', 'failed', 'unavailable'].includes(receipt.outcome)
  ) {
    throw new MissionSpecError(
      'RECEIPT_CONFLICT',
      'Check receipt is missing required producer identity, result ID, evidenceRef, finishedAt, or valid outcome.',
      { relatedIds: [changeId, checkId, attemptId] },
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

  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [{ kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      const activeChangeDir = path.join(ws.missionSpecRoot, 'changes', changeId);
      const archivedChangeDir = path.join(ws.missionSpecRoot, 'archive', changeId);

      // Late superseded receipt after Archive has no effect on archived decision (A3)
      if (!fs.existsSync(activeChangeDir) && fs.existsSync(archivedChangeDir)) {
        const archivedAttemptPath = path.join(
          archivedChangeDir,
          'evidence',
          'attempts',
          `${attemptId}.json`,
        );
        if (!fs.existsSync(archivedAttemptPath)) {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Attempt "${attemptId}" does not exist in archived change "${changeId}".`,
            { relatedIds: [changeId, checkId, attemptId] },
          );
        }
        const archivedAttempt = readJsonSync<EvidenceAttemptRecord>(
          'evidence-attempt',
          archivedAttemptPath,
        );
        return {
          attemptId: archivedAttempt.attemptId,
          attemptNumber: archivedAttempt.attemptNumber,
          runner: archivedAttempt.runner,
          state: archivedAttempt.state,
          revision: archivedAttempt.revision,
          treeDigest: archivedAttempt.treeDigest,
          criterionIds: archivedAttempt.criterionIds,
          producerId: receipt.producerId,
          producerResultId: receipt.producerResultId,
          evidenceRef: receipt.evidenceRef,
          deduplicated: true,
          ignoredAfterArchive: true,
        };
      }

      if (!fs.existsSync(activeChangeDir)) {
        throw new MissionSpecError(
          'CHANGE_NOT_FOUND',
          `Change "${changeId}" does not exist.`,
          { relatedIds: [changeId] },
        );
      }

      const attemptPath = path.join(
        activeChangeDir,
        'evidence',
        'attempts',
        `${attemptId}.json`,
      );
      if (!fs.existsSync(attemptPath)) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Unsolicited receipt rejected: reserved attempt "${attemptId}" does not exist for change "${changeId}".`,
          { relatedIds: [changeId, checkId, attemptId] },
        );
      }

      const attempt = readJsonSync<EvidenceAttemptRecord>('evidence-attempt', attemptPath);

      // Verify every echoed binding
      const expectedCrits = [...attempt.criterionIds].sort();
      const actualCrits = Array.isArray(receipt.criterionIds)
        ? [...receipt.criterionIds].sort()
        : [];

      const bindingsMatch =
        receipt.changeId === changeId &&
        receipt.changeId === attempt.changeId &&
        receipt.checkId === checkId &&
        receipt.checkId === attempt.checkId &&
        receipt.attemptId === attemptId &&
        receipt.attemptId === attempt.attemptId &&
        receipt.attemptNumber === attempt.attemptNumber &&
        receipt.revision === attempt.revision &&
        receipt.runner === attempt.runner &&
        receipt.treeDigest === attempt.treeDigest &&
        (receipt.headSha === undefined || receipt.headSha === attempt.headSha) &&
        (receipt.sourceWorktreeId === undefined ||
          receipt.sourceWorktreeId === ws.sourceWorktreeId) &&
        (attempt.runner !== 'liftoff' || receipt.producerId === 'liftoff') &&
        JSON.stringify(expectedCrits) === JSON.stringify(actualCrits);

      if (!bindingsMatch) {
        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Paired receipt binding mismatch for attempt "${attemptId}" on check "${checkId}".`,
          { path: `.missionspec/changes/${changeId}/evidence/attempts/${attemptId}.json`, relatedIds: [changeId, checkId, attemptId] },
        );
      }

      // Check whether producerResultId was already bound to a different attempt
      const allAttempts = loadAttemptsForChange(activeChangeDir);
      for (const other of allAttempts) {
        if (
          other.attemptId !== attemptId &&
          other.result?.producerId === receipt.producerId &&
          other.result?.producerResultId === receipt.producerResultId
        ) {
          throw new MissionSpecError(
            'RECEIPT_CONFLICT',
            `Receipt (${receipt.producerId}, ${receipt.producerResultId}) is already bound to attempt "${other.attemptId}".`,
            { relatedIds: [changeId, checkId, attemptId, other.attemptId] },
          );
        }
      }

      // Deduplicate identical replay on this attempt
      if (attempt.result?.producerId || attempt.result?.producerResultId) {
        const isIdentical =
          attempt.result.producerId === receipt.producerId &&
          attempt.result.producerResultId === receipt.producerResultId &&
          attempt.result.evidenceRef === receipt.evidenceRef &&
          attempt.state === receipt.outcome &&
          (attempt.reason ?? undefined) === (receipt.reason ?? undefined);

        if (isIdentical) {
          return {
            attemptId: attempt.attemptId,
            attemptNumber: attempt.attemptNumber,
            runner: attempt.runner,
            state: attempt.state,
            revision: attempt.revision,
            treeDigest: attempt.treeDigest,
            criterionIds: attempt.criterionIds,
            producerId: receipt.producerId,
            producerResultId: receipt.producerResultId,
            evidenceRef: receipt.evidenceRef,
            deduplicated: true,
            ...(attempt.reason ? { reason: attempt.reason } : {}),
          };
        }

        throw new MissionSpecError(
          'RECEIPT_CONFLICT',
          `Conflicting receipt replay for attempt "${attemptId}".`,
          { relatedIds: [changeId, checkId, attemptId] },
        );
      }

      const updated: EvidenceAttemptRecord = {
        ...attempt,
        state: receipt.outcome,
        finishedAt: receipt.finishedAt,
        ...(receipt.reason ? { reason: receipt.reason } : {}),
        result: {
          ...(attempt.result ?? {}),
          producerId: receipt.producerId,
          producerResultId: receipt.producerResultId,
          evidenceRef: receipt.evidenceRef,
        },
      };

      writeJsonAtomicSync('evidence-attempt', attemptPath, updated);

      return {
        attemptId: updated.attemptId,
        attemptNumber: updated.attemptNumber,
        runner: updated.runner,
        state: updated.state,
        revision: updated.revision,
        treeDigest: updated.treeDigest,
        criterionIds: updated.criterionIds,
        producerId: receipt.producerId,
        producerResultId: receipt.producerResultId,
        evidenceRef: receipt.evidenceRef,
        deduplicated: false,
        ...(updated.reason ? { reason: updated.reason } : {}),
      };
    },
  );
}

export interface DiagnoseRequestPayload {
  schemaVersion: 1;
  mode: 'diagnose';
  question: string;
  repositoryRef: string;
  observedTree: string;
  paths?: string[];
  topicId?: string;
}

export interface DiagnoseResultData {
  mode: 'diagnose';
  outcome: 'complete' | 'unavailable';
  observations: string[];
  evidenceRefs: string[];
  unknowns: string[];
}

export async function executeDiagnose(
  cwd: string,
  rawStdin: string,
): Promise<DiagnoseResultData> {
  const ws = await resolveWorkspace(cwd);
  if (!rawStdin || rawStdin.trim().length === 0) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'missionspec diagnose requires a JSON request payload on stdin.',
    );
  }

  const req = parseAndValidateJson<DiagnoseRequestPayload>('diagnose', rawStdin, 'stdin');
  for (const relPath of req.paths ?? []) {
    ws.resolveSafeRelativePath(relPath);
  }

  return {
    mode: 'diagnose',
    outcome: 'unavailable',
    observations: [],
    evidenceRefs: [],
    unknowns: ['No diagnostic adapter configured in standalone v1'],
  };
}
