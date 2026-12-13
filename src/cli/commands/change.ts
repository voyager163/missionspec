import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { computeChangeDigests } from '../../core/digest.js';
import { listTransactionJournals } from '../../core/journal.js';
import { parseStrictJson } from '../../core/json-strict.js';
import { withOrderedLocks } from '../../core/locks.js';
import { validateChangeDirectory } from '../../core/planner.js';
import {
  assertWriteCompatibility,
  sha256File,
  sha256Hex,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from '../../core/record-store.js';
import { resolveWorkspace } from '../../core/root-resolver.js';
import { validateParsedRecord } from '../../core/schemas.js';
import type {
  ChangeRecord,
  RequirementsFile,
  TasksFile,
  ValidationFinding,
} from '../../core/types.js';

export interface ChangeNewOptions {
  cwd: string;
  id: string;
  title: string;
}

export interface ChangeNewResultData {
  changeId: string;
  title: string;
  createdAt: string;
  path: string;
}

export async function executeChangeNew(options: ChangeNewOptions): Promise<ChangeNewResultData> {
  const changeId = options.id.trim();
  const title = options.title.trim();

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(changeId)) {
    throw new MissionSpecError(
      'INVALID_PATH',
      `Invalid change ID "${changeId}". Change IDs must be lowercase kebab-case slugs.`,
    );
  }
  if (!title) {
    throw new MissionSpecError('USAGE_ERROR', 'Change --title must be a non-empty string.');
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
    [{ kind: 'archive' }, { kind: 'writer' }, { kind: 'change', targetId: changeId }],
    async () => {
      assertWriteCompatibility(ws);

      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.some((j) => j.operation === 'archive' && j.changeId === changeId)) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Change "${changeId}" has an unfinished Archive transaction.`,
        );
      }

      const relDir = `.missionspec/changes/${changeId}`;
      const absChangeDir = ws.resolveSafeRelativePath(relDir, '.missionspec/changes');
      const absArchiveDir = ws.resolveSafeRelativePath(
        `.missionspec/archive/${changeId}`,
        '.missionspec/archive',
      );

      if (fs.existsSync(absChangeDir) || fs.existsSync(absArchiveDir)) {
        throw new MissionSpecError(
          'CHANGE_ALREADY_EXISTS',
          `Change ID "${changeId}" already exists in active changes or archive.`,
          {
            path: fs.existsSync(absChangeDir)
              ? `.missionspec/changes/${changeId}`
              : `.missionspec/archive/${changeId}`,
          },
        );
      }

      const changesParentDir = path.join(ws.missionSpecRoot, 'changes');
      fs.mkdirSync(changesParentDir, { recursive: true });

      const tmpDirName = `.tmp-${process.pid}-${crypto.randomUUID()}`;
      const tmpDirAbs = path.join(changesParentDir, tmpDirName);
      fs.mkdirSync(tmpDirAbs, { recursive: true });

      const createdAt = new Date().toISOString();
      const changeRecord: ChangeRecord = {
        schemaVersion: 1,
        id: changeId,
        title,
        createdAt,
      };
      const reqsRecord: RequirementsFile = {
        schemaVersion: 1,
        edits: [],
      };
      const tasksRecord: TasksFile = {
        schemaVersion: 1,
        tasks: [],
        checks: [],
      };
      const proposalContent = [
        `# ${title}`,
        '',
        '## First Developer Outcome',
        '',
        'State the primary observable developer or user outcome and why it comes first.',
        '',
        '## Scope & Exclusions',
        '',
        '- In scope:',
        '- Out of scope:',
        '',
        '## Worked Examples & Security Rules',
        '',
        '- Attach concrete initial-state / action / expected-result examples to ambiguous criteria.',
        '',
      ].join('\n');

      try {
        writeJsonAtomicSync('change', path.join(tmpDirAbs, 'change.json'), changeRecord);
        writeTextAtomicSync(path.join(tmpDirAbs, 'proposal.md'), proposalContent);
        writeJsonAtomicSync(
          'requirements',
          path.join(tmpDirAbs, 'requirements.json'),
          reqsRecord,
        );
        writeJsonAtomicSync('tasks', path.join(tmpDirAbs, 'tasks.json'), tasksRecord);

        if (fs.existsSync(absChangeDir) || fs.existsSync(absArchiveDir)) {
          throw new MissionSpecError(
            'CHANGE_ALREADY_EXISTS',
            `Change ID "${changeId}" already exists in active changes or archive.`,
            { path: relDir },
          );
        }
        fs.renameSync(tmpDirAbs, absChangeDir);
      } catch (err) {
        fs.rmSync(tmpDirAbs, { recursive: true, force: true });
        throw err;
      }

      return {
        changeId,
        title,
        createdAt,
        path: relDir,
      };
    },
  );
}

