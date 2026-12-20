import { execFileSync } from 'node:child_process';
import fsDefault from 'node:fs';
import * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDirtyApplicationPaths } from '../../src/core/evidence.js';
import {
  detectSubmoduleGitlinkDriftPaths,
  resolveHeadSha,
  resolveSourceCheckout,
  runGit,
  withGitObservationScope,
} from '../../src/core/git-observer.js';
import { captureGitTwoLayerSnapshot, compareGitTwoLayerSnapshot } from '../../src/core/git-snapshot.js';

const launches = vi.hoisted(() => [] as Array<{ cwd: string; command: string; args: string[] }>);

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const record = (file: unknown, args: unknown, options: unknown): void => {
    if (typeof file !== 'string' || !/(?:^|[/\\])git(?:\.exe)?$/i.test(file) || !Array.isArray(args)) return;
    if (!options || typeof options !== 'object' || !('cwd' in options) || typeof options.cwd !== 'string') return;
    const strings = args.filter((arg): arg is string => typeof arg === 'string');
    const command = strings.find((arg) => ['status', 'ls-files', 'ls-tree'].includes(arg));
    if (command) launches.push({ cwd: options.cwd, command, args: strings });
  };
  const execFile = (...args: unknown[]) => {
    record(args[0], args[1], args[2]);
    return Reflect.apply(actual.execFile, actual, args);
  };
  const custom = Reflect.get(actual.execFile, promisify.custom);
  if (typeof custom === 'function') {
    Object.defineProperty(execFile, promisify.custom, {
      value: (...args: unknown[]) => {
        record(args[0], args[1], args[2]);
        return Reflect.apply(custom, actual.execFile, args);
      },
    });
  }
  const spawn = (...args: unknown[]) => {
    record(args[0], args[1], args[2]);
    return Reflect.apply(actual.spawn, actual, args);
  };
  return { ...actual, default: { ...actual, execFile, spawn }, execFile, spawn };
});

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-observation-scaling-'));
  tempDirs.push(dir);
  return fs.realpathSync.native(dir);
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function makeRepo(holder: string, name: string): string {
  const repo = path.join(holder, name);
  fs.mkdirSync(repo);
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Tester']);
  fs.writeFileSync(path.join(repo, 'seed.txt'), `${name}\n`);
  git(repo, ['add', 'seed.txt']);
  git(repo, ['commit', '-m', name]);
  return repo;
}

