import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import { computeChangeDigests } from './digest.js';
import { listTransactionJournals } from './journal.js';
import { withOrderedLocks } from './locks.js';
import { validateChangeDirectory } from './planner.js';
import { assertWriteCompatibility, readJsonSync, writeJsonAtomicSync } from './record-store.js';
import { resolveWorkspace } from './root-resolver.js';
import type {
  ApprovalRecord,
  ImplementCheckpointRecord,
  ProgressRecord,
  TaskProgressEntry,
  TaskProgressState,
  TasksFile,
  WriterRecord,
} from './types.js';

export type TaskTransitionAction = 'start' | 'done' | 'block' | 'unblock';

export interface TaskTransitionOptions {
  cwd: string;
  id: string;
  taskId: string;
  action: TaskTransitionAction;
  revision: string;
  session: string;
  generation: number;
  note?: string;
}

export interface TaskTransitionResultData {
  changeId: string;
  revision: string;
  taskId: string;
  state: TaskProgressState;
  updatedAt: string;
  taskCursor: string | null;
  note?: string;
}

const VALID_ACTIONS: readonly TaskTransitionAction[] = ['start', 'done', 'block', 'unblock'];

function computeNextTaskCursor(
  tasksFile: TasksFile,
  progressTasks: Record<string, TaskProgressEntry>,
): string | null {
  for (const t of tasksFile.tasks) {
    if (progressTasks[t.id]?.state === 'in_progress') {
      return t.id;
    }
  }

  for (const t of tasksFile.tasks) {
    const state = progressTasks[t.id]?.state ?? 'pending';
    if (state === 'pending') {
      const depsDone = t.dependsOn.every((depId) => progressTasks[depId]?.state === 'done');
      if (depsDone) {
        return t.id;
      }
    }
  }

  return null;
}

