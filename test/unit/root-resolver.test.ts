import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MissionSpecError } from '../../src/cli/errors.js';
import { computeApplicationTreeDigest } from '../../src/core/git-observer.js';
import { resolveSafeWorktreePath, resolveWorkspace } from '../../src/core/root-resolver.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'missionspec-root-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return fs.realpathSync.native(dir);
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Git Worktree Root Resolver, Checkout Identity & Path Guard (P1-T2)', () => {
  it('rejects non-Git directories with NOT_INITIALIZED', async () => {
    const nonGit = makeTempDir();
    await expect(resolveWorkspace(nonGit)).rejects.toMatchObject({
      code: 'NOT_INITIALIZED',
      exitCode: 1,
    });
  });

  it('resolves worktreeRoot from nested directories without crossing the worktree boundary', async () => {
    const outerDir = makeTempDir();
    // Put a decoy .missionspec/config.json above the Git repo root
    fs.mkdirSync(path.join(outerDir, '.missionspec'), { recursive: true });
    fs.writeFileSync(
      path.join(outerDir, '.missionspec/config.json'),
      JSON.stringify({ schemaVersion: 1, repositoryFormatVersion: 1, hosts: ['copilot'] }),
    );

    const repoDir = path.join(outerDir, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });
    git(repoDir, ['init', '-b', 'main']);

    const nestedDir = path.join(repoDir, 'packages/app/src');
    fs.mkdirSync(nestedDir, { recursive: true });

    const wsUninit = await resolveWorkspace(nestedDir);
    expect(wsUninit.worktreeRoot).toBe(repoDir);
    expect(wsUninit.initialized).toBe(false);
    expect(wsUninit.sourceCheckout).toEqual({ kind: 'branch', ref: 'refs/heads/main' });

    // Now initialize at worktreeRoot and verify nested lookup finds it
    fs.mkdirSync(path.join(repoDir, '.missionspec'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, '.missionspec/config.json'),
      JSON.stringify({ schemaVersion: 1, repositoryFormatVersion: 1, hosts: ['copilot'] }),
    );

    const wsInit = await resolveWorkspace(nestedDir);
    expect(wsInit.initialized).toBe(true);
    expect(wsInit.missionSpecRoot).toBe(path.join(repoDir, '.missionspec'));
  });

  it('resolves distinct gitAdminDir for linked git worktrees and detects detached HEAD (A51)', async () => {
    const baseDir = makeTempDir();
    const mainRepo = path.join(baseDir, 'main-repo');
    const linkedWt = path.join(baseDir, 'linked-wt');
    fs.mkdirSync(mainRepo, { recursive: true });

    git(mainRepo, ['init', '-b', 'main']);
    git(mainRepo, ['config', 'user.email', 'test@example.com']);
    git(mainRepo, ['config', 'user.name', 'Tester']);
    fs.writeFileSync(path.join(mainRepo, 'app.txt'), 'hello\n');
    git(mainRepo, ['add', 'app.txt']);
    git(mainRepo, ['commit', '-m', 'init']);
    const headOid = git(mainRepo, ['rev-parse', 'HEAD']);

    git(mainRepo, ['worktree', 'add', '--detach', linkedWt, headOid]);

    const wsMain = await resolveWorkspace(mainRepo);
    const wsLinked = await resolveWorkspace(linkedWt);

    expect(wsMain.worktreeRoot).toBe(mainRepo);
    expect(wsLinked.worktreeRoot).toBe(linkedWt);
    expect(wsMain.gitAdminDir).not.toBe(wsLinked.gitAdminDir);
    expect(wsMain.sourceCheckout).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
    expect(wsLinked.sourceCheckout).toEqual({ kind: 'detached', oid: headOid.toLowerCase() });
  });

  it('excludes .missionspec/ metadata commits from application treeDigest (GF4 foundation)', async () => {
    const repoDir = makeTempDir();
    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['config', 'user.email', 'test@example.com']);
    git(repoDir, ['config', 'user.name', 'Tester']);
    fs.writeFileSync(path.join(repoDir, 'src.txt'), 'v1\n');
    git(repoDir, ['add', 'src.txt']);
    git(repoDir, ['commit', '-m', 'initial app']);

    const digest1 = await computeApplicationTreeDigest(repoDir);

    fs.mkdirSync(path.join(repoDir, '.missionspec'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.missionspec/config.json'), '{}\n');
    git(repoDir, ['add', '.missionspec/config.json']);
    git(repoDir, ['commit', '-m', 'metadata only']);

    const digest2 = await computeApplicationTreeDigest(repoDir);
    expect(digest2).toBe(digest1);

    fs.writeFileSync(path.join(repoDir, 'src.txt'), 'v2\n');
    git(repoDir, ['add', 'src.txt']);
    git(repoDir, ['commit', '-m', 'app change']);

    const digest3 = await computeApplicationTreeDigest(repoDir);
    expect(digest3).not.toBe(digest1);
  });

  it('rejects path traversal, backslashes, absolute paths, outside prefixes, and symlink escapes', () => {
    const baseDir = makeTempDir();
    const repoDir = path.join(baseDir, 'repo');
    const outsideDir = path.join(baseDir, 'outside');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret');

    expect(
      resolveSafeWorktreePath(
        repoDir,
        '.missionspec/changes/repeat-init/change.json',
        '.missionspec/changes',
      ),
    ).toBe(path.join(repoDir, '.missionspec/changes/repeat-init/change.json'));

    for (const bad of [
      '../outside/secret.txt',
      '.missionspec/../../outside/secret.txt',
      '/etc/passwd',
      'C:/Windows/System32',
      'foo\\bar.json',
      'foo//bar.json',
      './foo.json',
    ]) {
      expect(() => resolveSafeWorktreePath(repoDir, bad)).toThrowError(MissionSpecError);
    }

    // Disallowed directory prefix
    expect(() =>
      resolveSafeWorktreePath(repoDir, '.missionspec/specs/auth.json', '.missionspec/changes'),
    ).toThrowError(MissionSpecError);

    // Symlink escape pointing outside worktree
    const linkPath = path.join(repoDir, 'escape-link');
    fs.symlinkSync(outsideDir, linkPath);
    expect(() => resolveSafeWorktreePath(repoDir, 'escape-link/secret.txt')).toThrowError(
      MissionSpecError,
    );
  });
});
