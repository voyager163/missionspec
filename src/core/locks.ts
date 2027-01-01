import { AsyncLocalStorage } from 'node:async_hooks';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { MissionSpecError } from '../cli/errors.js';

export type LockKind = 'bootstrap' | 'archive' | 'writer' | 'change' | 'topic' | 'transaction';

const LOCK_RANK: Record<LockKind, number> = {
  bootstrap: 0,
  archive: 1,
  writer: 2,
  change: 3,
  topic: 4,
  transaction: 5,
};

export interface LockRequest {
  kind: LockKind;
  targetId?: string;
}

export interface LockFilePayload {
  pid: number;
  lockId: string;
  kind: LockKind;
  targetId?: string;
  acquiredAt: string;
}

type HeldLockEntry = { kind: LockKind; rank: number; key: string; active: boolean };
type HeldLockMap = Map<string, HeldLockEntry[]>;
type LockContext = {
  ancestors: readonly LockContext[];
  inheritedClosed: Map<string, Set<LockContext>>;
  protectedAncestors: Map<string, Set<LockContext>>;
  dependents: Map<string, Set<LockContext>>;
  held: HeldLockMap;
  handles: Map<HeldLockHandle, string>;
  deferred: Set<HeldLockHandle>;
  entered: boolean;
  // Callback exit cancels pending acquisitions immediately; retained handles can outlive it.
  closed: boolean;
};

const lockContextStorage = new AsyncLocalStorage<LockContext>();

function closedContextError(): MissionSpecError {
  return new MissionSpecError('OPERATION_FAILED', 'Cannot acquire locks from an ordered lock context that has exited.');
}

function inheritedGuard(ancestors: readonly LockContext[], dir: string): () => void {
  const inherited = ancestors.flatMap(scope => [...scope.handles]
    .filter(([, root]) => root === dir)
    .map(([handle]) => ({ scope, handle, deferred: scope.deferred.has(handle) })));
  return () => {
    for (const { scope, handle, deferred } of inherited) {
      if (!scope.handles.has(handle) || (!deferred && scope.deferred.has(handle))) {
        throw new MissionSpecError('OPERATION_FAILED', 'Inherited lock released during nested acquisition.');
      }
    }
  };
}

function getLockContext(): LockContext {
  const context = lockContextStorage.getStore();
  if (!context) throw new MissionSpecError('OPERATION_FAILED', 'Standalone locks require an ordered lock context.');
  return context;
}

function addContext(map: Map<string, Set<LockContext>>, directory: string, context: LockContext): void {
  const contexts = map.get(directory) ?? new Set<LockContext>();
  contexts.add(context);
  map.set(directory, contexts);
}

function protectedClosedAncestors(parent: LockContext): Map<string, Set<LockContext>> {
  const inherited = new Map<string, Set<LockContext>>();
  for (const sources of [parent.protectedAncestors, parent.inheritedClosed]) {
    for (const [directory, ancestors] of sources) {
      for (const ancestor of ancestors) {
        if (ancestor.closed) addContext(inherited, directory, ancestor);
      }
    }
  }
  return inherited;
}

function isProtected(context: LockContext, directory: string, ancestor: LockContext): boolean {
  return context.protectedAncestors.get(directory)?.has(ancestor) === true
    || context.inheritedClosed.get(directory)?.has(ancestor) === true;
}

function registerDependents(context: LockContext, directory: string): void {
  for (const ancestor of context.ancestors) {
    if (ancestor.closed && !isProtected(context, directory, ancestor)) continue;
    if (context.protectedAncestors.get(directory)?.has(ancestor)) continue;
    addContext(context.protectedAncestors, directory, ancestor);
    addContext(ancestor.dependents, directory, context);
  }
}

function unregisterDependents(context: LockContext): void {
  for (const [directory, ancestors] of context.protectedAncestors) {
    for (const ancestor of ancestors) {
      const dependents = ancestor.dependents.get(directory);
      dependents?.delete(context);
      if (dependents?.size === 0) {
        ancestor.dependents.delete(directory);
        releaseAvailableHandles(ancestor, directory);
      }
    }
  }
}

function releaseAvailableHandles(context: LockContext, directory?: string): void {
  for (const [handle, handleDirectory] of Array.from(context.handles).reverse()) {
    if (directory !== undefined && directory !== handleDirectory) continue;
    if (context.closed || context.deferred.has(handle)) handle.release();
  }
}

function isPidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    return code === 'EPERM';
  }
}