export async function executeTaskTransition(
  options: TaskTransitionOptions,
): Promise<TaskTransitionResultData> {
  const changeId = options.id.trim();
  const taskId = options.taskId.trim();
  const action = options.action;
  const requestedRevision = options.revision.trim().toLowerCase();
  const session = options.session.trim();
  const generation = options.generation;
  const trimmedNote = options.note?.trim();

  if (!VALID_ACTIONS.includes(action)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid task transition action "${String(action)}". Must be one of: start, done, block, unblock.`,
    );
  }

  if ((action === 'block' || action === 'unblock') && (!trimmedNote || trimmedNote.length === 0)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Task "${action}" requires a non-blank --note <text> argument.`,
      { relatedIds: [changeId, taskId] },
    );
  }

  if (!Number.isInteger(generation) || generation < 1) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --generation "${String(options.generation)}". Must be a positive integer.`,
    );
  }

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(session)) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --session "${options.session}". Must be a valid UUID.`,
    );
  }

  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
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
          `Pending transaction "${pendingJournals[0]!.transactionId}" must be recovered before mutating tasks.`,
          { relatedIds: [changeId, pendingJournals[0]!.transactionId] },
        );
      }

      const changeDirRel = `.missionspec/changes/${changeId}`;
      const changeDirAbs = path.join(ws.missionSpecRoot, 'changes', changeId);
      if (!fs.existsSync(changeDirAbs)) {
        throw new MissionSpecError(
          'CHANGE_NOT_FOUND',
          `Change "${changeId}" does not exist at ${changeDirRel}.`,
          { path: changeDirRel, relatedIds: [changeId] },
        );
      }

      // Verify writer.json in <git-dir>/missionspec/writer.json
      const gitWriterPath = path.join(ws.missionSpecGitDir, 'writer.json');
      const runtimeWriterPath = path.join(ws.missionSpecRoot, '.runtime', 'writer.json');
      if (!fs.existsSync(gitWriterPath)) {
        throw new MissionSpecError(
          'WRITER_STALE',
          'No active worktree writer record found in Git administrative directory.',
          { relatedIds: [changeId] },
        );
      }
      const writer = readJsonSync<WriterRecord>('writer', gitWriterPath);
      if (fs.existsSync( path.join(changeDirAbs, 'progress.json') )) {
        const progCheck = readJsonSync<ProgressRecord>('progress', path.join(changeDirAbs, 'progress.json'));
        if (progCheck.implementationStarted && !fs.existsSync(runtimeWriterPath)) {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            'Worktree runtime writer mirror (.missionspec/.runtime/writer.json) is missing after implementationStarted.',
            { path: '.missionspec/.runtime/writer.json', relatedIds: [changeId] },
          );
        }
      }

      if (
        !writer.owner ||
        writer.owner.changeId !== changeId ||
        writer.owner.sessionId.toLowerCase() !== session.toLowerCase() ||
        writer.generation !== generation
      ) {
        throw new MissionSpecError(
          'WRITER_STALE',
          `Writer ownership mismatch for change "${changeId}" (requested session=${session}, generation=${generation}; current owner=${writer.owner?.sessionId ?? 'none'}, generation=${writer.generation}).`,
          { relatedIds: [changeId] },
        );
      }

      if (writer.owner.editState === 'checkout_stopped') {
        throw new MissionSpecError(
          'WRITER_CHECKOUT_STOPPED',
          `Writer grant at generation ${generation} for change "${changeId}" was stopped after a checkout switch and can no longer mutate tasks.`,
          { relatedIds: [changeId] },
        );
      }

      if (JSON.stringify(ws.sourceCheckout) !== JSON.stringify(writer.owner.sourceCheckout)) {
        throw new MissionSpecError(
          'WRITER_CHECKOUT_MISMATCH',
          `Current Git checkout does not match writer owner's sourceCheckout for change "${changeId}".`,
          { relatedIds: [changeId] },
        );
      }

      // Verify approval.json and current plan revision
      const approvalPath = path.join(changeDirAbs, 'approval.json');
      if (!fs.existsSync(approvalPath)) {
        throw new MissionSpecError(
          'APPROVAL_REQUIRED',
          `Change "${changeId}" has not been approved. Run "missionspec approve ${changeId} --revision <digest>" in an interactive terminal first.`,
          { path: `${changeDirRel}/approval.json`, relatedIds: [changeId] },
        );
      }
      const approval = readJsonSync<ApprovalRecord>(
        'approval',
        approvalPath,
        `${changeDirRel}/approval.json`,
      );

      const cpPath = path.join(changeDirAbs, 'checkpoint.json');
      if (fs.existsSync(cpPath)) {
        const cp = readJsonSync<ImplementCheckpointRecord>(
          'checkpoint',
          cpPath,
          `${changeDirRel}/checkpoint.json`,
        );
        if (cp.requiresReapproval) {
          throw new MissionSpecError(
            'APPROVAL_REQUIRED',
            `Change "${changeId}" has a restricted checkpoint "${cp.checkpointId}" that requires developer reapproval.`,
            { path: `${changeDirRel}/checkpoint.json`, relatedIds: [changeId, cp.checkpointId] },
          );
        }
      }

      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      const digests = computeChangeDigests(changeDirAbs);
      const currentRevision = val.valid ? digests.revision : null;

      if (
        !currentRevision ||
        approval.revision !== requestedRevision ||
        currentRevision !== requestedRevision ||
        writer.owner.revision !== requestedRevision
      ) {
        throw new MissionSpecError(
          'REVISION_MISMATCH',
          `Revision mismatch for change "${changeId}": requested="${requestedRevision}", approved="${approval.revision}", plan="${currentRevision ?? digests.draftDigest}".`,
          { relatedIds: [changeId, taskId] },
        );
      }

      const tasksPath = path.join(changeDirAbs, 'tasks.json');
      const tasksFile = readJsonSync<TasksFile>('tasks', tasksPath, `${changeDirRel}/tasks.json`);
      const targetTask = tasksFile.tasks.find((t) => t.id === taskId);
      if (!targetTask) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Unknown task ID "${taskId}" in ${changeDirRel}/tasks.json.`,
          { path: `${changeDirRel}/tasks.json`, relatedIds: [changeId, taskId] },
        );
      }

      const progressPath = path.join(changeDirAbs, 'progress.json');
      const existingProgress: ProgressRecord = fs.existsSync(progressPath)
        ? readJsonSync<ProgressRecord>('progress', progressPath, `${changeDirRel}/progress.json`)
        : {
            schemaVersion: 1,
            changeId,
            revision: requestedRevision,
            tasks: {},
          };

      const progressTasks: Record<string, TaskProgressEntry> =
        existingProgress.revision === requestedRevision ? { ...existingProgress.tasks } : {};

      const existingEntry = progressTasks[taskId];
      const currentState: TaskProgressState = existingEntry?.state ?? 'pending';
      const targetState: TaskProgressState =
        action === 'start' || action === 'unblock'
          ? 'in_progress'
          : action === 'done'
            ? 'done'
            : 'blocked';

      // Idempotent retry check: if already in targetState for the same revision
      if (currentState === targetState && existingEntry) {
        // For unblock, only treat in_progress as idempotent retry if it isn't blocked/invalid
        const taskCursor = computeNextTaskCursor(tasksFile, progressTasks);
        return {
          changeId,
          revision: requestedRevision,
          taskId,
          state: existingEntry.state,
          updatedAt: existingEntry.updatedAt,
          taskCursor,
          ...(existingEntry.note ? { note: existingEntry.note } : {}),
        };
      }

      // Enforce state transition rules
      if (action === 'start') {
        if (currentState !== 'pending') {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot start task "${taskId}" because its current state is "${currentState}" (expected "pending").`,
            { relatedIds: [changeId, taskId] },
          );
        }

        const unfinishedDeps = targetTask.dependsOn.filter(
          (depId) => (progressTasks[depId]?.state ?? 'pending') !== 'done',
        );
        if (unfinishedDeps.length > 0) {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot start task "${taskId}" before its dependencies are done: ${unfinishedDeps.join(', ')}.`,
            { relatedIds: [changeId, taskId, ...unfinishedDeps] },
          );
        }

        const otherInProgress = tasksFile.tasks.find(
          (t) => t.id !== taskId && progressTasks[t.id]?.state === 'in_progress',
        );
        if (otherInProgress) {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot start task "${taskId}" while another task "${otherInProgress.id}" is already in_progress.`,
            { relatedIds: [changeId, taskId, otherInProgress.id] },
          );
        }
      } else if (action === 'done') {
        if (currentState !== 'in_progress') {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot mark task "${taskId}" as done because its current state is "${currentState}" (expected "in_progress").`,
            { relatedIds: [changeId, taskId] },
          );
        }
      } else if (action === 'block') {
        if (currentState !== 'in_progress') {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot block task "${taskId}" because its current state is "${currentState}" (expected "in_progress").`,
            { relatedIds: [changeId, taskId] },
          );
        }
      } else if (action === 'unblock') {
        if (currentState !== 'blocked') {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot unblock task "${taskId}" because its current state is "${currentState}" (expected "blocked").`,
            { relatedIds: [changeId, taskId] },
          );
        }
        const otherInProgress = tasksFile.tasks.find(
          (t) => t.id !== taskId && progressTasks[t.id]?.state === 'in_progress',
        );
        if (otherInProgress) {
          throw new MissionSpecError(
            'TASK_BLOCKED',
            `Cannot unblock task "${taskId}" to in_progress while another task "${otherInProgress.id}" is in_progress.`,
            { relatedIds: [changeId, taskId, otherInProgress.id] },
          );
        }
      }

      const updatedAt = new Date().toISOString();
      const nextEntry: TaskProgressEntry = {
        state: targetState,
        updatedAt,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
      progressTasks[taskId] = nextEntry;

      const nextProgressRecord: ProgressRecord = {
        schemaVersion: 1,
        changeId,
        revision: requestedRevision,
        ...(existingProgress.implementationStarted
          ? { implementationStarted: existingProgress.implementationStarted }
          : {}),
        tasks: progressTasks,
      };

      writeJsonAtomicSync('progress', progressPath, nextProgressRecord);
      const taskCursor = computeNextTaskCursor(tasksFile, progressTasks);

      return {
        changeId,
        revision: requestedRevision,
        taskId,
        state: targetState,
        updatedAt,
        taskCursor,
        ...(nextEntry.note ? { note: nextEntry.note } : {}),
      };
    },
  );
}
