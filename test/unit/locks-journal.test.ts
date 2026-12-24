import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MissionSpecError } from '../../src/cli/errors.js';
import { SimulatedCrashError, faultInjector } from '../../src/core/fault-injection.js';
import {
  observePendingTransactions,
  retireTransactionJournal,
  writeTransactionJournal,
} from '../../src/core/journal.js';
import { acquireSingleLock, withOrderedLocks } from '../../src/core/locks.js';
import { readJsonSync, writeJsonAtomicSync } from '../../src/core/record-store.js';
import type { TransactionJournalRecord } from '../../src/core/types.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-locks-test-'));
  tempDirs.push(dir);
  return dir;
}

function createBarrier(): { reached: Promise<void>; release: () => void } {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

afterEach(() => {
  faultInjector.clearAll();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Ordered OS Locks, Atomic Record Store & Journal Engine (P1-T3)', () => {
  it('enforces archive -> writer -> change -> transaction lock ordering', async () => {
    const gitDir = makeTempDir();
    const order: string[] = [];

    await withOrderedLocks(
      gitDir,
      [
        { kind: 'archive' },
        { kind: 'writer' },
        { kind: 'change', targetId: 'repeat-init' },
        { kind: 'transaction', targetId: '11111111-1111-4111-8111-111111111111' },
      ],
      async () => {
        order.push('acquired-in-order');
      },
    );
    expect(order).toEqual(['acquired-in-order']);

    // Out-of-order request (change before writer) must throw immediately
    await expect(
      withOrderedLocks(
        gitDir,
        [{ kind: 'change', targetId: 'repeat-init' }, { kind: 'writer' }],
        async () => {},
      ),
    ).rejects.toThrow(/Lock requests must be ordered/);
  });

  it('invalidates inherited locks in deferred nested async contexts', async () => {
    const dir = makeTempDir();
    let release!: () => void, deferred!: Promise<void>;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    await withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      await withOrderedLocks(dir, [{ kind: 'change', targetId: 'nested' }], async () => {
        deferred = barrier.then(() => withOrderedLocks(dir, [{ kind: 'archive' }], async () => {}));
      });
    });
    release();
    await expect(deferred).resolves.toBeUndefined();
  });

  it('isolates standalone locks from unrelated ordered operations but enforces nested order', async () => {
    const dir = makeTempDir();
    await expect(acquireSingleLock(dir, { kind: 'writer' })).rejects.toThrow(/ordered lock context/);
    await withOrderedLocks(dir, [], async () => {
      const held = await acquireSingleLock(dir, { kind: 'writer' });
      await expect(acquireSingleLock(dir, { kind: 'archive' })).rejects.toThrow(/hierarchy/);
      held.release();
    });
    await withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      await expect(withOrderedLocks(dir, [{ kind: 'archive' }], async () => {})).rejects.toThrow(/hierarchy/);
    });
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>((r) => { release = r; }), ready = new Promise<void>((r) => { started = r; });
    const held = withOrderedLocks(dir, [{ kind: 'writer' }], async () => { started(); await gate; });
    await ready;
    await expect(withOrderedLocks(dir, [{ kind: 'archive' }], async () => {})).resolves.toBeUndefined();
    release(); await held;
  });

  it('releases manually acquired locks when an empty ordered context throws', async () => {
    const dir = makeTempDir();
    const lockPath = path.join(dir, 'locks', 'writer.lock');
    const failure = new Error('callback failed');

    await expect(withOrderedLocks(dir, [], async () => {
      const writer = await acquireSingleLock(dir, { kind: 'writer' });
      expect(writer.lockPath).toBe(lockPath);
      expect(fs.existsSync(lockPath)).toBe(true);
      throw failure;
    })).rejects.toBe(failure);

    await expect(withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      expect(fs.existsSync(lockPath)).toBe(true);
    }, { timeoutMs: 100, pollIntervalMs: 5 })).resolves.toBeUndefined();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('releases mixed locks in reverse acquisition order and skips explicit releases', async () => {
    const dir = makeTempDir();
    const archivePath = path.join(dir, 'locks', 'archive.lock');
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const firstPath = path.join(dir, 'locks', 'changes', 'a.lock');
    const secondPath = path.join(dir, 'locks', 'changes', 'b.lock');
    const releases: string[] = [];

    await withOrderedLocks(dir, [{ kind: 'archive' }], async () => {
      const writer = await acquireSingleLock(dir, { kind: 'writer' });
      const first = await acquireSingleLock(dir, { kind: 'change', targetId: 'a' });
      const second = await acquireSingleLock(dir, { kind: 'change', targetId: 'b' });
      const releaseWriter = writer.release;
      const releaseFirst = first.release;
      const releaseSecond = second.release;
      writer.release = () => {
        releases.push('writer');
        expect(fs.existsSync(archivePath)).toBe(true);
        expect(fs.existsSync(secondPath)).toBe(false);
        releaseWriter();
      };
      first.release = () => {
        releases.push('first');
        releaseFirst();
      };
      second.release = () => {
        releases.push('second');
        expect(fs.existsSync(writerPath)).toBe(true);
        releaseSecond();
      };

      first.release();
      expect(fs.existsSync(firstPath)).toBe(false);
    });

    expect(releases).toEqual(['first', 'second', 'writer']);
    expect(fs.existsSync(archivePath)).toBe(false);
    expect(fs.existsSync(writerPath)).toBe(false);
    expect(fs.existsSync(secondPath)).toBe(false);
  });

  it('releases manual locks only in their owning nested context', async () => {
    const dir = makeTempDir();
    const archivePath = path.join(dir, 'locks', 'archive.lock');
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const failure = new Error('nested callback failed');

    await withOrderedLocks(dir, [], async () => {
      await acquireSingleLock(dir, { kind: 'archive' });
      await expect(withOrderedLocks(dir, [], async () => {
        await acquireSingleLock(dir, { kind: 'writer' });
        throw failure;
      })).rejects.toBe(failure);
      expect(fs.existsSync(archivePath)).toBe(true);
      expect(fs.existsSync(writerPath)).toBe(false);
      await withOrderedLocks(dir, [{ kind: 'writer' }], async () => {}, { timeoutMs: 100, pollIntervalMs: 5 });
    });

    expect(fs.existsSync(archivePath)).toBe(false);
  });

  it('rejects a deferred manual acquisition after its ordered context exits', async () => {
    const dir = makeTempDir();
    let release!: () => void, deferred!: Promise<unknown>;
    const barrier = new Promise<void>((resolve) => { release = resolve; });

    await withOrderedLocks(dir, [], async () => {
      deferred = barrier.then(() => acquireSingleLock(dir, { kind: 'writer' }));
    });
    release();
    await expect(deferred).rejects.toThrow(/ordered lock context.*exited/i);

    await expect(withOrderedLocks(dir, [{ kind: 'writer' }], async () => {}, {
      timeoutMs: 100,
      pollIntervalMs: 5,
    })).resolves.toBeUndefined();
  });

  it('rejects a contended manual acquisition if its ordered context exits while waiting', async () => {
    const dir = makeTempDir();
    const lockPath = path.join(dir, 'locks', 'writer.lock');
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid }));
    let release!: () => void, started!: () => void, deferred!: Promise<unknown>;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { started = resolve; });

    const ordered = withOrderedLocks(dir, [], async () => {
      deferred = acquireSingleLock(dir, { kind: 'writer' }, { timeoutMs: 1000, pollIntervalMs: 5 });
      started();
      await barrier;
    });
    await ready;
    const rejection = expect(deferred).rejects.toThrow(/ordered lock context.*exited/i);
    release();
    await ordered;
    fs.unlinkSync(lockPath);
    await rejection;
    await expect(withOrderedLocks(dir, [{ kind: 'writer' }], async () => {}, {
      timeoutMs: 100,
      pollIntervalMs: 5,
    })).resolves.toBeUndefined();
  });

  it('rejects a contended nested acquisition when its parent exits but allows fresh work after exit', async () => {
    const dir = makeTempDir();
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const changePath = path.join(dir, 'locks', 'changes', 'nested.lock');
    fs.mkdirSync(path.dirname(changePath), { recursive: true });
    fs.writeFileSync(changePath, JSON.stringify({ pid: process.pid }));

    const started = createBarrier();
    const parentExit = createBarrier();
    const freshGate = createBarrier();
    let nested!: Promise<string>;
    let fresh!: Promise<string>;
    let nestedEntered = false;

    const parent = withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      nested = withOrderedLocks(dir, [{ kind: 'change', targetId: 'nested' }], async () => {
        nestedEntered = true;
        return 'nested';
      }, { timeoutMs: 2000, pollIntervalMs: 5 });
      fresh = freshGate.reached.then(() => withOrderedLocks(dir, [{ kind: 'change', targetId: 'nested' }], async () => 'fresh'));
      started.release();
      await parentExit.reached;
    });

    await started.reached;
    expect(nestedEntered).toBe(false);
    expect(fs.existsSync(writerPath)).toBe(true);
    const rejection = expect(nested).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringMatching(/ordered lock context.*exited/i),
    });
    parentExit.release();
    await parent;
    expect(fs.existsSync(writerPath)).toBe(false);
    fs.unlinkSync(changePath);
    await rejection;
    expect(nestedEntered).toBe(false);
    expect(fs.existsSync(changePath)).toBe(false);

    freshGate.release();
    await expect(fresh).resolves.toBe('fresh');
    expect(fs.existsSync(changePath)).toBe(false);
  });

  it('keeps ancestor locks for an entered child after an early parent rejection', async () => {
    const dir = makeTempDir();
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const changePath = path.join(dir, 'locks', 'changes', 'nested.lock');
    const transactionPath = path.join(dir, 'locks', 'transactions', 'nested.lock');
    const childEntered = createBarrier();
    const failParent = createBarrier();
    const finishChild = createBarrier();
    const failure = new Error('parent failed');
    let child!: Promise<string>;

    const parent = withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      child = withOrderedLocks(dir, [{ kind: 'change', targetId: 'nested' }], async () => {
        childEntered.release();
        await finishChild.reached;
        expect(fs.existsSync(writerPath)).toBe(true);
        await withOrderedLocks(dir, [{ kind: 'transaction', targetId: 'nested' }], async () => {
          expect(fs.existsSync(writerPath)).toBe(true);
          expect(fs.existsSync(changePath)).toBe(true);
          expect(fs.existsSync(transactionPath)).toBe(true);
        });
        return 'child';
      });
      await Promise.all([child, failParent.reached.then(() => { throw failure; })]);
    });
    const rejection = expect(parent).rejects.toBe(failure);

    try {
      await childEntered.reached;
      failParent.release();
      await rejection;
      expect(fs.existsSync(writerPath)).toBe(true);
      expect(fs.existsSync(changePath)).toBe(true);
      await expect(withOrderedLocks(dir, [{ kind: 'writer' }], async () => {}, {
        timeoutMs: 50, pollIntervalMs: 5,
      })).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });

      finishChild.release();
      await expect(child).resolves.toBe('child');
      expect(fs.existsSync(writerPath)).toBe(false);
      expect(fs.existsSync(changePath)).toBe(false);
      expect(fs.existsSync(transactionPath)).toBe(false);
    } finally {
      failParent.release();
      finishChild.release();
      await Promise.allSettled([parent, child]);
    }
  });

  it('retains ancestor locks for multiple active siblings and cancels a still-pending acquisition', async () => {
    const dir = makeTempDir();
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const firstPath = path.join(dir, 'locks', 'changes', 'first.lock');
    const secondPath = path.join(dir, 'locks', 'changes', 'second.lock');
    const pendingPath = path.join(dir, 'locks', 'changes', 'pending.lock');
    fs.mkdirSync(path.dirname(pendingPath), { recursive: true });
    fs.writeFileSync(pendingPath, JSON.stringify({ pid: process.pid }));
    const firstEntered = createBarrier();
    const secondEntered = createBarrier();
    const finishFirst = createBarrier();
    const finishSecond = createBarrier();
    const finishParent = createBarrier();
    const failure = new Error('second child failed');
    let first!: Promise<void>, second!: Promise<void>, pending!: Promise<void>;
    let pendingEntered = false;

    const parent = withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      first = withOrderedLocks(dir, [{ kind: 'change', targetId: 'first' }], async () => {
        firstEntered.release();
        await finishFirst.reached;
      });
      second = withOrderedLocks(dir, [{ kind: 'change', targetId: 'second' }], async () => {
        secondEntered.release();
        await finishSecond.reached;
        throw failure;
      });
      pending = withOrderedLocks(dir, [{ kind: 'change', targetId: 'pending' }], async () => {
        pendingEntered = true;
      }, { timeoutMs: 2000, pollIntervalMs: 5 });
      await finishParent.reached;
    });

    try {
      await Promise.all([firstEntered.reached, secondEntered.reached]);
      const rejection = expect(pending).rejects.toMatchObject({
        code: 'OPERATION_FAILED',
        message: expect.stringMatching(/ordered lock context.*exited/i),
      });
      const secondRejection = expect(second).rejects.toBe(failure);
      finishParent.release();
      await parent;
      await rejection;
      expect(pendingEntered).toBe(false);
      expect(fs.existsSync(writerPath)).toBe(true);

      finishFirst.release();
      await first;
      expect(fs.existsSync(firstPath)).toBe(false);
      expect(fs.existsSync(secondPath)).toBe(true);
      expect(fs.existsSync(writerPath)).toBe(true);

      finishSecond.release();
      await secondRejection;
      expect(fs.existsSync(secondPath)).toBe(false);
      expect(fs.existsSync(writerPath)).toBe(false);
    } finally {
      finishParent.release();
      finishFirst.release();
      finishSecond.release();
      await Promise.allSettled([parent, first, second, pending]);
    }
  });

  it('retains multiple ancestor locks for an entered grandchild after intermediate scopes exit', async () => {
    const dir = makeTempDir();
    const archivePath = path.join(dir, 'locks', 'archive.lock');
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const changePath = path.join(dir, 'locks', 'changes', 'nested.lock');
    const childEntered = createBarrier();
    const finishChild = createBarrier();
    const finishMiddle = createBarrier();
    const finishOuter = createBarrier();
    let middle!: Promise<void>, child!: Promise<void>;

    const outer = withOrderedLocks(dir, [{ kind: 'archive' }], async () => {
      middle = withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
        child = withOrderedLocks(dir, [], async () => {
          await acquireSingleLock(dir, { kind: 'change', targetId: 'nested' });
          childEntered.release();
          await finishChild.reached;
          expect(fs.existsSync(archivePath)).toBe(true);
          expect(fs.existsSync(writerPath)).toBe(true);
        });
        await finishMiddle.reached;
      });
      await finishOuter.reached;
    });

    try {
      await childEntered.reached;
      finishMiddle.release();
      await middle;
      expect(fs.existsSync(writerPath)).toBe(true);
      finishOuter.release();
      await outer;
      expect(fs.existsSync(archivePath)).toBe(true);
      expect(fs.existsSync(writerPath)).toBe(true);
      expect(fs.existsSync(changePath)).toBe(true);

      finishChild.release();
      await child;
      expect(fs.existsSync(archivePath)).toBe(false);
      expect(fs.existsSync(writerPath)).toBe(false);
      expect(fs.existsSync(changePath)).toBe(false);
    } finally {
      finishMiddle.release();
      finishOuter.release();
      finishChild.release();
      await Promise.allSettled([outer, middle, child]);
    }
  });

  it('tracks live grandparents without inheriting an intermediate scope that already exited', async () => {
    const dir = makeTempDir();
    const archivePath = path.join(dir, 'locks', 'archive.lock');
    const writerPath = path.join(dir, 'locks', 'writer.lock');
    const changePath = path.join(dir, 'locks', 'changes', 'nested.lock');
    fs.mkdirSync(path.dirname(changePath), { recursive: true });
    fs.writeFileSync(changePath, JSON.stringify({ pid: process.pid }));

    const middleStarted = createBarrier();
    const middleExit = createBarrier();
    const outerExit = createBarrier();
    const innerStart = createBarrier();
    const innerExit = createBarrier();
    const freshStarted = createBarrier();
    let middle!: Promise<void>;
    let inner!: Promise<void>;
    let fresh!: Promise<void>;
    let freshEntered = false;

    const outer = withOrderedLocks(dir, [{ kind: 'archive' }], async () => {
      middle = withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
        inner = withOrderedLocks(dir, [], async () => {
          await innerStart.reached;
          fresh = withOrderedLocks(dir, [{ kind: 'writer' }, { kind: 'change', targetId: 'nested' }], async () => {
            freshEntered = true;
          }, { timeoutMs: 2000, pollIntervalMs: 5 });
          await Promise.resolve();
          freshStarted.release();
          await innerExit.reached;
        });
        middleStarted.release();
        await middleExit.reached;
      });
      await middle;
      await outerExit.reached;
    });

    await middleStarted.reached;
    middleExit.release();
    await middle;
    expect(fs.existsSync(writerPath)).toBe(false);

    innerStart.release();
    await freshStarted.reached;
    expect(fs.existsSync(writerPath)).toBe(true);
    expect(freshEntered).toBe(false);
    const rejection = expect(fresh).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
      message: expect.stringMatching(/ordered lock context.*exited/i),
    });

    outerExit.release();
    await outer;
    expect(fs.existsSync(archivePath)).toBe(false);
    fs.unlinkSync(changePath);
    await rejection;
    expect(fs.existsSync(writerPath)).toBe(false);
    expect(freshEntered).toBe(false);
    innerExit.release();
    await inner;
  });

  it('rechecks hierarchy after a contended acquisition resumes', async () => {
    const dir = makeTempDir();
    await withOrderedLocks(dir, [], async () => {
      const archive = path.join(dir, 'locks', 'archive.lock');
      fs.mkdirSync(path.dirname(archive), { recursive: true });
      fs.writeFileSync(archive, JSON.stringify({ pid: process.pid }));
      const pending = acquireSingleLock(dir, { kind: 'archive' }, { timeoutMs: 1000, pollIntervalMs: 5 });
      await new Promise((r) => setTimeout(r, 20));
      const writer = await acquireSingleLock(dir, { kind: 'writer' });
      fs.unlinkSync(archive);
      await expect(pending).rejects.toThrow(/hierarchy/);
      writer.release();
    });
  });

  it('rechecks a parent acquisition after a contended nested operation resumes', async () => {
    const dir = makeTempDir();
    const archive = path.join(dir, 'locks', 'archive.lock');
    fs.mkdirSync(path.dirname(archive), { recursive: true });
    fs.writeFileSync(archive, JSON.stringify({ pid: process.pid }));

    await withOrderedLocks(dir, [], async () => {
      let nestedEntered = false;
      const pending = withOrderedLocks(
        dir,
        [{ kind: 'archive' }],
        async () => { nestedEntered = true; },
        { timeoutMs: 1000, pollIntervalMs: 25 },
      );
      const rejection = expect(pending).rejects.toThrow(/hierarchy.*archive:.*writer:/);
      expect(nestedEntered).toBe(false);

      const writer = await acquireSingleLock(dir, { kind: 'writer' });
      try {
        fs.unlinkSync(archive);
        await rejection;
        expect(nestedEntered).toBe(false);
        expect(fs.existsSync(archive)).toBe(false);
      } finally {
        writer.release();
      }
    });
  });

  it('observes active locks across ancestor scopes without sharing local acquisitions', async () => {
    const dir = makeTempDir();
    await withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
      await withOrderedLocks(dir, [], async () => {
        await expect(
          withOrderedLocks(dir, [{ kind: 'archive' }], async () => {}),
        ).rejects.toThrow(/hierarchy.*archive:.*writer:/);
      });
    });

    await withOrderedLocks(dir, [], async () => {
      let release!: () => void, started!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const ready = new Promise<void>((resolve) => { started = resolve; });
      const child = withOrderedLocks(dir, [{ kind: 'writer' }], async () => {
        started();
        await gate;
      });
      await ready;
      try {
        await expect(withOrderedLocks(dir, [{ kind: 'archive' }], async () => {})).resolves.toBeUndefined();
        const archive = await acquireSingleLock(dir, { kind: 'archive' });
        archive.release();
      } finally {
        release();
        await child;
      }
    });
  });

  it('supports fault injection crash points and async barriers', async () => {
    faultInjector.armCrash('test_point', 1);
    await expect(faultInjector.hit('test_point')).rejects.toThrowError(SimulatedCrashError);
    // Second hit passes because times=1 was consumed
    await expect(faultInjector.hit('test_point')).resolves.toBeUndefined();

    const barrier = faultInjector.armBarrier('hold_here');
    let finished = false;
    const worker = (async () => {
      await faultInjector.hit('hold_here');
      finished = true;
    })();
    await barrier.reached;
    expect(finished).toBe(false);
    barrier.release();
    await worker;
    expect(finished).toBe(true);
  });

  it('distinguishes live transactions (A25), interrupted transactions, and unrelated busy locks (A29)', async () => {
    const baseDir = makeTempDir();
    const msGitDir = path.join(baseDir, 'git-missionspec');
    const msRoot = path.join(baseDir, '.missionspec');
    fs.mkdirSync(msRoot, { recursive: true });

    const txId = '82b2a535-f6e4-41e5-8690-400000000020';
    const journal: TransactionJournalRecord = {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txId,
      operation: 'claim',
      claimKind: 'handoff',
      changeId: 'repeat-init',
      revision: 'a'.repeat(64),
      phase: 'writer_published',
      sourceWorktreeId: '11111111-1111-4111-8111-111111111111',
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: null,
      expectedGeneration: 1,
      entries: [],
    };

    writeTransactionJournal(msGitDir, msRoot, journal);

    // 1. Hold both writer and transaction lock -> live (A25)
    await withOrderedLocks(msGitDir, [], async () => {
      const writerLock = await acquireSingleLock(msGitDir, { kind: 'writer' });
      const txLock = await acquireSingleLock(msGitDir, { kind: 'transaction', targetId: txId });
      const obsLive = await observePendingTransactions(msGitDir);
      expect(obsLive.kind).toBe('live');
      txLock.release();
      await expect(observePendingTransactions(msGitDir, { maxRetries: 2, retryDelayMs: 5 })).rejects.toMatchObject({ code: 'STATUS_SNAPSHOT_BUSY', exitCode: 4 });
      writerLock.release();
    });
    const obsInterrupted = await observePendingTransactions(msGitDir);
    expect(obsInterrupted.kind).toBe('interrupted');

    // 4. Retire journal -> none
    retireTransactionJournal(msGitDir, msRoot, txId);
    const obsNone = await observePendingTransactions(msGitDir);
    expect(obsNone.kind).toBe('none');
  });

  it('writes and reads JSON atomically and validates schema before writing', () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, 'change.json');
    const sha = writeJsonAtomicSync('change', filePath, {
      schemaVersion: 1,
      id: 'repeat-init',
      title: 'Repeat init test',
      createdAt: '2026-12-13T12:00:00Z',
    });
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    const loaded = readJsonSync<{ id: string }>('change', filePath);
    expect(loaded.id).toBe('repeat-init');

    expect(() =>
      writeJsonAtomicSync('change', filePath, {
        schemaVersion: 1,
        id: 'INVALID UPPERCASE',
        title: 'Bad',
        createdAt: '2026-12-13T12:00:00Z',
      }),
    ).toThrowError(MissionSpecError);
  });
});