function lockRoot(dir: string): string {
  const absolute = path.resolve(dir);
  const root = path.join(fs.realpathSync.native(path.dirname(absolute)), path.basename(absolute));
  const stat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return root;
  if (!stat.isDirectory()) throw new MissionSpecError('INVALID_PATH', 'Expected a non-symlink lock directory.');
  return fs.realpathSync.native(root);
}

export function resolveLockFilePath(missionSpecGitDir: string, req: LockRequest): string {
  const locksDir = path.join(missionSpecGitDir, 'locks');
  switch (req.kind) {
    case 'bootstrap':
      return path.join(locksDir, 'bootstrap.lock');
    case 'archive':
      return path.join(locksDir, 'archive.lock');
    case 'writer':
      return path.join(locksDir, 'writer.lock');
    case 'change':
      if (!req.targetId) {
        throw new Error('change lock requires targetId');
      }
      return path.join(locksDir, 'changes', `${req.targetId}.lock`);
    case 'topic':
      if (!req.targetId) {
        throw new Error('topic lock requires targetId');
      }
      return path.join(locksDir, 'topics', `${req.targetId}.lock`);
    case 'transaction':
      if (!req.targetId) {
        throw new Error('transaction lock requires targetId');
      }
      return path.join(locksDir, 'transactions', `${req.targetId}.lock`);
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

export interface AcquireLockOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  reclaimDeadPid?: boolean;
}

export interface HeldLockHandle {
  lockPath: string;
  lockId: string;
  release: () => void;
}

export async function acquireSingleLock(
  directory: string,
  req: LockRequest,
  options: AcquireLockOptions = {},
): Promise<HeldLockHandle> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const pollIntervalMs = options.pollIntervalMs ?? 25;
  const reclaimDeadPid = options.reclaimDeadPid ?? true;

  // Enforce lock acquisition order within the current async execution context
  const lockContext = getLockContext();
  const missionSpecGitDir = lockRoot(directory);
  const activeLocksPerDir = lockContext.held;
  const reqRank = LOCK_RANK[req.kind];
  const reqKey = `${req.kind}:${req.targetId ?? ''}`;
  const scopes = [lockContext, ...lockContext.ancestors];
  const checkInherited = inheritedGuard(lockContext.ancestors, missionSpecGitDir);
  // A scope that exits while this acquisition waits still cancels it, even if a different lock protects it.
  const openAtStart = new Set(scopes.filter((scope) => !scope.closed));
  const assertOrder = () => {
    if (lockContext.closed || scopes.some((scope) => scope.closed && (
      openAtStart.has(scope) || !isProtected(lockContext, missionSpecGitDir, scope)
    ))) {
      throw closedContextError();
    }
    checkInherited();
    for (const scope of scopes) {
      for (const h of scope.held.get(missionSpecGitDir) ?? []) {
        if (h.active && (h.rank > reqRank || (h.rank === reqRank && h.key >= reqKey))) {
          throw new MissionSpecError('OPERATION_FAILED', `Lock hierarchy violation: cannot acquire ${reqKey} (rank ${reqRank}) while holding ${h.key} (rank ${h.rank}). Required order: archive -> writer -> change -> transaction.`);
        }
      }
    }
  };
  assertOrder();

  const lockPath = resolveLockFilePath(missionSpecGitDir, req);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const lockId = crypto.randomUUID();
  const payload: LockFilePayload = {
    pid: process.pid,
    lockId,
    kind: req.kind,
    ...(req.targetId ? { targetId: req.targetId } : {}),
    acquiredAt: new Date().toISOString(),
  };
  const serialized = `${JSON.stringify(payload)}\n`;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    assertOrder();
    try {
      const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      try {
        fs.writeFileSync(fd, serialized, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      const entry = { kind: req.kind, rank: reqRank, key: reqKey, active: true };
      const nextHeld = [...(activeLocksPerDir.get(missionSpecGitDir) ?? []), entry];
      activeLocksPerDir.set(missionSpecGitDir, nextHeld);

      let released = false;
      const handle: HeldLockHandle = {
        lockPath,
        lockId,
        release: () => {
          if (released) return;
          if (lockContext.dependents.get(missionSpecGitDir)?.size) {
            lockContext.deferred.add(handle);
            return;
          }
          lockContext.deferred.delete(handle);
          released = true;
          entry.active = false;
          lockContext.handles.delete(handle);
          const currentHeld = activeLocksPerDir.get(missionSpecGitDir) ?? [];
          activeLocksPerDir.set(
            missionSpecGitDir,
            currentHeld.filter((item) => item !== entry),
          );
          try {
            if (fs.existsSync(lockPath)) {
              const currentRaw = fs.readFileSync(lockPath, 'utf8');
              const currentParsed = JSON.parse(currentRaw) as LockFilePayload;
              if (currentParsed.lockId === lockId) {
                fs.unlinkSync(lockPath);
              }
            }
          } catch {
            // Ignore race on cleanup
          }
        },
      };
      lockContext.handles.set(handle, missionSpecGitDir);
      if (lockContext.entered) registerDependents(lockContext, missionSpecGitDir);
      return handle;
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code !== 'EEXIST') {
        throw new MissionSpecError(
          'WORKTREE_PERMISSION_DENIED',
          `Unable to create lock file at "${lockPath}": ${(err as Error).message}`,
          { path: lockPath },
        );
      }

      // Check if existing holder PID is dead and can be reclaimed
      if (reclaimDeadPid) {
        try {
          const existingRaw = fs.readFileSync(lockPath, 'utf8');
          const existing = JSON.parse(existingRaw) as LockFilePayload;
          if (typeof existing.pid === 'number' && !isPidAlive(existing.pid)) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // Concurrent removal or partial write; continue polling
        }
      }

      if (Date.now() >= deadline) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `Lock "${reqKey}" is currently busy (${lockPath}).`,
          { path: lockPath },
        );
      }
      await sleepMs(pollIntervalMs);
    }
  }
}