export interface ChangeWritePayload {
  proposal?: string;
  design?: string | null;
  discovery?: string;
  requirements?: RequirementsFile;
  tasks?: TasksFile;
}

export interface ChangeWriteOptions {
  cwd: string;
  id: string;
  expectedRevision?: string;
  payload: ChangeWritePayload;
}

export interface ChangeWriteResultData {
  changeId: string;
  updatedFiles: string[];
  revision: string | null;
  draftDigest: string;
  valid: boolean;
  findings: ValidationFinding[];
}

function assertNotSymlink(absPath: string, relPath: string): void {
  if (fs.existsSync(absPath)) {
    const stat = fs.lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      throw new MissionSpecError(
        'INVALID_PATH',
        `Refusing to write through symbolic link at "${relPath}".`,
        { path: relPath },
      );
    }
  }
}

export async function executeChangeWrite(
  options: ChangeWriteOptions,
): Promise<ChangeWriteResultData> {
  const changeId = options.id.trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(changeId)) {
    throw new MissionSpecError(
      'INVALID_PATH',
      `Invalid change ID "${changeId}". Change IDs must be lowercase kebab-case slugs.`,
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

  const txId = crypto.randomUUID();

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

      const pendingJournals = listTransactionJournals(ws.missionSpecGitDir);
      if (pendingJournals.length > 0) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Pending transaction "${pendingJournals[0]!.transactionId}" must be recovered before editing change "${changeId}".`,
          { relatedIds: [changeId, pendingJournals[0]!.transactionId] },
        );
      }

      if (!ws.sourceWorktreeId) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          'Missing worktree identity in Git administrative directory.',
        );
      }

      const relDir = `.missionspec/changes/${changeId}`;
      const absChangeDir = ws.resolveSafeRelativePath(relDir, '.missionspec/changes');
      if (!fs.existsSync(absChangeDir)) {
        throw new MissionSpecError(
          'CHANGE_NOT_FOUND',
          `Change "${changeId}" does not exist at ${relDir}.`,
          { path: relDir, relatedIds: [changeId] },
        );
      }
      assertNotSymlink(absChangeDir, relDir);

      // Verify none of the existing plan manifest files are symlinks before hashing
      for (const manifestFile of [
        'change.json',
        'design.md',
        'proposal.md',
        'requirements.json',
        'tasks.json',
        'discovery.md',
      ]) {
        const mRel = `${relDir}/${manifestFile}`;
        const mAbs = path.join(absChangeDir, manifestFile);
        assertNotSymlink(mAbs, mRel);
        if (fs.existsSync(mAbs)) {
          ws.resolveSafeRelativePath(mRel, relDir);
        }
      }

      const beforeDigests = computeChangeDigests(absChangeDir);
      if (options.expectedRevision) {
        const expected = options.expectedRevision.trim();
        if (beforeDigests.revision !== expected && beforeDigests.draftDigest !== expected) {
          throw new MissionSpecError(
            'REVISION_MISMATCH',
            `Expected revision/draftDigest "${expected}", but current change is at "${beforeDigests.revision ?? beforeDigests.draftDigest}".`,
            { path: relDir, relatedIds: [changeId] },
          );
        }
      }

      // Pre-validate JSON payloads before staging or writing anything
      if (options.payload.requirements !== undefined) {
        validateParsedRecord(
          'requirements',
          structuredClone(options.payload.requirements),
          `${relDir}/requirements.json`,
        );
      }
      if (options.payload.tasks !== undefined) {
        validateParsedRecord(
          'tasks',
          structuredClone(options.payload.tasks),
          `${relDir}/tasks.json`,
        );
      }

      const stagingDir = path.join(ws.missionSpecGitDir, 'staging', txId);
      fs.mkdirSync(stagingDir, { recursive: true });

      const plannedWrites: Array<{
        relPath: string;
        absPath: string;
        priorHash: string | null;
        nextHash: string | null;
        stagingPath: string | null;
        backupPath: string | null;
        content: string | null;
      }> = [];

      const stageCandidate = (fileName: string, content: string | null | undefined) => {
        if (content === undefined) return;
        const relPath = `${relDir}/${fileName}`;
        const absPath = ws.resolveSafeRelativePath(relPath, relDir);
        assertNotSymlink(absPath, relPath);
        const exists = fs.existsSync(absPath);
        const priorHash = exists ? sha256File(absPath) : null;
        const backupPath = exists ? path.join(stagingDir, `backup-${fileName}`) : null;
        if (exists && backupPath) {
          fs.copyFileSync(absPath, backupPath);
        }

        if (content === null) {
          plannedWrites.push({
            relPath,
            absPath,
            priorHash,
            nextHash: null,
            stagingPath: null,
            backupPath,
            content: null,
          });
        } else {
          const normalized = content.replace(/\r\n/g, '\n');
          const nextHash = sha256Hex(Buffer.from(normalized, 'utf8'));
          const stagingPath = path.join(stagingDir, `next-${fileName}`);
          writeTextAtomicSync(stagingPath, normalized);
          plannedWrites.push({
            relPath,
            absPath,
            priorHash,
            nextHash,
            stagingPath,
            backupPath,
            content: normalized,
          });
        }
      };

      stageCandidate('proposal.md', options.payload.proposal);
      stageCandidate('design.md', options.payload.design);
      stageCandidate('discovery.md', options.payload.discovery);

      if (options.payload.requirements !== undefined) {
        stageCandidate(
          'requirements.json',
          `${JSON.stringify(options.payload.requirements, null, 2)}\n`,
        );
      }
      if (options.payload.tasks !== undefined) {
        stageCandidate('tasks.json', `${JSON.stringify(options.payload.tasks, null, 2)}\n`);
      }

      const planWritesDir = path.join(ws.missionSpecGitDir, 'plan-writes');
      fs.mkdirSync(planWritesDir, { recursive: true });
      const planWriteJournalPath = path.join(planWritesDir, `${changeId}.json`);

      // If an interrupted plan-write journal exists from a prior crash, restore its backups before proceeding
      if (fs.existsSync(planWriteJournalPath)) {
        try {
          const prev = parseStrictJson<{
            entries?: Array<{
              path: string;
              absPath: string;
              priorHash: string | null;
              backupPath: string | null;
            }>;
            stagingDir?: string;
          }>(fs.readFileSync(planWriteJournalPath, 'utf8'), planWriteJournalPath);
          for (const e of prev.entries ?? []) {
            const targetAbs = ws.resolveSafeRelativePath(e.path, relDir);
            if (e.priorHash === null) {
              if (fs.existsSync(targetAbs)) fs.unlinkSync(targetAbs);
            } else if (e.backupPath && fs.existsSync(e.backupPath)) {
              const bContent = fs.readFileSync(e.backupPath, 'utf8');
              if (sha256Hex(Buffer.from(bContent, 'utf8')) === e.priorHash) {
                writeTextAtomicSync(targetAbs, bContent);
              }
            }
          }
          if (prev.stagingDir && fs.existsSync(prev.stagingDir)) {
            fs.rmSync(prev.stagingDir, { recursive: true, force: true });
          }
          fs.unlinkSync(planWriteJournalPath);
        } catch {
          throw new MissionSpecError(
            'RECOVERY_REQUIRED',
            `Interrupted plan-write journal at "${planWriteJournalPath}" could not be automatically rolled back.`,
            { path: planWriteJournalPath, relatedIds: [changeId] },
          );
        }
      }

      if (plannedWrites.length > 0) {
        const entries = plannedWrites.map((w) => ({
          path: w.relPath,
          absPath: w.absPath,
          priorHash: w.priorHash,
          nextHash: w.nextHash,
          stagingPath: w.stagingPath,
          backupPath: w.backupPath,
        }));
        writeTextAtomicSync(
          planWriteJournalPath,
          `${JSON.stringify({ schemaVersion: 1, transactionId: txId, changeId, stagingDir, entries }, null, 2)}\n`,
        );
      }

      try {
        for (const w of plannedWrites) {
          assertNotSymlink(w.absPath, w.relPath);
          if (w.content === null) {
            if (fs.existsSync(w.absPath)) {
              fs.unlinkSync(w.absPath);
            }
          } else {
            const writtenHash = writeTextAtomicSync(w.absPath, w.content);
            if (writtenHash !== w.nextHash || sha256File(w.absPath) !== w.nextHash) {
              throw new MissionSpecError(
                'OPERATION_FAILED',
                `Post-write hash verification failed for "${w.relPath}".`,
                { path: w.relPath },
              );
            }
          }
        }
      } catch (err) {
        let rollbackVerified = true;
        for (const w of plannedWrites) {
          try {
            if (w.priorHash === null) {
              if (fs.existsSync(w.absPath)) {
                fs.unlinkSync(w.absPath);
              }
            } else if (w.backupPath && fs.existsSync(w.backupPath)) {
              const backupBytes = fs.readFileSync(w.backupPath, 'utf8');
              writeTextAtomicSync(w.absPath, backupBytes);
              if (sha256File(w.absPath) !== w.priorHash) {
                rollbackVerified = false;
              }
            } else {
              rollbackVerified = false;
            }
          } catch {
            rollbackVerified = false;
          }
        }
        if (rollbackVerified && plannedWrites.length > 0) {
          if (fs.existsSync(planWriteJournalPath)) fs.unlinkSync(planWriteJournalPath);
          fs.rmSync(stagingDir, { recursive: true, force: true });
        }
        throw err;
      }

      if (plannedWrites.length > 0 && fs.existsSync(planWriteJournalPath)) {
        fs.unlinkSync(planWriteJournalPath);
      }
      fs.rmSync(stagingDir, { recursive: true, force: true });

      const val = validateChangeDirectory(ws.missionSpecRoot, changeId);
      return {
        changeId,
        updatedFiles: plannedWrites.map((w) => w.relPath),
        revision: val.revision,
        draftDigest: val.draftDigest,
        valid: val.valid,
        findings: val.findings,
      };
    },
  );
}

export function registerChangeCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'change')) {
    return;
  }
  const changeCmd = program
    .command('change')
    .description('Create and manage named specification changes');

  changeCmd
    .command('new')
    .description('Create a new named change scaffold under .missionspec/changes/<id>/')
    .argument('<id>', 'Lowercase kebab-case change identifier')
    .requiredOption('--title <text>', 'Human-readable change title')
    .action(async (id: string, opts: { title: string }) => {
      const ctx = getContext();
      const result = await executeChangeNew({
        cwd: ctx.cwd,
        id,
        title: opts.title,
      });

      ctx.setResult({
        command: 'change new',
        data: result,
        humanText: `Created change "${result.changeId}" at ${result.path}`,
      });
    });

  changeCmd
    .command('write')
    .description(
      'Transactionally write path-contained plan or discovery artifacts from stdin JSON under ordered locks',
    )
    .argument('<id>', 'Lowercase kebab-case change identifier')
    .option('--expected-revision <digest>', 'Optional expected starting revision or draftDigest')
    .action(async (id: string, opts: { expectedRevision?: string }) => {
      const ctx = getContext();
      const rawStdin =
        ctx.stdin !== undefined
          ? ctx.stdin
          : (() => {
              try {
                return fs.readFileSync(0, 'utf8');
              } catch {
                return '';
              }
            })();
      if (!rawStdin.trim()) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'JSON payload on stdin is required for "missionspec change write <id>".',
        );
      }
      const payload = parseStrictJson<ChangeWritePayload>(rawStdin, 'stdin');
      const result = await executeChangeWrite({
        cwd: ctx.cwd,
        id,
        expectedRevision: opts.expectedRevision,
        payload,
      });

      ctx.setResult({
        command: 'change write',
        data: result,
        humanText: `Updated ${result.updatedFiles.length} artifact(s) for change "${result.changeId}" (revision: ${result.revision ?? result.draftDigest}).`,
      });
    });
}
