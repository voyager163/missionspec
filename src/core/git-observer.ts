import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { promisify } from 'node:util';
import { MissionSpecError } from '../cli/errors.js';
import type { CheckoutIdentity } from './types.js';

const execFileAsync = promisify(execFile);

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runGit(
  cwd: string,
  args: readonly string[],
  options?: { allowFailure?: boolean },
): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string };
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    if (options?.allowFailure) {
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? '',
        exitCode,
      };
    }
    throw new MissionSpecError(
      'OPERATION_FAILED',
      `Git command "git ${args.join(' ')}" failed: ${(e.stderr ?? String(err)).trim()}`,
    );
  }
}

export async function resolveGitWorktreeDirs(
  startCwd: string,
): Promise<{ worktreeRoot: string; gitAdminDir: string }> {
  const res = await runGit(
    startCwd,
    ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir'],
    { allowFailure: true },
  );
  if (res.exitCode !== 0) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'Current directory is not inside a Git worktree. MissionSpec v1 requires Git.',
    );
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2 || !lines[0] || !lines[1]) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'Unable to resolve Git worktree root and administrative directory.',
    );
  }
  const worktreeRoot = fs.realpathSync.native(lines[0]);
  const gitAdminDir = fs.realpathSync.native(lines[1]);
  return { worktreeRoot, gitAdminDir };
}

export async function resolveSourceCheckout(worktreeRoot: string): Promise<CheckoutIdentity> {
  const symRef = await runGit(worktreeRoot, ['symbolic-ref', '-q', 'HEAD'], {
    allowFailure: true,
  });
  const ref = symRef.stdout.trim();
  if (symRef.exitCode === 0 && ref.startsWith('refs/heads/')) {
    return { kind: 'branch', ref };
  }

  const headOid = await runGit(worktreeRoot, ['rev-parse', '--verify', 'HEAD'], {
    allowFailure: true,
  });
  const oid = headOid.stdout.trim();
  if (headOid.exitCode === 0 && /^[0-9a-f]{40}$/i.test(oid)) {
    return { kind: 'detached', oid: oid.toLowerCase() };
  }

  // Fallback for unusual unborn ref
  return { kind: 'branch', ref: ref || 'refs/heads/main' };
}

export async function resolveHeadSha(worktreeRoot: string): Promise<string | null> {
  const res = await runGit(worktreeRoot, ['rev-parse', '--verify', 'HEAD'], {
    allowFailure: true,
  });
  const oid = res.stdout.trim();
  if (res.exitCode === 0 && /^[0-9a-f]{40}$/i.test(oid)) {
    return oid.toLowerCase();
  }
  return null;
}

export async function resolveGitUserName(worktreeRoot: string): Promise<string> {
  const res = await runGit(worktreeRoot, ['config', '--get', 'user.name'], {
    allowFailure: true,
  });
  const name = res.stdout.trim();
  return name || 'developer';
}

/**
 * Computes the SHA-256 tree digest of HEAD excluding `.missionspec/**` using NUL-delimited
 * `git ls-tree -r -z HEAD` output.
 */
export async function computeApplicationTreeDigest(worktreeRoot: string): Promise<string> {
  const head = await resolveHeadSha(worktreeRoot);
  if (!head) {
    return crypto.createHash('sha256').update('unborn-tree\n', 'utf8').digest('hex');
  }
  const res = await runGit(worktreeRoot, ['ls-tree', '-r', '-z', 'HEAD']);
  const records = res.stdout.split('\0').filter(Boolean);
  const filtered: Array<{ path: string; mode: string; oid: string }> = [];

  for (const rec of records) {
    const tabIdx = rec.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = rec.slice(0, tabIdx);
    const entryPath = rec.slice(tabIdx + 1);
    if (entryPath === '.missionspec' || entryPath.startsWith('.missionspec/')) {
      continue;
    }
    const parts = meta.split(/\s+/);
    const mode = parts[0] ?? '';
    const oid = parts[2] ?? '';
    filtered.push({ path: entryPath, mode, oid });
  }

  filtered.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hash = crypto.createHash('sha256');
  for (const item of filtered) {
    hash.update(`${item.mode} ${item.oid}\t${item.path}\0`, 'utf8');
  }
  return hash.digest('hex');
}