function makeNestedRepos(depth: number): string[] {
  const holder = makeTempDir();
  let child = makeRepo(holder, `level-${depth}`);
  for (let level = depth - 1; level >= 0; level--) {
    const parent = makeRepo(holder, `level-${level}`);
    git(parent, ['-c', 'protocol.file.allow=always', 'submodule', 'add', child, 'nested']);
    git(parent, ['commit', '-m', `register level ${level}`]);
    child = parent;
  }
  git(child, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive']);
  const roots = [child];
  for (let level = 1; level <= depth; level++) roots.push(path.join(roots[level - 1]!, 'nested'));
  return roots;
}

function commandCount(cwd: string, command: string, marker?: string): number {
  return launches.filter((launch) => launch.cwd === cwd && launch.command === command &&
    (!marker || launch.args.includes(marker))).length;
}

function trackDirectoryReads(dirs: string[]): { scans: Map<string, number>; restore: () => void } {
  const scans = new Map<string, number>();
  const original = fsDefault.readdirSync;
  const spy = vi.spyOn(fsDefault, 'readdirSync').mockImplementation((...args) => {
    const dir = String(args[0]);
    if (dirs.includes(dir)) scans.set(dir, (scans.get(dir) ?? 0) + 1);
    return Reflect.apply(original, fsDefault, args);
  });
  syncBuiltinESMExports();
  return { scans, restore: () => { spy.mockRestore(); syncBuiltinESMExports(); } };
}

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('Git observation scaling', () => {
  it('launches Git linearly across nested submodule drift and snapshots while retaining dirty paths', async () => {
    const roots = makeNestedRepos(4);
    const stores = roots.map((root) => path.join(
      fs.realpathSync.native(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])), 'objects',
    ));
    const tracked = trackDirectoryReads(stores);
    try {
      for (const start of [3, 1, 0]) {
        const levels = roots.slice(start);
        launches.length = 0;
        tracked.scans.clear();
        const snapshot = await captureGitTwoLayerSnapshot(levels[0]!);
        expect(snapshot.dirtyPaths).toEqual([]);
        expect(snapshot.workingLayer['seed.txt']).toMatchObject({ kind: 'regular' });
        if (levels.length > 1) expect(snapshot.workingLayer.nested).toMatchObject({ kind: 'regular', mode: '160000' });
        expect(launches).toHaveLength(5 * levels.length - 1);
        for (const [index, root] of levels.entries()) {
          expect(commandCount(root, 'ls-files', '-t')).toBe(1);
          expect(commandCount(root, 'ls-tree', 'HEAD')).toBe(1);
          expect(commandCount(root, 'ls-files', '--stage') - commandCount(root, 'ls-files', '-t')).toBe(1);
          expect(commandCount(root, 'status', '--porcelain=v2')).toBe(1);
          expect(commandCount(root, 'status', '--porcelain=v1')).toBe(index === 0 ? 0 : 1);
          expect(tracked.scans.get(stores[start + index]!)).toBe(2);
        }
      }
    } finally {
      tracked.restore();
    }

    launches.length = 0;
    const [first, second] = await withGitObservationScope(() => Promise.all([
      detectSubmoduleGitlinkDriftPaths(roots[0]!),
      detectSubmoduleGitlinkDriftPaths(roots[0]!),
    ]));
    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(launches).toHaveLength(3 * roots.length - 1);
    for (const root of roots) {
      expect(commandCount(root, 'ls-files', '-t')).toBe(1);
      expect(commandCount(root, 'ls-tree', 'HEAD')).toBe(1);
    }

    const baseline = await captureGitTwoLayerSnapshot(roots[0]!);
    fs.writeFileSync(path.join(roots[4]!, 'seed.txt'), 'nested edit\n');
    expect(await getDirtyApplicationPaths(roots[0]!)).toEqual(['nested']);
    const edited = await captureGitTwoLayerSnapshot(roots[0]!);
    expect(edited.dirtyPaths).toEqual(['nested']);
    expect(compareGitTwoLayerSnapshot(baseline, edited).workingDriftPaths).toEqual(['nested']);
  });

  it('avoids loose-object enumeration for checkout identity and retains scoped full checks', async () => {
    const repo = makeRepo(makeTempDir(), 'objects');
    const objects = path.join(repo, '.git', 'objects');
    const fanouts = ['aa', 'bb', 'cc'].map((name) => path.join(objects, name));
    for (const fanout of fanouts) {
      fs.mkdirSync(fanout);
      fs.writeFileSync(path.join(fanout, 'marker'), 'representative loose object entry\n');
    }
    const tracked = trackDirectoryReads([objects, ...fanouts]);
    try {
      const head = git(repo, ['rev-parse', 'HEAD']);
      expect(await resolveHeadSha(repo)).toBe(head);
      expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
      await withGitObservationScope(async () => {
        for (let i = 0; i < 3; i++) {
          expect(await resolveHeadSha(repo)).toBe(head);
          expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
        }
      });
      expect(tracked.scans.size).toBe(0);

      await withGitObservationScope(async () => {
        await runGit(repo, ['status', '--porcelain=v1', '-z']);
        await resolveHeadSha(repo);
        await resolveSourceCheckout(repo);
        await runGit(repo, ['ls-files', '-z']);
      });
      for (const dir of [objects, ...fanouts]) expect(tracked.scans.get(dir)).toBe(2);

      tracked.scans.clear();
      await expect(withGitObservationScope(async () => {
        await runGit(repo, ['status', '--porcelain=v1', '-z']);
        fs.writeFileSync(path.join(objects, 'info', 'alternates'), '/external/objects\n');
      })).rejects.toThrow(/Git object alternates are not permitted/);
      expect(tracked.scans.get(objects)).toBe(2);
      fs.unlinkSync(path.join(objects, 'info', 'alternates'));
    } finally {
      tracked.restore();
    }
  });
});
