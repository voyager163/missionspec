import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { MissionSpecError } from '../cli/errors.js';
import type { ResolvedWorkspace } from './root-resolver.js';
import {
  type SchemaName,
  checkFormatVersionCompatibility,
  parseAndValidateJson,
  validateParsedRecord,
} from './schemas.js';
import { parseStrictJson } from './json-strict.js';

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function sha256File(absPath: string): string {
  const buf = fs.readFileSync(absPath);
  return sha256Hex(buf);
}

/**
 * Atomically writes UTF-8 text to `absPath` using a sibling temp file in the same directory,
 * `fsyncSync`, and `renameSync`. Throws `WORKTREE_PERMISSION_DENIED` (exit 4) on permission error.
 */
export function writeTextAtomicSync(absPath: string, content: string): string {
  const dir = path.dirname(absPath);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new MissionSpecError(
        'WORKTREE_PERMISSION_DENIED',
        `Permission denied creating directory "${dir}": ${(err as Error).message}`,
        { path: dir },
      );
    }
    throw err;
  }

  const tmpName = `.tmp-${process.pid}-${crypto.randomUUID()}`;
  const tmpPath = path.join(dir, tmpName);

  try {
    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      0o644,
    );
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, absPath);
    try {
      const dirFd = fs.openSync(dir, fs.constants.O_RDONLY);
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is not supported on all filesystems/Windows; ignore safely
    }
    return sha256Hex(Buffer.from(content, 'utf8'));
  } catch (err: unknown) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup error
    }
    const code = (err as { code?: string }).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new MissionSpecError(
        'WORKTREE_PERMISSION_DENIED',
        `Permission denied writing "${absPath}": ${(err as Error).message}`,
        { path: absPath },
      );
    }
    throw err;
  }
}

export function writeJsonAtomicSync<T>(
  schemaName: SchemaName,
  absPath: string,
  data: T,
): string {
  validateParsedRecord(schemaName, data, absPath);
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  return writeTextAtomicSync(absPath, serialized);
}

export function readJsonSync<T>(
  schemaName: SchemaName,
  absPath: string,
  displayPath?: string,
): T {
  const raw = fs.readFileSync(absPath, 'utf8');
  return parseAndValidateJson<T>(schemaName, raw, displayPath ?? absPath);
}

/**
 * Verifies format compatibility (A26) before any mutating command runs:
 * Checks `.missionspec/config.json` (if present), `<git-dir>/missionspec/init.json`,
 * and any pending `<git-dir>/missionspec/journals/*.json`.
 */
export function assertWriteCompatibility(workspace: ResolvedWorkspace): void {
  if (fs.existsSync(workspace.configPath)) {
    const raw = fs.readFileSync(workspace.configPath, 'utf8');
    const parsed = parseStrictJson(raw, '.missionspec/config.json');
    checkFormatVersionCompatibility('config', parsed, '.missionspec/config.json');
  }

  const initJournalPath = path.join(workspace.missionSpecGitDir, 'init.json');
  if (fs.existsSync(initJournalPath)) {
    const raw = fs.readFileSync(initJournalPath, 'utf8');
    const parsed = parseStrictJson(raw, initJournalPath);
    checkFormatVersionCompatibility('init-journal', parsed, initJournalPath);
  }

  const journalsDir = path.join(workspace.missionSpecGitDir, 'journals');
  if (fs.existsSync(journalsDir)) {
    const files = fs.readdirSync(journalsDir).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const fullPath = path.join(journalsDir, file);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = parseStrictJson(raw, fullPath);
      checkFormatVersionCompatibility('transaction-journal', parsed, fullPath);
    }
  }
}
