import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { listTransactionJournals } from '../../core/journal.js';
import { withOrderedLocks } from '../../core/locks.js';
import {
  assertWriteCompatibility,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from '../../core/record-store.js';
import { resolveWorkspace } from '../../core/root-resolver.js';
import type { ChangeRecord, RequirementsFile, TasksFile } from '../../core/types.js';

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
}