export async function withOrderedLocks<T>(
  directory: string,
  requests: readonly LockRequest[],
  fn: () => Promise<T>,
  options?: AcquireLockOptions,
): Promise<T> {
  // Validate caller provided requests in strictly increasing rank/key order
  for (let i = 1; i < requests.length; i++) {
    const prev = requests[i - 1]!;
    const curr = requests[i]!;
    const prevRank = LOCK_RANK[prev.kind];
    const currRank = LOCK_RANK[curr.kind];
    const prevKey = `${prev.kind}:${prev.targetId ?? ''}`;
    const currKey = `${curr.kind}:${curr.targetId ?? ''}`;
    if (prevRank > currRank || (prevRank === currRank && prevKey >= currKey)) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Lock requests must be ordered archive -> writer -> change -> transaction (got ${prevKey} before ${currKey}).`,
      );
    }
  }

  // Capture live ancestors and closed ancestors still protected by an active parent.
  const missionSpecGitDir = lockRoot(directory);
  const parent = lockContextStorage.getStore();
  const inherited = parent && !parent.closed ? protectedClosedAncestors(parent) : new Map<string, Set<LockContext>>();
  const inheritedScopes = new Set(Array.from(inherited.values()).flatMap((scopes) => Array.from(scopes)));
  const scopedContext: LockContext = {
    ancestors: parent ? [parent, ...parent.ancestors].filter((scope) => !scope.closed || inheritedScopes.has(scope)) : [],
    inheritedClosed: inherited,
    protectedAncestors: new Map(),
    dependents: new Map(),
    held: new Map(),
    handles: new Map(),
    deferred: new Set(),
    entered: false,
    closed: false,
  };

  return await lockContextStorage.run(scopedContext, async () => {
    const checkInherited = inheritedGuard(scopedContext.ancestors, missionSpecGitDir);
    try {
      for (const req of requests) {
        await acquireSingleLock(missionSpecGitDir, req, options);
        checkInherited();
      }
      if (scopedContext.ancestors.some((scope) => scope.closed && !scopedContext.inheritedClosed.get(missionSpecGitDir)?.has(scope))) {
        throw closedContextError();
      }
      // Acquiring requests alone must not protect ancestors: a pending child must still be cancelable.
      scopedContext.entered = true;
      for (const [directory, locks] of scopedContext.held) {
        if (locks.some((lock) => lock.active)) registerDependents(scopedContext, directory);
      }
      return await fn();
    } finally {
      scopedContext.closed = true;
      scopedContext.entered = false;
      try {
        releaseAvailableHandles(scopedContext);
      } finally {
        unregisterDependents(scopedContext);
      }
    }
  });
}

/**
 * Non-blocking liveness probe for A25 and A29:
 * Checks whether `writer.lock` and/or `transactions/<txId>.lock` is currently held by a live PID.
 */
export function isLockCurrentlyHeld(missionSpecGitDir: string, req: LockRequest): boolean {
  const lockPath = resolveLockFilePath(missionSpecGitDir, req);
  if (!fs.existsSync(lockPath)) {
    return false;
  }
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as LockFilePayload;
    return typeof parsed.pid === 'number' && isPidAlive(parsed.pid);
  } catch {
    return false;
  }
}
