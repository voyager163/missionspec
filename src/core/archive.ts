import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import type { InteractivePromptPort } from '../cli/terminal.js';
import {
  assertCleanApplicationTree,
  loadAttemptsForChange,
  loadAttestationsForChange,
  readVerifiedWriterRecord,
} from './evidence.js';
import { faultInjector } from './fault-injection.js';
import {
  computeApplicationTreeDigest,
  resolveSourceCheckout,
} from './git-observer.js';
import { parseStrictJson } from './json-strict.js';
import {
  listTransactionJournals,
  retireTransactionJournal,
  writeTransactionJournal,
} from './journal.js';
import { withOrderedLocks } from './locks.js';
import { loadCanonicalSpecsMap, validateChangeDirectory } from './planner.js';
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
  CanonicalCriterion,
  CanonicalRequirement,
  CanonicalSpecFile,
  CheckoutIdentity,
  HandoffsFile,
  ImplementCheckpointRecord,
  JournalFileEntry,
  PlanCriterion,
  PlanRequirement,
  ProgressRecord,
  RequirementsFile,
  TasksFile,
  TransactionJournalRecord,
  WriterRecord,
} from './types.js';

export interface CanonicalSpecUpdatePlan {
  capability: string;
  relPath: string;
  absPath: string;
  priorHash: string | null;
  priorContent: string | null;
  nextSpec: CanonicalSpecFile;
  nextContent: string;
  nextHash: string;
}

export interface ArchiveDiffSummary {
  capabilitiesUpdated: string[];
  addedRequirements: string[];
  replacedRequirements: string[];
  retiredRequirements: string[];
  removedCriteria: Array<{
    capability: string;
    requirementId: string;
    criterionId: string;
    reason: string;
  }>;
}

export interface ArchiveResultData {
  changeId: string;
  revision: string;
  dryRun: boolean;
  archivedPath?: string;
  transactionId?: string;
  writerGeneration: number;
  planningRecordDigest?: string | null;
  diff: ArchiveDiffSummary;
}

export interface ArchiveRecoverResultData {
  action: 'finish' | 'rollback';
  transactionId: string;
  changeId: string;
  revision: string;
  phase: 'completed' | 'rolled_back';
  writerGeneration: number;
  idempotentReplay?: boolean;
}

interface LastArchiveRecoveryReceipt {
  schemaVersion: 1;
  transactionId: string;
  changeId: string;
  revision: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  writerGeneration: number;
  planningRecordDigest: string | null;
  completedAt: string;
}

function getLastArchiveRecoveryPath(missionSpecGitDir: string): string {
  return path.join(missionSpecGitDir, 'last-archive-recovery.json');
}

export function readLastArchiveRecoveryReceipt(
  missionSpecGitDir: string,
): LastArchiveRecoveryReceipt | null {
  const p = getLastArchiveRecoveryPath(missionSpecGitDir);
  if (!fs.existsSync(p)) {
    return null;
  }
  try {
    return parseStrictJson<LastArchiveRecoveryReceipt>(fs.readFileSync(p, 'utf8'), p);
  } catch {
    return null;
  }
}

function writeLastArchiveRecoveryReceipt(
  missionSpecGitDir: string,
  receipt: LastArchiveRecoveryReceipt,
): void {
  const p = getLastArchiveRecoveryPath(missionSpecGitDir);
  writeTextAtomicSync(p, `${JSON.stringify(receipt, null, 2)}\n`);
}

function stripPlanOnlyCriterionFields(crit: PlanCriterion): CanonicalCriterion {
  return {
    id: crit.id,
    description: crit.description,
    evidenceMode: crit.evidenceMode,
    ...(crit.journeyRefs && crit.journeyRefs.length > 0
      ? { journeyRefs: crit.journeyRefs.map((j) => ({ ...j })) }
      : {}),
  };
}

function toCanonicalRequirement(req: PlanRequirement): CanonicalRequirement {
  return {
    id: req.id,
    title: req.title,
    statement: req.statement,
    criteria: req.criteria.map(stripPlanOnlyCriterionFields),
  };
}

