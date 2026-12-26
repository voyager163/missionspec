import { execFileSync } from 'node:child_process';
import fsDefault from 'node:fs';
import * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveGitWorktreeDirs, resolveHeadSha, resolveSourceCheckout } from '../../src/core/git-observer.js';
import { resolveWorkspace } from '../../src/core/root-resolver.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-git-discovery-')));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initRepo(root: string, options: string[] = []): void {
  fs.mkdirSync(root, { recursive: true });
  git(root, ['init', '-b', 'main', ...options]);
  git(root, ['config', 'user.name', 'Tester']);
  git(root, ['config', 'user.email', 'test@example.com']);
}

function commit(root: string): string {
  git(root, ['commit', '--allow-empty', '-m', 'initial']);
  return git(root, ['rev-parse', 'HEAD']);
}

function gitAdminDir(root: string): string {
  return fs.realpathSync.native(git(root, ['rev-parse', '--path-format=absolute', '--git-dir']));
}

function writeGitMarker(root: string): void {
  const admin = path.join(root, '.git');
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(admin, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
  fs.writeFileSync(path.join(admin, 'HEAD'), 'ref: refs/heads/main\n');
}

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('Git worktree discovery', () => {
  it('accepts a standalone unborn branch from nested directories without creating refs', async () => {
    const repo = makeTempDir();
    initRepo(repo);
    const nested = path.join(repo, 'packages', 'app');
    fs.mkdirSync(nested, { recursive: true });

    await expect(resolveGitWorktreeDirs(nested)).resolves.toEqual({ worktreeRoot: repo, gitAdminDir: path.join(repo, '.git') });
    await expect(resolveWorkspace(nested)).resolves.toMatchObject({
      worktreeRoot: repo,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
    });
    await expect(resolveHeadSha(nested)).resolves.toBeNull();
    expect(fs.existsSync(path.join(repo, '.git', 'refs', 'heads', 'main'))).toBe(false);
  });

  it('accepts standalone and nested repositories without local config like Git', async () => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    initRepo(nested);
    for (const repo of [outer, nested]) {
      fs.unlinkSync(path.join(repo, '.git', 'config'));
      expect(path.resolve(git(repo, ['rev-parse', '--show-toplevel']))).toBe(path.resolve(repo));
      await expect(resolveGitWorktreeDirs(repo)).resolves.toEqual({ worktreeRoot: repo, gitAdminDir: path.join(repo, '.git') });
      await expect(resolveSourceCheckout(repo)).resolves.toEqual({ kind: 'branch', ref: 'refs/heads/main' });
    }
  });

  it('bounds enclosing repository resolution for nested registered submodules', async () => {
    let outer = makeTempDir();
    initRepo(outer);
    commit(outer);
    for (let depth = 0; depth < 3; depth++) {
      const parent = makeTempDir();
      initRepo(parent);
      git(parent, ['-c', 'protocol.file.allow=always', 'submodule', 'add', outer, 'vendor/sub']);
      git(parent, ['commit', '-m', `level ${depth}`]);
      outer = parent;
    }
    git(outer, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive']);
    let deep = outer;
    for (let depth = 0; depth < 3; depth++) deep = path.join(deep, 'vendor', 'sub');
    const marker = path.join(outer, '.git'), real = fsDefault.lstatSync;
    let resolutions = 0;
    const spy = vi.spyOn(fsDefault, 'lstatSync').mockImplementation((...args) => {
      if (typeof args[0] === 'string' && path.resolve(args[0]) === marker && (new Error().stack ?? '').includes('resolveVerifiedGitConfigRootsSync')) resolutions++;
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(resolveGitWorktreeDirs(deep)).resolves.toMatchObject({ worktreeRoot: deep });
      expect(resolutions).toBeGreaterThan(0);
      expect(resolutions).toBeLessThanOrEqual(20);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it.each(['objects', 'refs'] as const)('rejects a standalone Git directory missing %s without repairing it', async (entry) => {
    const repo = makeTempDir();
    initRepo(repo);
    const target = path.join(repo, '.git', entry);
    fs.rmSync(target, { recursive: true });

    await expect(resolveGitWorktreeDirs(repo)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringContaining(entry),
    });
    expect(fs.existsSync(target)).toBe(false);
  });

  it('skips incomplete nested standalone markers with only config and HEAD', async () => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    const deeper = path.join(nested, 'deep');
    fs.mkdirSync(deeper, { recursive: true });
    writeGitMarker(nested);

    await expect(resolveGitWorktreeDirs(deeper)).resolves.toEqual({ worktreeRoot: outer, gitAdminDir: path.join(outer, '.git') });
    await expect(resolveWorkspace(deeper)).resolves.toMatchObject({
      worktreeRoot: outer,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
    });
    expect(fs.existsSync(path.join(nested, '.git', 'objects'))).toBe(false);
    expect(fs.existsSync(path.join(nested, '.git', 'refs'))).toBe(false);
  });

  it('selects a complete nested standalone Git directory rather than its enclosing repository', async () => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    initRepo(nested);
    fs.writeFileSync(path.join(nested, '.git', 'HEAD'), 'ref: refs/heads/nested\n');

    await expect(resolveGitWorktreeDirs(nested)).resolves.toEqual({ worktreeRoot: nested, gitAdminDir: path.join(nested, '.git') });
    await expect(resolveSourceCheckout(nested)).resolves.toEqual({ kind: 'branch', ref: 'refs/heads/nested' });
  });

  it.each(['objects', 'refs'] as const)('skips a nested Git directory missing %s', async (entry) => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    initRepo(nested);
    fs.rmSync(path.join(nested, '.git', entry), { recursive: true });

    await expect(resolveGitWorktreeDirs(nested)).resolves.toEqual({ worktreeRoot: outer, gitAdminDir: path.join(outer, '.git') });
  });

  it('skips a nested marker with missing HEAD', async () => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    initRepo(nested);
    fs.rmSync(path.join(nested, '.git', 'HEAD'));

    await expect(resolveGitWorktreeDirs(nested)).resolves.toEqual({ worktreeRoot: outer, gitAdminDir: path.join(outer, '.git') });
  });

  it.each([
    '',
    'not-a-head\n',
    'deadbeef\n',
    'ref: not-a-ref\n',
    'ref: refs/heads/../main\n',
    'ref: refs/heads/branch.lock\n',
    'ref: refs/heads/with space\n',
    'ref: refs/heads/main\nextra\n',
  ])('rejects malformed HEAD syntax %j', async (head) => {
    const repo = makeTempDir();
    initRepo(repo);
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), head);

    await expect(resolveGitWorktreeDirs(repo)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringContaining('HEAD'),
    });
  });

  it('skips a nested standalone marker with malformed HEAD instead of selecting it', async () => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    initRepo(nested);
    fs.writeFileSync(path.join(nested, '.git', 'HEAD'), 'not-a-head\n');

    await expect(resolveGitWorktreeDirs(nested)).resolves.toEqual({ worktreeRoot: outer, gitAdminDir: path.join(outer, '.git') });
  });

  it.each([
    (admin: string) => `junk\n gitdir: ${admin}\n`,
    (admin: string) => `gitdir:\n${admin}\n`,
    (admin: string) => `gitdir: ${admin}\nextra\n`,
  ])('rejects malformed nested gitfiles without falling back to the enclosing repository', async (marker) => {
    const outer = makeTempDir();
    initRepo(outer);
    const nested = path.join(outer, 'nested');
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, '.git'), marker(path.join(outer, '.git')));

    await expect(resolveGitWorktreeDirs(nested)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringContaining('Malformed linked-worktree .git file'),
    });
  });

  it('accepts detached and unborn linked worktrees without admin-local objects or refs', async () => {
    const holder = makeTempDir();
    const main = path.join(holder, 'main');
    const linked = path.join(holder, 'linked');
    initRepo(main);
    const oid = commit(main);
    git(main, ['worktree', 'add', '--detach', linked, 'HEAD']);
    const admin = gitAdminDir(linked);
    expect(admin).not.toBe(path.join(main, '.git'));
    expect(fs.existsSync(path.join(admin, 'objects'))).toBe(false);
    fs.rmSync(path.join(admin, 'refs'), { recursive: true, force: true });

    await expect(resolveGitWorktreeDirs(linked)).resolves.toEqual({ worktreeRoot: linked, gitAdminDir: admin });
    await expect(resolveSourceCheckout(linked)).resolves.toEqual({ kind: 'detached', oid });

    fs.writeFileSync(path.join(admin, 'HEAD'), 'ref: refs/heads/unborn\n');
    await expect(resolveGitWorktreeDirs(linked)).resolves.toEqual({ worktreeRoot: linked, gitAdminDir: admin });
    await expect(resolveSourceCheckout(linked)).resolves.toEqual({ kind: 'branch', ref: 'refs/heads/unborn' });
    await expect(resolveHeadSha(linked)).resolves.toBeNull();
  });

  it.each(['objects', 'refs'] as const)('rejects a linked worktree when the common %s directory is missing', async (entry) => {
    const holder = makeTempDir();
    const main = path.join(holder, 'main');
    const linked = path.join(holder, 'linked');
    initRepo(main);
    commit(main);
    git(main, ['worktree', 'add', '--detach', linked, 'HEAD']);
    const target = path.join(main, '.git', entry);
    fs.rmSync(target, { recursive: true });

    await expect(resolveGitWorktreeDirs(linked)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringContaining(entry),
    });
    expect(fs.existsSync(target)).toBe(false);
  });

  it('rejects malformed HEAD in a linked admin directory without falling back', async () => {
    const holder = makeTempDir();
    const main = path.join(holder, 'main');
    const linked = path.join(main, 'linked');
    initRepo(main);
    commit(main);
    git(main, ['worktree', 'add', '--detach', linked, 'HEAD']);
    fs.writeFileSync(path.join(gitAdminDir(linked), 'HEAD'), 'not-a-head\n');

    await expect(resolveGitWorktreeDirs(linked)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringContaining('HEAD'),
    });
  });

  it('accepts linked worktrees backed by a bare repository without a .git suffix', async () => {
    const holder = makeTempDir();
    const origin = path.join(holder, 'origin');
    const bare = path.join(holder, 'bare-repo');
    const linked = path.join(holder, 'linked');
    initRepo(origin);
    const oid = commit(origin);
    git(holder, ['clone', '--bare', origin, bare]);
    git(holder, ['--git-dir', bare, 'worktree', 'add', linked, 'main']);

    await expect(resolveGitWorktreeDirs(linked)).resolves.toEqual({ worktreeRoot: linked, gitAdminDir: gitAdminDir(linked) });
    await expect(resolveHeadSha(linked)).resolves.toBe(oid);
  });

  it('accepts a populated submodule admin registered under the enclosing Git directory', async () => {
    const holder = makeTempDir();
    const origin = path.join(holder, 'origin');
    const parent = path.join(holder, 'parent');
    initRepo(origin);
    const oid = commit(origin);
    initRepo(parent);
    commit(parent);
    git(parent, ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub']);
    const sub = path.join(parent, 'vendor', 'sub');
    const admin = gitAdminDir(sub);
    expect(admin).toBe(path.join(parent, '.git', 'modules', 'vendor', 'sub'));

    await expect(resolveGitWorktreeDirs(sub)).resolves.toEqual({ worktreeRoot: sub, gitAdminDir: admin });
    await expect(resolveHeadSha(sub)).resolves.toBe(oid);
  });

  it('rejects an incomplete nested gitfile pointing to a registered submodule admin', async () => {
    const parent = makeTempDir();
    initRepo(parent);
    const nested = path.join(parent, 'vendor', 'sub');
    fs.mkdirSync(nested, { recursive: true });
    const admin = path.join(parent, '.git', 'modules', 'vendor', 'sub');
    fs.mkdirSync(admin, { recursive: true });
    fs.writeFileSync(path.join(admin, 'config'), '[core]\n\tbare = false\n');
    fs.writeFileSync(path.join(admin, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(nested, '.git'), `gitdir: ${admin}\n`);

    await expect(resolveGitWorktreeDirs(nested)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringContaining('objects'),
    });
    expect(fs.existsSync(path.join(admin, 'objects'))).toBe(false);
  });

  it('accepts a SHA-256 Git HEAD without treating the object format as a worktree marker', async () => {
    const repo = makeTempDir();
    initRepo(repo, ['--object-format=sha256']);
    const oid = commit(repo);
    expect(oid).toHaveLength(64);
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), `${oid}\n`);

    await expect(resolveGitWorktreeDirs(repo)).resolves.toEqual({ worktreeRoot: repo, gitAdminDir: path.join(repo, '.git') });
    await expect(resolveSourceCheckout(repo)).resolves.toEqual({ kind: 'detached', oid });
  });
});
