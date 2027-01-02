import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import { resolveGitWorktreeDirs, resolveSourceCheckout } from './git-observer.js';
import { parseStrictJson } from './json-strict.js';
import type { CheckoutIdentity } from './types.js';

export interface ResolvedWorkspace {
  worktreeRoot: string;
  gitAdminDir: string;
  missionSpecGitDir: string;
  missionSpecRoot: string;
  configPath: string;
  initialized: boolean;
  sourceWorktreeId: string | null;
  sourceCheckout: CheckoutIdentity;
  resolveSafeRelativePath: (relPosixPath: string, allowedPrefix?: string) => string;
}

/**
 * Validates that `relPosixPath` is a worktree-relative POSIX path with no traversal,
 * drive letters, NUL bytes, or symlink escape outside `worktreeRoot`.
 * Returns the resolved absolute filesystem path.
 */
export function resolveSafeWorktreePath(
  worktreeRoot: string,
  relPosixPath: string,
  allowedPrefix?: string,
  options?: { observeSymlink?: boolean },
): string {
  const realRoot = fs.realpathSync.native(worktreeRoot);

  if (
    !relPosixPath ||
    relPosixPath.includes('\0') ||
    relPosixPath.includes('\\') ||
    relPosixPath.startsWith('/') ||
    /^[a-zA-Z]:/.test(relPosixPath)
  ) {
    throw new MissionSpecError(
      'INVALID_PATH',
      `Path "${relPosixPath}" must be a relative POSIX path inside the worktree.`,
      { path: relPosixPath },
    );
  }

  const segments = relPosixPath.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new MissionSpecError(
        'INVALID_PATH',
        `Path "${relPosixPath}" contains invalid segment "${seg}".`,
        { path: relPosixPath },
      );
    }
  }

  const normalizedPosix = segments.join('/');
  if (allowedPrefix) {
    const cleanPrefix = allowedPrefix.replace(/\/+$/, '');
    if (
      normalizedPosix !== cleanPrefix &&
      !normalizedPosix.startsWith(`${cleanPrefix}/`)
    ) {
      throw new MissionSpecError(
        'INVALID_PATH',
        `Path "${relPosixPath}" is outside allowed directory "${cleanPrefix}/".`,
        { path: relPosixPath },
      );
    }
  }

  const candidateAbs = path.resolve(realRoot, ...segments);
  const relFromRoot = path.relative(realRoot, candidateAbs);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new MissionSpecError(
      'INVALID_PATH',
      `Path "${relPosixPath}" escapes the Git worktree root.`,
      { path: relPosixPath },
    );
  }

  // Check every existing ancestor and target for symlink escape outside realRoot
  let current = realRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    if (options?.observeSymlink) {
      let stat: fs.Stats;
      try { stat = fs.lstatSync(current); }
      catch (err: unknown) { if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return candidateAbs; throw err; }
      if (stat.isSymbolicLink() || (!stat.isDirectory() && current !== candidateAbs)) return candidateAbs;
      continue;
    }
    if (fs.existsSync(current)) {
      const realCurrent = fs.realpathSync.native(current);
      const relReal = path.relative(realRoot, realCurrent);
      if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
        throw new MissionSpecError(
          'INVALID_PATH',
          `Symlink at "${relPosixPath}" escapes the Git worktree root.`,
          { path: relPosixPath },
        );
      }
    }
  }

  return candidateAbs;
}

export function resolveWorktreeObservationPath(worktreeRoot: string, relPosixPath: string): string | null {
  const parts = relPosixPath.split('/'), options = { observeSymlink: true };
  const abs = resolveSafeWorktreePath(worktreeRoot, relPosixPath, undefined, options);
  for (let i = 1; i < parts.length; i++) {
    const parent = resolveSafeWorktreePath(worktreeRoot, parts.slice(0, i).join('/'), undefined, options);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(parent); }
    catch (err: unknown) { if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return abs; if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOTDIR') return null; throw err; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  }
  return abs;
}

/**
 * Walks upward from `startCwd` toward `worktreeRoot` (never crossing `worktreeRoot`)
 * to locate the nearest `.missionspec/config.json`. Falls back to `<worktreeRoot>/.missionspec`.
 */
function findNearestMissionSpecRoot(startCwd: string, worktreeRoot: string): {
  missionSpecRoot: string;
  configPath: string;
  initialized: boolean;
} {
  let current = fs.existsSync(startCwd) ? fs.realpathSync.native(startCwd) : path.resolve(startCwd);
  const relToRoot = path.relative(worktreeRoot, current);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    current = worktreeRoot;
  }

  while (true) {
    const candidateRoot = path.join(current, '.missionspec');
    const candidateConfig = path.join(candidateRoot, 'config.json');
    if (fs.existsSync(candidateConfig)) {
      return {
        missionSpecRoot: candidateRoot,
        configPath: candidateConfig,
        initialized: true,
      };
    }
    if (current === worktreeRoot) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  const defaultRoot = path.join(worktreeRoot, '.missionspec');
  return {
    missionSpecRoot: defaultRoot,
    configPath: path.join(defaultRoot, 'config.json'),
    initialized: false,
  };
}

export function readWorktreeIdFromGitDir(missionSpecGitDir: string): string | null {
  const idFile = path.join(missionSpecGitDir, 'worktree-id.json');
  if (!fs.existsSync(idFile)) {
    return null;
  }
  const raw = fs.readFileSync(idFile, 'utf8');
  const parsed = parseStrictJson<{ schemaVersion?: number; sourceWorktreeId?: string }>(
    raw,
    idFile,
  );
  if (
    parsed.schemaVersion !== 1 ||
    typeof parsed.sourceWorktreeId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      parsed.sourceWorktreeId,
    )
  ) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Corrupted worktree identity record in Git administrative directory.',
      { path: idFile },
    );
  }
  return parsed.sourceWorktreeId.toLowerCase();
}

export async function resolveWorkspace(startCwd: string): Promise<ResolvedWorkspace> {
  const { worktreeRoot, gitAdminDir } = await resolveGitWorktreeDirs(startCwd);
  const missionSpecGitDir = path.join(gitAdminDir, 'missionspec');
  const { missionSpecRoot, configPath, initialized } = findNearestMissionSpecRoot(
    startCwd,
    worktreeRoot,
  );
  const sourceCheckout = await resolveSourceCheckout(worktreeRoot);
  const sourceWorktreeId = readWorktreeIdFromGitDir(missionSpecGitDir);

  return {
    worktreeRoot,
    gitAdminDir,
    missionSpecGitDir,
    missionSpecRoot,
    configPath,
    initialized,
    sourceWorktreeId,
    sourceCheckout,
    resolveSafeRelativePath: (relPosixPath: string, allowedPrefix?: string) =>
      resolveSafeWorktreePath(worktreeRoot, relPosixPath, allowedPrefix),
  };
}