export function buildCanonicalMergePlan(
  ws: ResolvedWorkspace,
  reqsFile: RequirementsFile,
  canonicalSpecsByCap: Map<string, CanonicalSpecFile>,
): { updates: CanonicalSpecUpdatePlan[]; diff: ArchiveDiffSummary } {
  const editsByCap = new Map<string, RequirementsFile['edits']>();
  const addedRequirements: string[] = [];
  const replacedRequirements: string[] = [];
  const retiredRequirements: string[] = [];
  const removedCriteria: ArchiveDiffSummary['removedCriteria'] = [];

  for (const edit of reqsFile.edits) {
    const list = editsByCap.get(edit.capability) ?? [];
    list.push(edit);
    editsByCap.set(edit.capability, list);

    if (edit.op === 'add') {
      addedRequirements.push(edit.requirementId);
    } else if (edit.op === 'replace') {
      replacedRequirements.push(edit.requirementId);
      for (const rem of edit.removedCriteria ?? []) {
        removedCriteria.push({
          capability: edit.capability,
          requirementId: edit.requirementId,
          criterionId: rem.criterionId,
          reason: rem.reason,
        });
      }
    } else if (edit.op === 'retire') {
      retiredRequirements.push(edit.requirementId);
    }
  }

  const capabilitiesUpdated = Array.from(editsByCap.keys()).sort();
  const updates: CanonicalSpecUpdatePlan[] = [];

  for (const cap of capabilitiesUpdated) {
    const relPath = `.missionspec/specs/${cap}.json`;
    const absPath = ws.resolveSafeRelativePath(relPath, '.missionspec/specs');
    const priorExists = fs.existsSync(absPath);
    const priorContent = priorExists ? fs.readFileSync(absPath, 'utf8') : null;
    const priorHash = priorExists ? sha256File(absPath) : null;

    const existingSpec = canonicalSpecsByCap.get(cap) ?? {
      schemaVersion: 1 as const,
      capability: cap,
      requirements: [],
    };
    const nextReqs: CanonicalRequirement[] = existingSpec.requirements.map((r) =>
      structuredClone(r),
    );

    for (const edit of editsByCap.get(cap) ?? []) {
      if (edit.op === 'add') {
        nextReqs.push(toCanonicalRequirement(edit.requirement));
      } else if (edit.op === 'replace') {
        const idx = nextReqs.findIndex((r) => r.id === edit.requirementId);
        if (idx === -1) {
          throw new MissionSpecError(
            'ARCHIVE_CONFLICT',
            `Cannot replace requirement "${edit.requirementId}" in capability "${cap}": not found.`,
            { path: relPath, relatedIds: [edit.requirementId] },
          );
        }
        nextReqs[idx] = toCanonicalRequirement(edit.requirement);
      } else if (edit.op === 'retire') {
        const idx = nextReqs.findIndex((r) => r.id === edit.requirementId);
        if (idx === -1) {
          throw new MissionSpecError(
            'ARCHIVE_CONFLICT',
            `Cannot retire requirement "${edit.requirementId}" in capability "${cap}": not found.`,
            { path: relPath, relatedIds: [edit.requirementId] },
          );
        }
        nextReqs.splice(idx, 1);
      }
    }

    const nextSpec: CanonicalSpecFile = {
      schemaVersion: 1,
      capability: cap,
      requirements: nextReqs,
    };
    const nextContent = `${JSON.stringify(nextSpec, null, 2)}\n`;
    const nextHash = sha256Hex(Buffer.from(nextContent, 'utf8'));

    updates.push({
      capability: cap,
      relPath,
      absPath,
      priorHash,
      priorContent,
      nextSpec,
      nextContent,
      nextHash,
    });
  }

  return {
    updates,
    diff: {
      capabilitiesUpdated,
      addedRequirements,
      replacedRequirements,
      retiredRequirements,
      removedCriteria,
    },
  };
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

function writeBothWriterRecords(ws: ResolvedWorkspace, writer: WriterRecord): void {
  const gitWriterPath = path.join(ws.missionSpecGitDir, 'writer.json');
  writeJsonAtomicSync('writer', gitWriterPath, writer);
  if (fs.existsSync(ws.missionSpecRoot)) {
    const runtimeDir = ws.resolveSafeRelativePath('.missionspec/.runtime', '.missionspec');
    if (fs.existsSync(runtimeDir) && fs.lstatSync(runtimeDir).isSymbolicLink()) {
      throw new MissionSpecError(
        'INVALID_PATH',
        'Runtime directory ".missionspec/.runtime" must not be a symbolic link.',
        { path: '.missionspec/.runtime' },
      );
    }
    const runtimeWriterPath = ws.resolveSafeRelativePath(
      '.missionspec/.runtime/writer.json',
      '.missionspec/.runtime',
    );
    writeJsonAtomicSync('writer', runtimeWriterPath, writer);
  }
}

/**
 * Acquires Git's `<git-dir>/index.lock` to serialize Archive publication against external
 * `git switch` / `git checkout` processes (A64).
 */
async function withGitCheckoutExclusionGuard<T>(
  ws: ResolvedWorkspace,
  expectedCheckout: CheckoutIdentity,
  changeId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const indexLockPath = path.join(ws.gitAdminDir, 'index.lock');
  const maxWaitMs = 250;
  const pollMs = 20;
  const deadline = Date.now() + maxWaitMs;
  let fd: number | null = null;

  while (true) {
    try {
      fd = fs.openSync(
        indexLockPath,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        0o600,
      );
      break;
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code !== 'EEXIST') {
        throw new MissionSpecError(
          'WORKTREE_PERMISSION_DENIED',
          `Unable to acquire Git checkout guard at "${indexLockPath}": ${(err as Error).message}`,
          { path: indexLockPath, relatedIds: [changeId] },
        );
      }
      if (Date.now() >= deadline) {
        throw new MissionSpecError(
          'ARCHIVE_CHECKOUT_MISMATCH',
          `Git index.lock is held by an external Git operation; cannot verify stable checkout for Archive of "${changeId}".`,
          { path: indexLockPath, relatedIds: [changeId] },
        );
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  try {
    const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
    if (JSON.stringify(liveCheckout) !== JSON.stringify(expectedCheckout)) {
      throw new MissionSpecError(
        'ARCHIVE_CHECKOUT_MISMATCH',
        `Source checkout switched from ${JSON.stringify(expectedCheckout)} to ${JSON.stringify(liveCheckout)} before Archive publication.`,
        {
          relatedIds: [changeId],
          data: {
            expectedCheckout,
            actualCheckout: liveCheckout,
          },
        },
      );
    }

    await faultInjector.hit('archive_after_checkout_guard');
    return await fn();
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
    try {
      if (fs.existsSync(indexLockPath)) {
        fs.unlinkSync(indexLockPath);
      }
    } catch {
      // Ignore unlink race
    }
  }
}

export interface ExecuteArchiveOptions {
  cwd: string;
  changeId: string;
  dryRun?: boolean;
  revision?: string;
  sessionId?: string;
  generation?: number;
}

export async function executeArchive(
  options: ExecuteArchiveOptions,
): Promise<ArchiveResultData> {
  const changeId = options.changeId.trim();
  const dryRun = Boolean(options.dryRun);

  if (!dryRun && !options.revision) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Applying "missionspec archive <id>" requires --revision <digest> (or pass --dry-run to preview).',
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
  if (!dryRun) {
    assertWriteCompatibility(ws);
  }

  const changeDirRel = `.missionspec/changes/${changeId}`;
  const changeDirAbs = ws.resolveSafeRelativePath(changeDirRel, '.missionspec/changes');

  const evaluateAndPrepare = async (): Promise<{
    approval: ApprovalRecord;
    writer: WriterRecord;
    handoffs: HandoffsFile;
    updates: CanonicalSpecUpdatePlan[];
    diff: ArchiveDiffSummary;
    planningRecordDigest: string | null;
  }> => {
    const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
    if (pendingJournals.length > 0) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Cannot archive "${changeId}" while transaction ${pendingJournals[0]!.transactionId} (${pendingJournals[0]!.operation}) is pending.`,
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

    const progressPath = path.join(changeDirAbs, 'progress.json');
    const progress = fs.existsSync(progressPath)
      ? readJsonSync<ProgressRecord>('progress', progressPath)
      : null;

    const cpPath = path.join(changeDirAbs, 'checkpoint.json');
    const checkpoint = fs.existsSync(cpPath)
      ? readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath)
      : null;

    // A49: Enforce sourceWorktreeId before reservation, approval, evidence, or clean-tree checks
    if (progress?.implementationStarted) {
      if (
        !ws.sourceWorktreeId ||
        progress.implementationStarted.sourceWorktreeId !== ws.sourceWorktreeId
      ) {
        throw new MissionSpecError(
          'ARCHIVE_WORKTREE_MISMATCH',
          `Change "${changeId}" was started in worktree ${progress.implementationStarted.sourceWorktreeId}, not current worktree ${ws.sourceWorktreeId ?? 'unknown'}.`,
          {
            path: `${changeDirRel}/progress.json`,
            relatedIds: [changeId],
            data: {
              expectedWorktreeId: progress.implementationStarted.sourceWorktreeId,
              actualWorktreeId: ws.sourceWorktreeId,
            },
          },
        );
      }
    } else if (checkpoint) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Change "${changeId}" has a checkpoint record without an implementationStarted marker in progress.json.`,
        { path: `${changeDirRel}/progress.json`, relatedIds: [changeId] },
      );
    }

    const writer = readVerifiedWriterRecord(ws, Boolean(progress?.implementationStarted));
    const handoffs = readHandoffsFile(ws);
    const reservation = handoffs.entries[changeId];

    // A59: Enforce sourceCheckout against active writer or released checkpoint/reservation
    const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
    if (writer.owner && writer.owner.changeId === changeId) {
      if (JSON.stringify(writer.owner.sourceCheckout) !== JSON.stringify(liveCheckout)) {
        throw new MissionSpecError(
          'ARCHIVE_CHECKOUT_MISMATCH',
          `Active writer for "${changeId}" is bound to ${JSON.stringify(writer.owner.sourceCheckout)}, but current checkout is ${JSON.stringify(liveCheckout)}.`,
          {
            relatedIds: [changeId],
            data: {
              expectedCheckout: writer.owner.sourceCheckout,
              actualCheckout: liveCheckout,
            },
          },
        );
      }
      if (writer.owner.editState === 'checkout_stopped') {
        throw new MissionSpecError(
          'WRITER_CHECKOUT_STOPPED',
          `Writer grant for "${changeId}" is in checkout_stopped state; complete verified Pause or takeover before archiving.`,
          { relatedIds: [changeId] },
        );
      }
    } else if (checkpoint || reservation) {
      if (checkpoint && reservation) {
        if (
          checkpoint.checkpointId !== reservation.checkpointId ||
          checkpoint.revision !== reservation.revision ||
          checkpoint.writerGeneration !== reservation.writerGeneration ||
          JSON.stringify(checkpoint.sourceCheckout) !== JSON.stringify(reservation.sourceCheckout)
        ) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Checkpoint and worktree reservation for "${changeId}" do not match.`,
            { path: `${changeDirRel}/checkpoint.json`, relatedIds: [changeId] },
          );
        }
      }
      const expectedCheckout = (reservation ?? checkpoint)!.sourceCheckout;
      if (JSON.stringify(expectedCheckout) !== JSON.stringify(liveCheckout)) {
        throw new MissionSpecError(
          'ARCHIVE_CHECKOUT_MISMATCH',
          `Paused change "${changeId}" is bound to checkout ${JSON.stringify(expectedCheckout)}, but current checkout is ${JSON.stringify(liveCheckout)}.`,
          {
            relatedIds: [changeId],
            data: {
              expectedCheckout,
              actualCheckout: liveCheckout,
            },
          },
        );
      }
    }

    // Foreign writer check
    if (writer.owner && writer.owner.changeId !== changeId) {
      throw new MissionSpecError(
        'WRITER_ACTIVE',
        `Worktree writer is currently owned by foreign change "${writer.owner.changeId}".`,
        { relatedIds: [changeId, writer.owner.changeId] },
      );
    }

    // A11 / A19: If archiving change owns the writer on apply, require BOTH session and generation and clean shutdown (F-006, F-007)
    if (!dryRun && writer.owner && writer.owner.changeId === changeId) {
      if (!options.sessionId || options.sessionId.trim() !== writer.owner.sessionId) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Provided --session (${options.sessionId ?? 'missing'}) does not match active writer owner session (${writer.owner.sessionId}).`,
          { relatedIds: [changeId] },
        );
      }
      if (options.generation === undefined || options.generation !== writer.generation) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Provided --generation (${options.generation ?? 'missing'}) does not match active writer generation (${writer.generation}).`,
          { relatedIds: [changeId] },
        );
      }

      const adapterStatePath = path.join(ws.missionSpecGitDir, 'adapter', 'state.json');
      if (fs.existsSync(adapterStatePath)) {
        try {
          const adapterState = parseStrictJson<{
            shutdownUnconfirmed?: boolean;
            outstandingOperations?: unknown[];
          }>(fs.readFileSync(adapterStatePath, 'utf8'), adapterStatePath);
          if (
            adapterState.shutdownUnconfirmed ||
            (Array.isArray(adapterState.outstandingOperations) &&
              adapterState.outstandingOperations.length > 0)
          ) {
            throw new MissionSpecError(
              'WRITER_SHUTDOWN_UNCONFIRMED',
              `Writer shutdown is unconfirmed for change "${changeId}" (outstanding operations remain active).`,
              { relatedIds: [changeId] },
            );
          }
        } catch (err) {
          if (err instanceof MissionSpecError) throw err;
          throw new MissionSpecError(
            'WRITER_SHUTDOWN_UNCONFIRMED',
            `Unable to verify adapter shutdown state at "${adapterStatePath}": ${(err as Error).message}`,
            { path: adapterStatePath, relatedIds: [changeId] },
          );
        }
      }
    }

    // A45: Restricted handoff check
    if (checkpoint?.requiresReapproval || reservation?.requiresReapproval) {
      throw new MissionSpecError(
        'APPROVAL_REQUIRED',
        `Change "${changeId}" has a restricted handoff (requiresReapproval=true) and must be reapproved before archiving.`,
        { path: `${changeDirRel}/checkpoint.json`, relatedIds: [changeId] },
      );
    }

    // Validate change directory and canonical specs
    const canonical = loadCanonicalSpecsMap(ws.missionSpecRoot);
    const val = validateChangeDirectory(ws.missionSpecRoot, changeId, canonical);
    if (!val.valid || !val.revision) {
      const firstErr = val.findings.find((f) => f.severity === 'error');
      const code = firstErr?.code ?? 'SCHEMA_VALIDATION_FAILED';
      throw new MissionSpecError(
        code,
        firstErr?.message ?? `Validation failed for change "${changeId}".`,
        {
          path: firstErr?.path,
          relatedIds: firstErr?.relatedIds ?? [changeId],
          data: val,
        },
      );
    }

    const approvalPath = path.join(changeDirAbs, 'approval.json');
    if (!fs.existsSync(approvalPath)) {
      throw new MissionSpecError(
        'APPROVAL_REQUIRED',
        `Change "${changeId}" has not been approved yet.`,
        { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
      );
    }
    const approval = readJsonSync<ApprovalRecord>('approval', approvalPath);

    if (approval.revision !== val.revision) {
      throw new MissionSpecError(
        'REVISION_MISMATCH',
        `Current plan revision (${val.revision}) differs from approved revision (${approval.revision}).`,
        { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
      );
    }

    if (options.revision && options.revision.trim() !== approval.revision) {
      throw new MissionSpecError(
        'REVISION_MISMATCH',
        `Requested --revision (${options.revision.trim()}) does not match approved revision (${approval.revision}).`,
        { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
      );
    }

    const reqsFile = readJsonSync<RequirementsFile>(
      'requirements',
      path.join(changeDirAbs, 'requirements.json'),
    );
    const tasksFile = readJsonSync<TasksFile>('tasks', path.join(changeDirAbs, 'tasks.json'));

    if (tasksFile.tasks.length === 0) {
      throw new MissionSpecError(
        'TASK_BLOCKED',
        `Change "${changeId}" has no tasks in tasks.json.`,
        { path: `${changeDirRel}/tasks.json`, relatedIds: [changeId] },
      );
    }

    for (const task of tasksFile.tasks) {
      const taskState =
        progress && progress.revision === approval.revision
          ? progress.tasks[task.id]?.state ?? 'pending'
          : 'pending';
      if (taskState !== 'done') {
        throw new MissionSpecError(
          'TASK_BLOCKED',
          `Cannot archive "${changeId}": task "${task.id}" is "${taskState}" (all tasks must be "done").`,
          { path: `${changeDirRel}/progress.json`, relatedIds: [changeId, task.id] },
        );
      }
    }

    await assertCleanApplicationTree(ws.worktreeRoot, `archiving change "${changeId}"`);
    const currentTreeDigest = await computeApplicationTreeDigest(ws.worktreeRoot);
    const attempts = loadAttemptsForChange(changeDirAbs);
    const attestations = loadAttestationsForChange(changeDirAbs);

    for (const edit of reqsFile.edits) {
      if (edit.op === 'retire') continue;
      for (const crit of edit.requirement.criteria) {
        if (crit.evidenceMode === 'none') {
          continue;
        }
        if (crit.evidenceMode === 'manual') {
          const matching = attestations
            .filter(
              (a) =>
                a.criterionId === crit.id &&
                a.revision === approval.revision &&
                a.treeDigest === currentTreeDigest,
            )
            .sort((a, b) => b.sequence - a.sequence);
          const latest = matching[0];
          if (!latest || latest.outcome !== 'passed') {
            throw new MissionSpecError(
              'EVIDENCE_REQUIRED',
              `Manual criterion "${crit.id}" lacks a fresh "passed" attestation for revision ${approval.revision} and current application tree.`,
              { path: `${changeDirRel}/requirements.json`, relatedIds: [changeId, crit.id] },
            );
          }
          continue;
        }

        // runnable
        const checkIds = crit.checkIds ?? [];
        if (checkIds.length === 0) {
          throw new MissionSpecError(
            'EVIDENCE_REQUIRED',
            `Runnable criterion "${crit.id}" has no mapped checkIds.`,
            { path: `${changeDirRel}/requirements.json`, relatedIds: [changeId, crit.id] },
          );
        }
        for (const chkId of checkIds) {
          const matching = attempts
            .filter(
              (a) =>
                a.checkId === chkId &&
                a.revision === approval.revision &&
                a.treeDigest === currentTreeDigest,
            )
            .sort((a, b) => b.attemptNumber - a.attemptNumber);
          const latest = matching[0];
          if (!latest || latest.state !== 'passed') {
            throw new MissionSpecError(
              'EVIDENCE_REQUIRED',
              `Runnable criterion "${crit.id}" (check "${chkId}") lacks a fresh "passed" attempt for revision ${approval.revision} and current application tree (state: ${latest?.state ?? 'missing'}).`,
              {
                path: `${changeDirRel}/requirements.json`,
                relatedIds: [changeId, crit.id, chkId],
              },
            );
          }
        }
      }
    }

    const { updates, diff } = buildCanonicalMergePlan(
      ws,
      reqsFile,
      canonical.specsByCapability,
    );

    const planningCpPath = path.join(changeDirAbs, 'planning-checkpoint.json');
    const planningRecordDigest = fs.existsSync(planningCpPath)
      ? sha256File(planningCpPath)
      : null;

    return {
      approval,
      writer,
      handoffs,
      updates,
      diff,
      planningRecordDigest,
    };
  };

  if (dryRun) {
    const prep = await evaluateAndPrepare();
    return {
      changeId,
      revision: prep.approval.revision,
      dryRun: true,
      writerGeneration: prep.writer.generation,
      planningRecordDigest: prep.planningRecordDigest,
      diff: prep.diff,
    };
  }

  const txId = crypto.randomUUID().toLowerCase();

  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [
      { kind: 'archive' },
      { kind: 'writer' },
      { kind: 'change', targetId: changeId },
      { kind: 'transaction', targetId: txId },
    ],
    async () => {
      assertWriteCompatibility(ws);
      // Optional barrier for A65 before Archive captures planningRecordDigest
      await faultInjector.hit('archive_under_locks_before_prepare');

      const prep = await evaluateAndPrepare();
      const sourceWorktreeId =
        ws.sourceWorktreeId ?? prep.writer.sourceWorktreeId;
      const expectedCheckout = await resolveSourceCheckout(ws.worktreeRoot);

      const stagingDir = path.join(ws.missionSpecGitDir, 'staging', txId);
      fs.mkdirSync(stagingDir, { recursive: true });

      const journalEntries: JournalFileEntry[] = [];
      for (const u of prep.updates) {
        const stagingPath = path.join(stagingDir, `next-${u.capability}.json`);
        writeTextAtomicSync(stagingPath, u.nextContent);

        let backupPath: string | null = null;
        if (u.priorContent !== null) {
          backupPath = path.join(stagingDir, `backup-${u.capability}.json`);
          writeTextAtomicSync(backupPath, u.priorContent);
        }

        journalEntries.push({
          path: u.relPath,
          priorHash: u.priorHash,
          nextHash: u.nextHash,
          stagingPath,
          backupPath,
        });
      }

      const reservation = prep.handoffs.entries[changeId];
      const journal: TransactionJournalRecord = {
        schemaVersion: 1,
        transactionFormatVersion: 1,
        transactionId: txId,
        operation: 'archive',
        changeId,
        revision: prep.approval.revision,
        phase: 'prepared',
        sourceWorktreeId,
        sourceCheckout: expectedCheckout,
        expectedOwner: prep.writer.owner,
        expectedGeneration: prep.writer.generation,
        sourceCheckpointId: reservation?.checkpointId ?? null,
        planningRecordDigest: prep.planningRecordDigest,
        entries: journalEntries,
      };

      writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
      await faultInjector.hit('archive_after_prepared');

      return await withGitCheckoutExclusionGuard(
        ws,
        expectedCheckout,
        changeId,
        async () => {
          // 1. Atomically replace canonical spec files
          for (const u of prep.updates) {
            writeJsonAtomicSync('canonical-spec', u.absPath, u.nextSpec);
          }
          await faultInjector.hit('archive_after_canonical_replace');

          // 2. Update journal to phase='committed'
          journal.phase = 'committed';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('archive_after_committed');

          // 3. Move .missionspec/changes/<id> to .missionspec/archive/<id>
          const archivedRel = `.missionspec/archive/${changeId}`;
          const archivedAbs = ws.resolveSafeRelativePath(archivedRel, '.missionspec/archive');
          fs.mkdirSync(path.dirname(archivedAbs), { recursive: true });
          if (fs.existsSync(changeDirAbs)) {
            fs.renameSync(changeDirAbs, archivedAbs);
          }
          await faultInjector.hit('archive_after_move_before_release');

          // 4. Clear matching writer.owner and handoffs.json entry while preserving generation
          const currentWriter = readVerifiedWriterRecord(ws, false);
          if (currentWriter.owner && currentWriter.owner.changeId === changeId) {
            const nextWriter: WriterRecord = {
              schemaVersion: 1,
              sourceWorktreeId: currentWriter.sourceWorktreeId,
              generation: currentWriter.generation,
              owner: null,
            };
            writeBothWriterRecords(ws, nextWriter);
          }

          const currentHandoffs = readHandoffsFile(ws);
          if (currentHandoffs.entries[changeId]) {
            delete currentHandoffs.entries[changeId];
            writeHandoffsFile(ws, currentHandoffs);
          }

          journal.phase = 'writerReleased';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          await faultInjector.hit('archive_after_writer_released');

          // 5. Record idempotent completion receipt, clean staging, and retire journal
          writeLastArchiveRecoveryReceipt(ws.missionSpecGitDir, {
            schemaVersion: 1,
            transactionId: txId,
            changeId,
            revision: prep.approval.revision,
            sourceWorktreeId,
            sourceCheckout: expectedCheckout,
            writerGeneration: prep.writer.generation,
            planningRecordDigest: prep.planningRecordDigest,
            completedAt: new Date().toISOString(),
          });

          fs.rmSync(stagingDir, { recursive: true, force: true });
          retireTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, txId);

          return {
            changeId,
            revision: prep.approval.revision,
            dryRun: false,
            archivedPath: archivedRel,
            transactionId: txId,
            writerGeneration: prep.writer.generation,
            planningRecordDigest: prep.planningRecordDigest,
            diff: prep.diff,
          };
        },
      );
    },
  );
}

export interface ExecuteArchiveRecoverOptions {
  cwd: string;
  action: 'finish' | 'rollback';
  prompt: InteractivePromptPort;
}

export async function executeArchiveRecover(
  options: ExecuteArchiveRecoverOptions,
): Promise<ArchiveRecoverResultData> {
  const action = options.action;
  if (action !== 'finish' && action !== 'rollback') {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid archive recover action "${String(action)}". Expected "finish" or "rollback".`,
    );
  }

  if (!options.prompt.isInteractiveTTY()) {
    throw new MissionSpecError(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      `"missionspec archive recover ${action}" requires interactive developer confirmation in a terminal.`,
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

  const archiveJournals = listTransactionJournals(ws.missionSpecGitDir).filter(
    (j) => j.operation === 'archive',
  );

  // Handle idempotent replay of `archive recover finish` after completion (A11, A17)
  if (archiveJournals.length === 0) {
    const lastReceipt = readLastArchiveRecoveryReceipt(ws.missionSpecGitDir);
    if (action === 'finish' && lastReceipt) {
      if (!ws.sourceWorktreeId || lastReceipt.sourceWorktreeId !== ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'ARCHIVE_WORKTREE_MISMATCH',
          `Archive transaction ${lastReceipt.transactionId} belongs to worktree ${lastReceipt.sourceWorktreeId}, not ${ws.sourceWorktreeId ?? 'unknown'}.`,
          { relatedIds: [lastReceipt.changeId] },
        );
      }
      const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
      if (JSON.stringify(lastReceipt.sourceCheckout) !== JSON.stringify(liveCheckout)) {
        throw new MissionSpecError(
          'ARCHIVE_CHECKOUT_MISMATCH',
          `Archive transaction ${lastReceipt.transactionId} belongs to checkout ${JSON.stringify(lastReceipt.sourceCheckout)}, not ${JSON.stringify(liveCheckout)}.`,
          { relatedIds: [lastReceipt.changeId] },
        );
      }
      const archivedAbs = path.join(ws.missionSpecRoot, 'archive', lastReceipt.changeId);
      if (!fs.existsSync(archivedAbs)) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Archived directory .missionspec/archive/${lastReceipt.changeId} is missing.`,
          { relatedIds: [lastReceipt.changeId] },
        );
      }
      const confirmed = await options.prompt.confirm(
        `Confirm idempotent Archive finish replay for "${lastReceipt.changeId}" (transaction ${lastReceipt.transactionId})`,
      );
      if (!confirmed) {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          'Archive recovery cancelled by developer.',
        );
      }
      return {
        action: 'finish',
        transactionId: lastReceipt.transactionId,
        changeId: lastReceipt.changeId,
        revision: lastReceipt.revision,
        phase: 'completed',
        writerGeneration: lastReceipt.writerGeneration,
        idempotentReplay: true,
      };
    }

    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'No pending Archive transaction journal found to recover.',
    );
  }

  const journal = archiveJournals[0]!;
  const changeId = journal.changeId;

  const validateJournalAndEnvironment = async () => {
    assertWriteCompatibility(ws);
    if (!ws.sourceWorktreeId || journal.sourceWorktreeId !== ws.sourceWorktreeId) {
      throw new MissionSpecError(
        'ARCHIVE_WORKTREE_MISMATCH',
        `Pending Archive journal for "${changeId}" belongs to worktree ${journal.sourceWorktreeId}, not current worktree ${ws.sourceWorktreeId ?? 'unknown'}.`,
        { relatedIds: [changeId] },
      );
    }

    // Check started change marker in either changes/<id> or archive/<id> (A49)
    const activeChangeDir = path.join(ws.missionSpecRoot, 'changes', changeId);
    const archivedChangeDir = path.join(ws.missionSpecRoot, 'archive', changeId);
    const effectiveDir = fs.existsSync(activeChangeDir) ? activeChangeDir : archivedChangeDir;
    if (!fs.existsSync(effectiveDir)) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Change "${changeId}" was not found in active changes or archive during Archive recovery.`,
        { relatedIds: [changeId] },
      );
    }

    const progressPath = path.join(effectiveDir, 'progress.json');
    if (fs.existsSync(progressPath)) {
      const progress = readJsonSync<ProgressRecord>('progress', progressPath);
      if (
        progress.implementationStarted &&
        progress.implementationStarted.sourceWorktreeId !== ws.sourceWorktreeId
      ) {
        throw new MissionSpecError(
          'ARCHIVE_WORKTREE_MISMATCH',
          `Change "${changeId}" implementationStarted.sourceWorktreeId (${progress.implementationStarted.sourceWorktreeId}) does not match worktree (${ws.sourceWorktreeId}).`,
          { relatedIds: [changeId] },
        );
      }
    }

    const liveCheckout = await resolveSourceCheckout(ws.worktreeRoot);
    if (JSON.stringify(journal.sourceCheckout) !== JSON.stringify(liveCheckout)) {
      throw new MissionSpecError(
        'ARCHIVE_CHECKOUT_MISMATCH',
        `Pending Archive transaction for "${changeId}" is bound to checkout ${JSON.stringify(journal.sourceCheckout)}, but current checkout is ${JSON.stringify(liveCheckout)}.`,
        {
          relatedIds: [changeId],
          data: {
            expectedCheckout: journal.sourceCheckout,
            actualCheckout: liveCheckout,
          },
        },
      );
    }

    if (action === 'rollback' && journal.phase !== 'prepared') {
      throw new MissionSpecError(
        'ARCHIVE_CONFLICT',
        `Cannot rollback Archive transaction ${journal.transactionId} in phase "${journal.phase}" (rollback is only allowed when phase is "prepared").`,
        { relatedIds: [changeId] },
      );
    }

    // Verify canonical file hashes against priorHash / nextHash
    for (const entry of journal.entries) {
      const absPath = ws.resolveSafeRelativePath(entry.path, '.missionspec/specs');
      const currentHash = fs.existsSync(absPath) ? sha256File(absPath) : null;
      if (currentHash !== entry.priorHash && currentHash !== entry.nextHash) {
        throw new MissionSpecError(
          'ARCHIVE_CONFLICT',
          `Canonical specification file "${entry.path}" was modified externally since Archive preparation.`,
          { path: entry.path, relatedIds: [changeId] },
        );
      }
    }

    // Verify writer state (A11)
    const writer = readVerifiedWriterRecord(ws, false);
    if (writer.generation !== journal.expectedGeneration) {
      throw new MissionSpecError(
        'RECOVERY_REQUIRED',
        `Writer generation (${writer.generation}) does not match Archive journal expectedGeneration (${journal.expectedGeneration}).`,
        { relatedIds: [changeId] },
      );
    }

    if (writer.owner !== null) {
      if (
        !journal.expectedOwner ||
        JSON.stringify(writer.owner) !== JSON.stringify(journal.expectedOwner)
      ) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Current writer owner does not match Archive journal expectedOwner for "${changeId}".`,
          { relatedIds: [changeId] },
        );
      }
    }
  };

  await withOrderedLocks(
    ws.missionSpecGitDir,
    [
      { kind: 'archive' },
      { kind: 'writer' },
      { kind: 'change', targetId: changeId },
      { kind: 'transaction', targetId: journal.transactionId },
    ],
    validateJournalAndEnvironment,
  );

  const confirmed = await options.prompt.confirm(
    `Confirm Archive recovery "${action}" for change "${changeId}" (transaction ${journal.transactionId}, phase: ${journal.phase})`,
  );
  if (!confirmed) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      `Archive recovery "${action}" was cancelled by the developer.`,
      { relatedIds: [changeId] },
    );
  }

  return await withOrderedLocks(
    ws.missionSpecGitDir,
    [
      { kind: 'archive' },
      { kind: 'writer' },
      { kind: 'change', targetId: changeId },
      { kind: 'transaction', targetId: journal.transactionId },
    ],
    async () => {
      // Reload authoritative journal under reacquired locks to prevent stale pre-prompt replay (F-002)
      const freshJournals = listTransactionJournals(ws.missionSpecGitDir).filter(
        (j) => j.operation === 'archive' && j.transactionId === journal.transactionId,
      );
      if (freshJournals.length === 0 && action === 'rollback') {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Archive transaction "${journal.transactionId}" was already completed or retired while waiting for confirmation.`,
          { relatedIds: [changeId, journal.transactionId] },
        );
      }
      if (freshJournals[0]) {
        Object.assign(journal, freshJournals[0]);
      }
      await validateJournalAndEnvironment();

      return await withGitCheckoutExclusionGuard(
        ws,
        journal.sourceCheckout,
        changeId,
        async () => {
          const stagingDir = path.join(
            ws.missionSpecGitDir,
            'staging',
            journal.transactionId,
          );

          if (action === 'rollback') {
            for (const entry of journal.entries) {
              const absPath = ws.resolveSafeRelativePath(entry.path, '.missionspec/specs');
              const currentHash = fs.existsSync(absPath) ? sha256File(absPath) : null;
              if (currentHash === entry.priorHash) {
                continue;
              }
              if (entry.priorHash === null) {
                if (fs.existsSync(absPath)) {
                  fs.unlinkSync(absPath);
                }
              } else {
                if (!entry.backupPath || !fs.existsSync(entry.backupPath)) {
                  throw new MissionSpecError(
                    'RECOVERY_REQUIRED',
                    `Missing backup file for rollback of "${entry.path}".`,
                    { path: entry.path, relatedIds: [changeId] },
                  );
                }
                const backupContent = fs.readFileSync(entry.backupPath, 'utf8');
                if (sha256Hex(Buffer.from(backupContent, 'utf8')) !== entry.priorHash) {
                  throw new MissionSpecError(
                    'RECOVERY_REQUIRED',
                    `Backup file hash mismatch for rollback of "${entry.path}".`,
                    { path: entry.path, relatedIds: [changeId] },
                  );
                }
                writeTextAtomicSync(absPath, backupContent);
              }
            }

            fs.rmSync(stagingDir, { recursive: true, force: true });
            retireTransactionJournal(
              ws.missionSpecGitDir,
              ws.missionSpecRoot,
              journal.transactionId,
            );

            return {
              action: 'rollback',
              transactionId: journal.transactionId,
              changeId,
              revision: journal.revision,
              phase: 'rolled_back',
              writerGeneration: journal.expectedGeneration,
            };
          }

          // action === 'finish'
          const activeChangeDir = ws.resolveSafeRelativePath(
            `.missionspec/changes/${changeId}`,
            '.missionspec/changes',
          );
          const archivedChangeDir = ws.resolveSafeRelativePath(
            `.missionspec/archive/${changeId}`,
            '.missionspec/archive',
          );

          if (fs.existsSync(activeChangeDir) && fs.existsSync(archivedChangeDir)) {
            throw new MissionSpecError(
              'RECOVERY_REQUIRED',
              `Both active (.missionspec/changes/${changeId}) and archived (.missionspec/archive/${changeId}) directories exist simultaneously.`,
              { relatedIds: [changeId] },
            );
          }

          // 1. Ensure canonical spec files are written to nextHash (verifying staging hash per F-004)
          for (const entry of journal.entries) {
            const absPath = ws.resolveSafeRelativePath(entry.path, '.missionspec/specs');
            const currentHash = fs.existsSync(absPath) ? sha256File(absPath) : null;
            if (currentHash !== entry.nextHash) {
              if (entry.stagingPath && fs.existsSync(entry.stagingPath)) {
                const stagedContent = fs.readFileSync(entry.stagingPath, 'utf8');
                if (sha256Hex(Buffer.from(stagedContent, 'utf8')) !== entry.nextHash) {
                  throw new MissionSpecError(
                    'RECOVERY_REQUIRED',
                    `Staged canonical spec hash mismatch for "${entry.path}".`,
                    { path: entry.path, relatedIds: [changeId] },
                  );
                }
                writeTextAtomicSync(absPath, stagedContent);
              } else {
                // Recompute from retained requirements.json
                const effectiveDir = fs.existsSync(activeChangeDir)
                  ? activeChangeDir
                  : archivedChangeDir;
                const reqsFile = readJsonSync<RequirementsFile>(
                  'requirements',
                  path.join(effectiveDir, 'requirements.json'),
                );
                const canonical = loadCanonicalSpecsMap(ws.missionSpecRoot);
                const { updates } = buildCanonicalMergePlan(
                  ws,
                  reqsFile,
                  canonical.specsByCapability,
                );
                const match = updates.find((u) => u.relPath === entry.path);
                if (!match || match.nextHash !== entry.nextHash) {
                  throw new MissionSpecError(
                    'RECOVERY_REQUIRED',
                    `Unable to reconstruct staged canonical spec for "${entry.path}".`,
                    { path: entry.path, relatedIds: [changeId] },
                  );
                }
                writeJsonAtomicSync('canonical-spec', absPath, match.nextSpec);
              }
            }
          }

          if (journal.phase === 'prepared') {
            journal.phase = 'committed';
            writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);
          }

          // 2. Ensure change directory is moved to archive/<id>
          if (fs.existsSync(activeChangeDir) && !fs.existsSync(archivedChangeDir)) {
            fs.mkdirSync(path.dirname(archivedChangeDir), { recursive: true });
            fs.renameSync(activeChangeDir, archivedChangeDir);
          }
          if (!fs.existsSync(archivedChangeDir)) {
            throw new MissionSpecError(
              'RECOVERY_REQUIRED',
              `Archived change directory .missionspec/archive/${changeId} is missing during finish.`,
              { relatedIds: [changeId] },
            );
          }

          // 3. Ensure writer owner and handoff reservation are cleared while preserving generation
          const writer = readVerifiedWriterRecord(ws, false);
          if (writer.owner !== null && writer.owner.changeId === changeId) {
            writeBothWriterRecords(ws, {
              schemaVersion: 1,
              sourceWorktreeId: writer.sourceWorktreeId,
              generation: journal.expectedGeneration,
              owner: null,
            });
          }

          const handoffs = readHandoffsFile(ws);
          if (handoffs.entries[changeId]) {
            delete handoffs.entries[changeId];
            writeHandoffsFile(ws, handoffs);
          }

          journal.phase = 'writerReleased';
          writeTransactionJournal(ws.missionSpecGitDir, ws.missionSpecRoot, journal);

          // 4. Write idempotent receipt and retire journal
          writeLastArchiveRecoveryReceipt(ws.missionSpecGitDir, {
            schemaVersion: 1,
            transactionId: journal.transactionId,
            changeId,
            revision: journal.revision,
            sourceWorktreeId: journal.sourceWorktreeId,
            sourceCheckout: journal.sourceCheckout,
            writerGeneration: journal.expectedGeneration,
            planningRecordDigest: journal.planningRecordDigest ?? null,
            completedAt: new Date().toISOString(),
          });

          fs.rmSync(stagingDir, { recursive: true, force: true });
          retireTransactionJournal(
            ws.missionSpecGitDir,
            ws.missionSpecRoot,
            journal.transactionId,
          );

          return {
            action: 'finish',
            transactionId: journal.transactionId,
            changeId,
            revision: journal.revision,
            phase: 'completed',
            writerGeneration: journal.expectedGeneration,
          };
        },
      );
    },
  );
}
