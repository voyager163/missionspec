import { execFile, execFileSync, spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TextDecoder, promisify } from 'node:util';
import { MissionSpecError } from '../cli/errors.js';
import { resolveSafeWorktreePath, resolveWorktreeObservationPath } from './root-resolver.js';
import { parseAndValidateJson } from './schemas.js';
import type { CheckoutIdentity, ManagedSkillsManifest } from './types.js';

const execFileAsync = promisify(execFile);
const FATAL_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const FATAL_PATH_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
interface ObjectStoreStamp { dev: bigint; ino: bigint; mode: bigint; mtimeNs: bigint; ctimeNs: bigint }
export interface SubmoduleGitlinkDrift { stagedPaths: string[]; workingPaths: string[]; dirtyPaths: string[]; gitPaths: string[]; skipWorktreePaths: string[] }
interface CachedSubmoduleDrift { disallowed: Set<string>; pending: Promise<SubmoduleGitlinkDrift>; root: string; started: number; owner: number; active: boolean }
interface GitObservationScope {
  objectStores: Map<string, Map<string, ObjectStoreStamp>>;
  submoduleDrift: Map<string, CachedSubmoduleDrift[]>;
  sequence: number;
}
const observationScopes = new AsyncLocalStorage<GitObservationScope>();
const driftOperations = new AsyncLocalStorage<{ root: string; started: number }>();
const dirtyPathVerifications = new AsyncLocalStorage<Map<string, () => void | Promise<void>>>();

function objectStoreStamp(absPath: string): ObjectStoreStamp {
  const stat = fs.lstatSync(absPath, { bigint: true });
  return { dev: stat.dev, ino: stat.ino, mode: stat.mode, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs };
}

export function gitIndexStampSync(gitAdminDir: string): string | null {
  try {
    const stat = fs.lstatSync(path.join(gitAdminDir, 'index'), { bigint: true });
    if (stat.isSymbolicLink()) throw new MissionSpecError('OPERATION_FAILED', 'Git index became a symlink during observation.');
    return `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function sameObjectStoreStamp(a: ObjectStoreStamp, b: ObjectStoreStamp): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function verifyObjectStoreSync(gitCommonDir: string, force = false): void {
  const objectsDir = path.join(gitCommonDir, 'objects');
  assertNoSymlinkInAbsoluteChainSync(objectsDir, 'git objects directory');
  const scope = observationScopes.getStore();
  const cached = scope?.objectStores.get(gitCommonDir);
  if (cached && !force) {
    let stable = true;
    for (const [dir, stamp] of cached) {
      try {
        if (!sameObjectStoreStamp(stamp, objectStoreStamp(dir))) { stable = false; break; }
      } catch (err: unknown) {
        const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
        if (code !== 'ENOENT') throw err;
        stable = false;
        break;
      }
    }
    if (stable) return;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const root = objectStoreStamp(objectsDir);
    if (!fs.lstatSync(objectsDir).isDirectory()) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git objects path is not a directory.');
    }
    const stamps = new Map<string, ObjectStoreStamp>([[objectsDir, root]]);
    let stable = true;
    const inspectObjectsSubdir = (dirAbs: string, depth: number): void => {
      let dirents: fs.Dirent[];
      try {
        dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
      } catch (err: unknown) {
        const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
        if (depth > 0 && code === 'ENOENT') return;
        throw new MissionSpecError('OPERATION_FAILED', 'Unable to inspect .git/objects.');
      }
      for (const ent of dirents) {
        assertSingleBasename(ent.name, 'git objects entry');
        if (ent.isSymbolicLink()) {
          throw new MissionSpecError('OPERATION_FAILED', 'Symbolic link is not permitted inside .git/objects.');
        }
        if (depth === 1 && path.basename(dirAbs) === 'info' && ent.name === 'alternates') {
          throw new MissionSpecError('OPERATION_FAILED', 'Git object alternates are not permitted during read-only observation.');
        }
        if (depth === 0 && ent.isDirectory()) {
          const child = path.join(dirAbs, ent.name);
          const before = objectStoreStamp(child);
          stamps.set(child, before);
          inspectObjectsSubdir(child, 1);
          try {
            if (!sameObjectStoreStamp(before, objectStoreStamp(child))) stable = false;
          } catch (err: unknown) {
            const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
            if (code !== 'ENOENT') throw err;
            stable = false;
          }
        }
      }
    };
    inspectObjectsSubdir(objectsDir, 0);
    if (sameObjectStoreStamp(root, objectStoreStamp(objectsDir)) && stable) {
      scope?.objectStores.set(gitCommonDir, stamps);
      return;
    }
  }
  throw new MissionSpecError('OPERATION_FAILED', 'Git object store changed while being inspected.');
}

/** Shares active drift and rechecks observed object stores. */
export async function withGitObservationScope<T>(operation: () => Promise<T>, driftRoot?: string, fresh = false): Promise<T> {
  const current = observationScopes.getStore();
  const run = async (scope: GitObservationScope): Promise<T> => {
    if (!driftRoot || (!fresh && driftOperations.getStore())) return operation();
    return driftOperations.run({ root: path.resolve(driftRoot), started: ++scope.sequence }, operation);
  };
  if (current) return run(current);
  const scope: GitObservationScope = { objectStores: new Map(), submoduleDrift: new Map(), sequence: 0 };
  return observationScopes.run(scope, async () => {
    const result = await run(scope);
    for (const gitCommonDir of scope.objectStores.keys()) verifyObjectStoreSync(gitCommonDir, true);
    return result;
  });
}

export function withGitDirtyPathObservations<T>(operation: () => Promise<T>): Promise<T> {
  return dirtyPathVerifications.run(new Map(), operation);
}

function registerGitObservation(key: string, verification: () => void | Promise<void>): void {
  const verifications = dirtyPathVerifications.getStore();
  if (verifications && !verifications.has(key)) verifications.set(key, verification);
}

export async function verifyGitDirtyPathObservations(): Promise<boolean> {
  const verifications = dirtyPathVerifications.getStore();
  if (!verifications) return false;
  let asynchronous = false;
  for (const verify of verifications.values()) {
    const result = verify();
    if (result) { asynchronous = true; await result; }
  }
  return asynchronous;
}

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface GitRunOptions { allowFailure?: boolean; disallowedRoots?: readonly string[]; input?: string; binary?: boolean }

function execFileWithInputAsync(
  executable: string,
  args: readonly string[],
  options: { cwd: string; maxBuffer: number; windowsHide: boolean; env: NodeJS.ProcessEnv },
  input?: string,
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { ...options, shell: false, encoding: 'buffer' }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    if (!child.stdin) { if (input !== undefined) reject(new Error('Git input pipe unavailable.')); return; }
    child.stdin.on('error', (err: NodeJS.ErrnoException) => { if (err.code !== 'EPIPE' || input) reject(err); });
    child.stdin.end(input);
  });
}

export function decodeGitPathname(value: Buffer): string {
  try { return FATAL_PATH_DECODER.decode(value); } catch { throw new MissionSpecError('OPERATION_FAILED', 'Unsupported non-UTF-8 Git pathname.'); }
}

function gitRecordText(value: Buffer): string {
  const text = decodeGitPathname(value);
  return text.endsWith('\n') ? text.slice(0, -1).replace(/\r$/, '') : text;
}

function gitSymbolicRef(text: string): string | null {
  return text.startsWith('ref:') ? text.slice(4).replace(/^[ \t]+/, '') : null;
}

function isValidGitSymbolicRef(ref: string): boolean {
  return ref.startsWith('refs/') &&
    !/[\\~^:?*]/.test(ref) &&
    !ref.includes('[') &&
    !Array.from(ref).some((ch) => ch.charCodeAt(0) <= 0x20 || ch.charCodeAt(0) === 0x7f) &&
    !ref.includes('..') &&
    !ref.includes('@{') &&
    !ref.endsWith('.') &&
    ref.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

function parseGitHeadRecord(
  bytes: Buffer,
): { headRef: string | null; headOid: string | null } | string {
  let text: string;
  try {
    text = gitRecordText(bytes);
  } catch (err: unknown) {
    if (err instanceof MissionSpecError && err.message === 'Unsupported non-UTF-8 Git pathname.') {
      return 'Malformed Git HEAD content: invalid UTF-8.';
    }
    throw err;
  }
  if (/[\r\n]/.test(text)) return 'Malformed Git HEAD content.';
  const ref = gitSymbolicRef(text);
  if (ref !== null) {
    if (!isValidGitSymbolicRef(ref)) return `Malformed Git HEAD content. Invalid symbolic ref "${ref}" in HEAD.`;
    return { headRef: ref, headOid: null };
  }
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(text)) return 'Malformed Git HEAD content.';
  return { headRef: null, headOid: text.toLowerCase() };
}

function gitOutputText(value: unknown, fatal = false): string {
  if (Buffer.isBuffer(value)) {
    if (!fatal) return value.toString('utf8');
    return decodeGitPathname(value);
  }
  return typeof value === 'string' ? value : '';
}
function gitOutputBuffer(value: unknown): Buffer { return Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : '', 'utf8'); }

const OBSERVATIONAL_GIT_ENV_ALLOWLIST = [
  'PATH',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
] as const;

const NULL_GIT_CONFIG_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null';

export const OBSERVATIONAL_GIT_CONFIG_ARGS = [
  '--no-optional-locks',
  '--no-lazy-fetch',
  '-c',
  'trace2.normalTarget=false',
  '-c',
  'trace2.eventTarget=false',
  '-c',
  'trace2.perfTarget=false',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=',
  '-c',
  `core.attributesFile=${NULL_GIT_CONFIG_PATH}`,
  '-c',
  `core.excludesFile=${NULL_GIT_CONFIG_PATH}`,
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.splitIndex=false',
  '-c',
  'diff.ignoreSubmodules=all',
  '-c',
  'status.submodulesummary=0',
  '-c',
  'submodule.recurse=false',
] as const;

export function createObservationalGitEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const key of OBSERVATIONAL_GIT_ENV_ALLOWLIST) {
    const val = sourceEnv[key];
    if (typeof val === 'string') {
      sanitized[key] = val;
    }
  }
  sanitized.GIT_OPTIONAL_LOCKS = '0';
  sanitized.GIT_NO_LAZY_FETCH = '1';
  sanitized.GIT_CONFIG_NOSYSTEM = '1';
  sanitized.GIT_CONFIG_GLOBAL = NULL_GIT_CONFIG_PATH;
  sanitized.GIT_ATTR_NOSYSTEM = '1';
  return sanitized;
}

function assertSingleBasename(segment: string, label: string): void {
  if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\') || segment.includes('\0')) {
    throw new MissionSpecError('OPERATION_FAILED', `Invalid path component in ${label}.`);
  }
}

function resolveRawMarkerPathNoSymlinkSync(baseDir: string, rawTarget: string, label: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new MissionSpecError('OPERATION_FAILED', `Malformed ${label}.`);
  }
  const normalizedSep = process.platform === 'win32' ? trimmed.replace(/\//g, '\\') : trimmed;
  if (process.platform !== 'win32' && normalizedSep.includes('\\')) {
    throw new MissionSpecError('OPERATION_FAILED', `Backslash not permitted in ${label}.`);
  }
  const isAbs = path.isAbsolute(normalizedSep) || /^[A-Za-z]:/.test(normalizedSep);
  let cur: string;
  let rawParts: string[];
  if (isAbs) {
    const parsed = path.parse(normalizedSep);
    cur = parsed.root;
    const rest = normalizedSep.slice(parsed.root.length);
    rawParts = rest ? rest.split(path.sep) : [];
  } else {
    assertNoSymlinkInAbsoluteChainSync(baseDir, `${label} base`);
    cur = path.resolve(baseDir);
    rawParts = normalizedSep.split(path.sep);
  }
  if (rawParts.some((p) => p === '')) {
    throw new MissionSpecError('OPERATION_FAILED', `Empty path segment in ${label}.`);
  }
  for (let i = 0; i < rawParts.length; i++) {
    const seg = rawParts[i]!;
    const isLast = i === rawParts.length - 1;
    if (seg === '.') {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new MissionSpecError('OPERATION_FAILED', `Invalid "." step in ${label}.`);
      }
      continue;
    }
    if (seg === '..') {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new MissionSpecError('OPERATION_FAILED', `Invalid ".." step in ${label}.`);
      }
      const parent = path.dirname(cur);
      if (parent === cur) {
        throw new MissionSpecError('OPERATION_FAILED', `Root traversal overflow in ${label}.`);
      }
      cur = parent;
      const pSt = fs.lstatSync(cur);
      if (pSt.isSymbolicLink() || !pSt.isDirectory()) {
        throw new MissionSpecError('OPERATION_FAILED', `Symlink parent encountered in ${label}.`);
      }
      continue;
    }
    assertSingleBasename(seg, label);
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      throw new MissionSpecError('OPERATION_FAILED', `Missing target component in ${label}.`);
    }
    if (st.isSymbolicLink() || (!isLast && !st.isDirectory())) {
      throw new MissionSpecError('OPERATION_FAILED', `Symlink or non-directory component in ${label}.`);
    }
  }
  return cur;
}

function assertNoSymlinkInAbsoluteChainSync(absTargetPath: string, label: string): void {
  const resolved = path.resolve(absTargetPath);
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cur = parsed.root;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      throw new MissionSpecError('OPERATION_FAILED', code === 'ENOENT' ? `Missing expected path for ${label}.` : `Unable to inspect ${label}.`);
    }
    if (st.isSymbolicLink()) throw new MissionSpecError('OPERATION_FAILED', `Symbolic link not permitted along ${label}.`);
  }
}

export function readPinnedRegularFileInRootSync(
  pinnedRoot: string,
  relPosixPath: string,
  options: { required: boolean; label?: string; hashOnly?: boolean },
): { bytes: Buffer; absPath: string; stat: fs.Stats; sha256?: string } | null {
  const label = options.label ?? relPosixPath;
  const resolvedTarget = resolveSafeWorktreePath(pinnedRoot, relPosixPath);
  const canonicalRoot = fs.realpathSync.native(pinnedRoot);
  const segments = relPosixPath.split('/');
  for (const seg of segments) assertSingleBasename(seg, label);
  const dirFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
  const fileFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const openDirs: Array<{ absPath: string; fd: number; stat: fs.Stats }> = [];
  let fileFd: number | null = null;
  const verifyPinnedDirs = (): void => {
    for (const rec of openDirs) {
      const current = fs.lstatSync(rec.absPath);
      if (current.isSymbolicLink() || !current.isDirectory() || current.dev !== rec.stat.dev || current.ino !== rec.stat.ino) {
        throw new MissionSpecError('OPERATION_FAILED', `Ancestor changed while reading ${label}.`);
      }
    }
  };
  try {
    const rootLstat = fs.lstatSync(canonicalRoot);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) throw new MissionSpecError('OPERATION_FAILED', `Invalid root for ${label}.`);
    const rootFd = fs.openSync(canonicalRoot, dirFlags);
    const rootStat = fs.fstatSync(rootFd);
    openDirs.push({ absPath: canonicalRoot, fd: rootFd, stat: rootStat });
    if (!rootStat.isDirectory() || rootStat.dev !== rootLstat.dev || rootStat.ino !== rootLstat.ino) throw new MissionSpecError('OPERATION_FAILED', `Root changed for ${label}.`);
    let curAbs = canonicalRoot;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      curAbs = path.join(curAbs, seg);
      let dirLstat: fs.Stats;
      try { dirLstat = fs.lstatSync(curAbs); } catch (err: unknown) {
        if (!options.required && err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return null;
        throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect directory for ${label}.`);
      }
      if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) throw new MissionSpecError('OPERATION_FAILED', `Invalid directory for ${label}.`);
      const dirFd = fs.openSync(curAbs, dirFlags);
      const dirStat = fs.fstatSync(dirFd);
      openDirs.push({ absPath: curAbs, fd: dirFd, stat: dirStat });
      if (!dirStat.isDirectory() || dirStat.dev !== dirLstat.dev || dirStat.ino !== dirLstat.ino) throw new MissionSpecError('OPERATION_FAILED', `Directory changed for ${label}.`);
      verifyPinnedDirs();
    }
    const leafName = path.join(curAbs, segments[segments.length - 1]!);
    let fileLstat: fs.Stats;
    try { fileLstat = fs.lstatSync(leafName); } catch (err: unknown) {
      if (!options.required && err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return null;
      throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect ${label}.`);
    }
    if (fileLstat.isSymbolicLink() || !fileLstat.isFile()) throw new MissionSpecError('OPERATION_FAILED', `Expected regular file for ${label}.`);
    verifyPinnedDirs();
    fileFd = fs.openSync(leafName, fileFlags);
    const fileStat = fs.fstatSync(fileFd);
    if (!fileStat.isFile() || fileStat.dev !== fileLstat.dev || fileStat.ino !== fileLstat.ino) throw new MissionSpecError('OPERATION_FAILED', `File changed while opening ${label}.`);
    const before = fs.fstatSync(fileFd, { bigint: true });
    const stable = (a: fs.BigIntStats, b: fs.BigIntStats): boolean =>
      a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
    let bytes = Buffer.alloc(0);
    let sha256: string | undefined;
    if (options.hashOnly) {
      const hash = crypto.createHash('sha256');
      const chunk = Buffer.allocUnsafe(64 * 1024);
      let count: number, total = 0n;
      while ((count = fs.readSync(fileFd, chunk, 0, chunk.length, null)) > 0) { hash.update(chunk.subarray(0, count)); total += BigInt(count); }
      if (total !== before.size) throw new MissionSpecError('OPERATION_FAILED', `File changed while reading ${label}.`);
      sha256 = hash.digest('hex');
    } else bytes = fs.readFileSync(fileFd);
    verifyPinnedDirs();
    const after = fs.fstatSync(fileFd, { bigint: true }), postLeaf = fs.lstatSync(resolvedTarget, { bigint: true });
    if (postLeaf.isSymbolicLink() || !postLeaf.isFile() || !stable(before, after) || !stable(before, postLeaf) || BigInt(bytes.length) !== (options.hashOnly ? 0n : before.size)) {
      throw new MissionSpecError('OPERATION_FAILED', `Target changed while reading ${label}.`);
    }
    return { bytes, absPath: resolvedTarget, stat: fileStat, ...(sha256 ? { sha256 } : {}) };
  } finally {
    if (fileFd !== null) { try { fs.closeSync(fileFd); } catch { /* ignore */ } }
    for (let i = openDirs.length - 1; i >= 0; i--) { try { fs.closeSync(openDirs[i]!.fd); } catch { /* ignore */ } }
  }
}

function stripGitConfigCommentAndJoinLogicalLines(rawConfigText: string): string[] {
  const physicalLines = rawConfigText.split(/\r?\n/);
  const logicalLines: string[] = [];
  let acc = '';
  let inQuotes = false;

  for (const rawLine of physicalLines) {
    let i = 0;
    let chunk = '';
    let continued = false;
    while (i < rawLine.length) {
      const ch = rawLine[i]!;
      if (ch === '\\') {
        if (i === rawLine.length - 1) {
          continued = true;
          break;
        }
        chunk += ch + rawLine[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inQuotes = !inQuotes;
        chunk += ch;
        i++;
        continue;
      }
      if (!inQuotes && (ch === '#' || ch === ';')) {
        break;
      }
      chunk += ch;
      i++;
    }
    acc += chunk;
    if (!continued) {
      const trimmed = acc.trim();
      if (trimmed) {
        logicalLines.push(trimmed);
      }
      acc = '';
      inQuotes = false;
    }
  }
  if (inQuotes) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Unterminated quote in Git config encountered during read-only observation.',
    );
  }
  if (acc.trim()) {
    logicalLines.push(acc.trim());
  }
  return logicalLines;
}

function unquoteGitConfigValue(rawVal: string): string {
  let start = 0;
  while (start < rawVal.length && (rawVal[start] === ' ' || rawVal[start] === '\t')) start++;
  let end = rawVal.length;
  while (end > start && (rawVal[end - 1] === ' ' || rawVal[end - 1] === '\t')) {
    let slashes = 0;
    for (let k = end - 2; k >= start && rawVal[k] === '\\'; k--) slashes++;
    if (slashes % 2 === 1) break;
    end--;
  }
  const sliced = rawVal.slice(start, end);
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < sliced.length; i++) {
    const ch = sliced[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === '\\' && i + 1 < sliced.length) {
      const next = sliced[i + 1]!;
      if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else out += next;
      i++;
      continue;
    }
    out += ch;
  }
  if (inQuotes) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Unterminated quoted value in Git config encountered during read-only observation.',
    );
  }
  return out;
}

export function parseAndAssertSupportedGitVersion(rawVersionText: string): {
  major: number;
  minor: number;
} {
  const m = /git version (\d+)\.(\d+)/i.exec(rawVersionText.trim());
  const major = m?.[1] ? Number.parseInt(m[1], 10) : NaN;
  const minor = m?.[2] ? Number.parseInt(m[2], 10) : NaN;
  if (!Number.isInteger(major) || !Number.isInteger(minor) || major < 2 || (major === 2 && minor < 46)) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      `MissionSpec requires Git >= 2.46.0 with --no-lazy-fetch support for read-only observation (found "${rawVersionText.trim() || 'unknown'}").`,
    );
  }
  return { major, minor };
}

function isInsideOrEqualDir(rootAbs: string, candidateAbs: string): boolean {
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function isRegisteredSubmoduleAdmin(enclosing: { gitAdminDir: string; gitCommonDir: string }, candidate: string): boolean {
  for (const root of new Set([enclosing.gitCommonDir, enclosing.gitAdminDir])) {
    const modules = path.join(root, 'modules');
    if (!isInsideOrEqualDir(modules, candidate)) continue;
    assertNoSymlinkInAbsoluteChainSync(modules, 'enclosing Git modules directory');
    if (isInsideOrEqualDir(fs.realpathSync.native(modules), candidate)) return true;
  }
  return false;
}

function gitAdminEntryIssueSync(gitDir: string, name: 'HEAD' | 'config' | 'objects' | 'refs'): string | null {
  const directory = name === 'objects' || name === 'refs';
  const target = path.join(gitDir, name);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch (err: unknown) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
    if (code === 'ENOENT') return `Missing Git ${name} ${directory ? 'directory' : 'file'} in "${gitDir}".`;
    throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect Git ${name} in "${gitDir}".`);
  }
  if (stat.isSymbolicLink()) throw new MissionSpecError('OPERATION_FAILED', `Symbolic link not permitted for Git ${name} in "${gitDir}".`);
  if (directory ? !stat.isDirectory() : !stat.isFile()) {
    return `Invalid Git ${name} ${directory ? 'directory' : 'file'} in "${gitDir}".`;
  }
  return null;
}

function gitAdminLayoutIssueSync(gitAdminDir: string, gitCommonDir: string): string | null {
  const headIssue = gitAdminEntryIssueSync(gitAdminDir, 'HEAD');
  if (headIssue) return headIssue;
  const head = readPinnedRegularFileInRootSync(gitAdminDir, 'HEAD', { required: true, label: 'HEAD' });
  const parsed = parseGitHeadRecord(head!.bytes);
  if (typeof parsed === 'string') return parsed;
  return gitAdminEntryIssueSync(gitCommonDir, 'objects') ??
    gitAdminEntryIssueSync(gitCommonDir, 'refs');
}

function verifyGitAdminLayoutSync(gitAdminDir: string, gitCommonDir: string): void {
  const issue = gitAdminLayoutIssueSync(gitAdminDir, gitCommonDir);
  if (issue) throw new MissionSpecError('OPERATION_FAILED', issue);
}

function readGitHeadSync(gitAdminDir: string): { headRef: string | null; headOid: string | null } {
  const head = readPinnedRegularFileInRootSync(gitAdminDir, 'HEAD', { required: true, label: 'HEAD' });
  const parsed = parseGitHeadRecord(head!.bytes);
  if (typeof parsed === 'string') throw new MissionSpecError('OPERATION_FAILED', parsed);
  return parsed;
}

const verifiedGitBinaries = new Set<string>();

function assertTrustedGitPathSync(target: string, directory = false): void {
  if (process.platform === 'win32') {
    const winTarget = target.replace(/\//g, '\\').toLowerCase();
    if (!/^[a-z]:\\(?:program files|program files \(x86\)|windows\\system32)\\/.test(winTarget)) {
      throw new MissionSpecError('OPERATION_FAILED', `Git executable path is not in a protected Windows installation directory: ${target}`);
    }
    return;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid === null) return;
  const parsed = path.parse(target);
  const segments = target.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cur = parsed.root;
  for (let i = -1; i < segments.length; i++) {
    if (i >= 0) cur = path.join(cur, segments[i]!);
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) {
      throw new MissionSpecError('OPERATION_FAILED', `Git executable path contains a symlink: ${cur}`);
    }
    if ((i < segments.length - 1 || directory) && !st.isDirectory()) {
      throw new MissionSpecError('OPERATION_FAILED', `Git executable parent is not a directory: ${cur}`);
    }
    if (!directory && i === segments.length - 1 && !st.isFile()) {
      throw new MissionSpecError('OPERATION_FAILED', `Git executable is not a regular file: ${cur}`);
    }
    if (st.uid !== 0 && st.uid !== uid) {
      throw new MissionSpecError('OPERATION_FAILED', `Git executable path is owned by another user: ${cur}`);
    }
    if ((st.mode & 0o022) !== 0 && ((!directory && i === segments.length - 1) || (st.mode & 0o1000) === 0)) {
      throw new MissionSpecError('OPERATION_FAILED', `Git executable path is replaceable: ${cur}`);
    }
  }
}

function resolveTrustedGitExecutableSync(
  disallowedRoots: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): { gitExecutablePath: string; safePathEnv: string } {
  const tmp = path.resolve(os.tmpdir());
  const blocked = [...disallowedRoots, tmp];
  try { blocked.push(fs.realpathSync.native(tmp)); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  const isWin = process.platform === 'win32';
  const rawEntries = (sourceEnv.PATH ?? '').split(path.delimiter);
  const safePathDirs: string[] = [];
  let chosenGitReal: string | null = null;
  let chosenStat: fs.Stats | null = null;

  for (const rawEntry of rawEntries) {
    const cleaned = isWin ? rawEntry.replace(/^"+|"+$/g, '') : rawEntry;
    if (!cleaned || !path.isAbsolute(cleaned)) continue;
    let dirReal: string;
    try {
      const dirStat = fs.statSync(cleaned);
      if (!dirStat.isDirectory()) continue;
      dirReal = fs.realpathSync.native(cleaned);
      assertTrustedGitPathSync(dirReal, true);
    } catch {
      continue;
    }
    if (blocked.some((b) => isInsideOrEqualDir(b, dirReal))) continue;
    safePathDirs.push(dirReal);
    if (chosenGitReal !== null) continue;

    const candidateNames = isWin ? ['git.exe', 'git.cmd', 'git'] : ['git'];
    for (const binName of candidateNames) {
      const cand = path.join(dirReal, binName);
      try {
        if (!fs.statSync(cand).isFile()) continue;
        if (!isWin) fs.accessSync(cand, fs.constants.X_OK);
        const realBin = fs.realpathSync.native(cand);
        const lstat = fs.lstatSync(realBin);
        if (!lstat.isFile() || lstat.isSymbolicLink()) continue;
        if (blocked.some((b) => isInsideOrEqualDir(b, realBin))) continue;
        assertTrustedGitPathSync(realBin);
        chosenGitReal = realBin;
        chosenStat = lstat;
        break;
      } catch {
        /* continue searching */
      }
    }
  }

  if (!chosenGitReal || !chosenStat) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Unable to locate a trusted system Git executable outside the repository and temporary directory.',
    );
  }

  const safePathEnv = safePathDirs.join(path.delimiter);
  const cacheKey = `${chosenGitReal}:${chosenStat.dev}:${chosenStat.ino}`;
  if (!verifiedGitBinaries.has(cacheKey)) {
    const probeEnv = createObservationalGitEnv({ ...sourceEnv, PATH: safePathEnv });
    let versionOut = '';
    try {
      versionOut = execFileSync(chosenGitReal, ['--no-optional-locks', '--no-lazy-fetch', '--version'], {
        encoding: 'utf8',
        windowsHide: true,
        env: probeEnv,
      });
    } catch (err: unknown) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Git binary "${chosenGitReal}" lacks required --no-lazy-fetch capability (MissionSpec requires Git >= 2.46.0): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    parseAndAssertSupportedGitVersion(versionOut);
    verifiedGitBinaries.add(cacheKey);
  }

  return { gitExecutablePath: chosenGitReal, safePathEnv };
}

export function parseSystemAutoCrlfFromConfigText(rawConfigText: string): string | null {
  let currentSection = '';
  let resolved: string | null = null;
  for (const line of stripGitConfigCommentAndJoinLogicalLines(rawConfigText)) {
    const secMatch =
      /^\[\s*([A-Za-z0-9-]+)(?:\.([A-Za-z0-9._-]+)|\s+"((?:\\.|[^"\\])*)")?\s*\]$/.exec(line);
    if (secMatch) {
      currentSection = secMatch[2]
        ? `${(secMatch[1] ?? '').toLowerCase()}.${secMatch[2].toLowerCase()}`
        : (secMatch[1] ?? '').toLowerCase();
      continue;
    }
    const eqIdx = line.indexOf('=');
    const rawKey = (eqIdx === -1 ? line : line.slice(0, eqIdx)).trim();
    const rawVal = eqIdx === -1 ? 'true' : unquoteGitConfigValue(line.slice(eqIdx + 1)).trim();
    const fullKey = currentSection ? `${currentSection}.${rawKey.toLowerCase()}` : rawKey.toLowerCase();
    if (fullKey === 'core.autocrlf') {
      const value = rawVal.toLowerCase();
      resolved = /^(true|yes|on|1)$/.test(value)
        ? 'true'
        : /^(false|no|off|0)$/.test(value) ? 'false' : value === 'input' ? 'input' : null;
    }
  }
  return resolved;
}

function gitConfigGlobMatches(pattern: string, value: string, ignoreCase = false): boolean {
  let glob = pattern.replace(/\\/g, '/');
  if (glob.endsWith('/')) glob += '**';
  let regex = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/' && (i === 1 || glob[i - 2] === '/')) {
          regex += '(?:.*/)?';
          i++;
        } else regex += '.*';
      } else regex += '[^/]*';
    } else if (ch === '?') regex += '[^/]';
    else if (ch === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end <= i + 1) regex += '\\[';
      else {
        const raw = glob.slice(i + 1, end);
        regex += `[${raw.startsWith('!') ? `^${raw.slice(1)}` : raw.replace(/^\\^/, '\\^')}]`;
        i = end;
      }
    } else regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${regex}$`, ignoreCase ? 'i' : '').test(value.replace(/\\/g, '/'));
}

function readGitRemoteUrlsPureFsSync(gitDir: string, gitCommonDir = gitDir): string[] {
  const urls: string[] = [];
  const roots = [...new Set([gitCommonDir, gitDir])].filter(Boolean);
  let worktreeConfig = false;
  const head = gitDir ? readPinnedRegularFileInRootSync(gitDir, 'HEAD', { required: false, label: 'HEAD' }) : null;
  const headText = head ? gitRecordText(head.bytes) : '';
  const target = gitSymbolicRef(headText);
  const ref = target !== null ? resolvePinnedRefOidSync(gitDir, gitCommonDir, target).leafRef : '';
  const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
  const read = (root: string, rel: string, depth: number, seen: Set<string>): void => {
    if (depth > 8) return;
    const config = readPinnedRegularFileInRootSync(root, rel, { required: false, label: 'git remote config' });
    if (!config) return;
    const id = `${config.stat.dev}:${config.stat.ino}`;
    if (seen.has(id)) return;
    const next = new Set(seen); next.add(id);
    let section = '', sub: string | null = null;
    for (const line of stripGitConfigCommentAndJoinLogicalLines(config.bytes.toString('utf8'))) {
      if (line.startsWith('[')) {
        const m = /^\[\s*([A-Za-z0-9-]+)(?:\.([A-Za-z0-9._-]+)|\s+"((?:\\.|[^"\\])*)")?\s*\]$/.exec(line);
        section = m?.[1]?.toLowerCase() ?? '';
        sub = m?.[2] ?? m?.[3]?.replace(/\\(.)/g, '$1') ?? null;
        continue;
      }
      const eq = line.indexOf('='), key = (eq < 0 ? line : line.slice(0, eq)).trim().toLowerCase();
      const value = unquoteGitConfigValue(eq < 0 ? '' : line.slice(eq + 1)).trim();
      if ((section === 'remote' && sub !== null && key === 'url') || /^remote\..+\.url$/.test(key)) {
        if (value) urls.push(value);
      } else if ((section === 'extensions' && key === 'worktreeconfig') || key === 'extensions.worktreeconfig') {
        worktreeConfig = /^(true|yes|on|1)$/i.test(value);
      } else if ((section === 'include' && key === 'path') || (section === 'includeif' && key === 'path') || key === 'include.path') {
        if (section === 'includeif' && !gitConfigConditionMatches(sub, gitDir, branch, path.dirname(config.absPath), gitCommonDir, urls)) continue;
        if (!value || value.includes('\0') || value.includes('\\') || path.isAbsolute(value) || value.startsWith('~')) continue;
        const relative = value.startsWith('./') ? value.slice(2) : value;
        if (relative.split('/').some((p) => !p || p === '.' || p === '..')) continue;
        const target = path.resolve(path.dirname(config.absPath), relative);
        const targetRoot = roots.find((r) => isInsideOrEqualDir(r, target));
        if (targetRoot) read(targetRoot, path.relative(targetRoot, target).split(path.sep).join('/'), depth + 1, next);
      }
    }
  };
  if (gitCommonDir) read(gitCommonDir, 'config', 0, new Set());
  if (worktreeConfig && gitDir) read(gitDir, 'config.worktree', 0, new Set());
  return urls;
}

function gitConfigConditionMatches(condition: string | null, gitDir: string, branch: string | null, configDir: string, gitCommonDir = gitDir, remoteUrls?: readonly string[]): boolean {
  if (!condition) return false;
  const lower = condition.toLowerCase();
  if (lower.startsWith('onbranch:')) return branch !== null && gitConfigGlobMatches(condition.slice('onbranch:'.length), branch);
  if (lower.startsWith('gitdir:') || lower.startsWith('gitdir/i:')) {
    const insensitive = lower.startsWith('gitdir/i:');
    const raw = condition.slice(insensitive ? 'gitdir/i:'.length : 'gitdir:'.length);
    const pattern = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw.startsWith('./') ? path.join(configDir, raw.slice(2)) : path.isAbsolute(raw) ? raw : `**/${raw}`;
    return gitConfigGlobMatches(pattern, gitDir, insensitive);
  }
  const remote = 'hasconfig:remote.*.url:';
  if (lower.startsWith(remote)) {
    const pattern = condition.slice(remote.length);
    return (remoteUrls ?? readGitRemoteUrlsPureFsSync(gitDir, gitCommonDir)).some((url) => gitConfigGlobMatches(pattern, url));
  }
  return false;
}

let cachedWin32SystemAutoCrlf: string | null | undefined;

export function resetWin32SystemAutoCrlfCacheForTest(): void {
  cachedWin32SystemAutoCrlf = undefined;
}

export function readWin32SystemAutoCrlfPureFsSync(options?: {
  platform?: string;
  pathEnv?: string;
  systemGitConfigPathOverride?: string;
}): string | null {
  const effectivePlatform = options?.platform ?? process.platform;
  if (effectivePlatform !== 'win32') {
    return null;
  }
  const useCache = !options?.systemGitConfigPathOverride && !options?.pathEnv && !options?.platform;
  if (useCache && cachedWin32SystemAutoCrlf !== undefined) {
    return cachedWin32SystemAutoCrlf;
  }

  const candidateFiles: string[] = [];
  if (options?.systemGitConfigPathOverride) {
    candidateFiles.push(path.resolve(options.systemGitConfigPathOverride));
  } else {
    const pathEntries = (options?.pathEnv ?? process.env.PATH ?? '')
      .split(path.delimiter)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const dirEntry of pathEntries) {
      const gitExe = path.join(dirEntry, 'git.exe');
      try {
        const st = fs.lstatSync(gitExe);
        if (!st.isSymbolicLink() && st.isFile()) {
          candidateFiles.push(
            path.resolve(dirEntry, '..', 'etc', 'gitconfig'),
            path.resolve(dirEntry, '..', '..', 'etc', 'gitconfig'),
            path.resolve(dirEntry, '..', 'mingw64', 'etc', 'gitconfig'),
          );
          break;
        }
      } catch {
        /* continue searching PATH */
      }
    }
  }

  let detected: string | null = null;
  for (const cfgAbs of candidateFiles) {
    try {
      const parentDir = path.dirname(cfgAbs);
      const baseName = path.basename(cfgAbs);
      const parentStat = fs.lstatSync(parentDir);
      if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        continue;
      }
      const res = readPinnedRegularFileInRootSync(parentDir, baseName, { required: false });
      if (res) {
        detected = parseSystemAutoCrlfFromConfigText(res.bytes.toString('utf8'));
        break;
      }
    } catch {
      /* ignore inaccessible system candidate */
    }
  }

  if (useCache) {
    cachedWin32SystemAutoCrlf = detected;
  }
  return detected;
}

function resolveVerifiedGitConfigRootsSync(startCwd: string): {
  worktreeRoot: string;
  gitAdminDir: string;
  gitCommonDir: string;
} {
  let cur: string;
  try {
    cur = fs.realpathSync.native(startCwd);
  } catch {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'Current directory is not inside a Git worktree. MissionSpec v1 requires Git.',
    );
  }

  const start = cur;
  const roots = (worktreeRoot: string, gitAdminDir: string, gitCommonDir = gitAdminDir) => {
    if (isInsideOrEqualDir(gitAdminDir, start) || isInsideOrEqualDir(gitCommonDir, start)) {
      throw new MissionSpecError('NOT_INITIALIZED', 'Git administrative directories are not working directories.');
    }
    return { worktreeRoot, gitAdminDir, gitCommonDir };
  };
  let worktreeRoot: string | null = null;
  let invalidStandalone: { candidate: string; issue: string } | null = null;
  for (;;) {
    const candidate = path.join(cur, '.git');
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(candidate);
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (code !== 'ENOENT') {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          `Unable to inspect .git entry at "${candidate}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (st !== null) {
      if (st.isSymbolicLink()) {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          `Symbolic link .git entry is not permitted at "${candidate}".`,
        );
      }
      if (st.isDirectory()) {
        const issue = gitAdminLayoutIssueSync(candidate, candidate);
        if (issue) {
          invalidStandalone ??= { candidate, issue };
        } else {
          worktreeRoot = cur;
          break;
        }
      }
      if (!st.isDirectory() && !st.isFile()) {
        throw new MissionSpecError('OPERATION_FAILED', `Invalid .git entry at "${candidate}".`);
      }
      if (st.isFile()) {
        worktreeRoot = cur;
        break;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }

  if (!worktreeRoot) {
    if (invalidStandalone) {
      throw new MissionSpecError('OPERATION_FAILED', `Invalid Git worktree marker at "${invalidStandalone.candidate}": ${invalidStandalone.issue}`);
    }
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'Current directory is not inside a Git worktree. MissionSpec v1 requires Git.',
    );
  }

  const dotGitAbs = resolveSafeWorktreePath(worktreeRoot, '.git');
  const dotGitStat = fs.lstatSync(dotGitAbs);
  if (dotGitStat.isSymbolicLink()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Symbolic link .git entry is not permitted.');
  }

  if (dotGitStat.isDirectory()) {
    const commonDirMarker = path.join(dotGitAbs, 'commondir');
    let markerStat: fs.Stats | null = null;
    try {
      markerStat = fs.lstatSync(commonDirMarker);
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (code !== 'ENOENT') {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          `Unable to inspect .git/commondir: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (markerStat !== null) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        'Standalone .git directory must not delegate via commondir.',
      );
    }
    assertNoSymlinkInAbsoluteChainSync(dotGitAbs, '.git');
    const gitAdminDir = fs.realpathSync.native(dotGitAbs);
    return roots(worktreeRoot, gitAdminDir);
  }

  if (!dotGitStat.isFile()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Unsupported .git entry type.');
  }

  const dotGitRead = readPinnedRegularFileInRootSync(worktreeRoot, '.git', {
    required: true,
    label: '.git',
  });
  const dotGitText = dotGitRead?.bytes.toString('utf8') ?? '';
  const dotGitLines = dotGitText.split(/\r?\n/);
  const gitdirMatch = /^gitdir:[ \t]*(.+)$/.exec(dotGitLines[0] ?? '');
  if (!gitdirMatch?.[1] || gitdirMatch[1].includes('\0') || dotGitLines.slice(1).some((line) => line !== '')) {
    throw new MissionSpecError('OPERATION_FAILED', 'Malformed linked-worktree .git file.');
  }
  const rawAdminDir = resolveRawMarkerPathNoSymlinkSync(
    worktreeRoot,
    gitdirMatch[1],
    'linked worktree gitAdminDir',
  );
  if (!fs.lstatSync(rawAdminDir).isDirectory()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Linked worktree gitdir is not a directory.');
  }
  const gitAdminDir = fs.realpathSync.native(rawAdminDir);

  const adminParent = path.dirname(gitAdminDir);
  const commonCandidate = path.dirname(adminParent);
  const commonDirRead = readPinnedRegularFileInRootSync(gitAdminDir, 'commondir', {
    required: false,
    label: 'commondir',
  });
  const isCommonLayout = (): boolean => {
    if (path.basename(adminParent) !== 'worktrees') return false;
    if (path.basename(commonCandidate).endsWith('.git')) return true;
    if (commonDirRead) return true;
    return gitAdminEntryIssueSync(commonCandidate, 'HEAD') === null &&
      gitAdminEntryIssueSync(commonCandidate, 'objects') === null &&
      gitAdminEntryIssueSync(commonCandidate, 'refs') === null;
  };
  let enclosing: ReturnType<typeof resolveVerifiedGitConfigRootsSync> | null = null;
  const resolveEnclosing = (message: string): ReturnType<typeof resolveVerifiedGitConfigRootsSync> => {
    if (enclosing) return enclosing;
    const parentWorktree = path.dirname(worktreeRoot);
    if (parentWorktree === worktreeRoot) throw new MissionSpecError('OPERATION_FAILED', message);
    enclosing = resolveVerifiedGitConfigRootsSync(parentWorktree);
    return enclosing;
  };
  if (!isCommonLayout()) {
    if (!isRegisteredSubmoduleAdmin(resolveEnclosing('Gitfile target is not an authorized administrative directory.'), gitAdminDir)) {
      throw new MissionSpecError('OPERATION_FAILED', 'Gitfile target is not registered under an enclosing .git/modules directory.');
    }
  }

  if (!commonDirRead) {
    if (!isRegisteredSubmoduleAdmin(resolveEnclosing('Missing commondir in linked worktree.'), gitAdminDir)) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        'Gitfile without commondir is not registered under enclosing .git/modules.',
      );
    }
    verifyGitAdminLayoutSync(gitAdminDir, gitAdminDir);
    return roots(worktreeRoot, gitAdminDir);
  }
  const rawCommonDir = resolveRawMarkerPathNoSymlinkSync(
    gitAdminDir,
    commonDirRead.bytes.toString('utf8'),
    'linked worktree gitCommonDir',
  );
  if (!fs.lstatSync(rawCommonDir).isDirectory()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Linked worktree commondir is not a directory.');
  }
  const gitCommonDir = fs.realpathSync.native(rawCommonDir);

  const expectedWorktreesDir = path.join(gitCommonDir, 'worktrees');
  assertNoSymlinkInAbsoluteChainSync(expectedWorktreesDir, 'gitCommonDir/worktrees');
  if (fs.realpathSync.native(path.dirname(gitAdminDir)) !== fs.realpathSync.native(expectedWorktreesDir)) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Linked worktree gitAdminDir is not registered under gitCommonDir/worktrees.',
    );
  }

  const backlinkRead = readPinnedRegularFileInRootSync(gitAdminDir, 'gitdir', {
    required: true,
    label: 'gitAdminDir/gitdir',
  });
  const resolvedBacklink = resolveRawMarkerPathNoSymlinkSync(
    gitAdminDir,
    backlinkRead?.bytes.toString('utf8') ?? '',
    'linked worktree backlink',
  );
  const backlinkStat = fs.lstatSync(resolvedBacklink);
  if (
    path.basename(resolvedBacklink) !== '.git' ||
    fs.realpathSync.native(path.dirname(resolvedBacklink)) !== worktreeRoot ||
    backlinkStat.dev !== dotGitStat.dev ||
    backlinkStat.ino !== dotGitStat.ino
  ) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Linked worktree gitdir backlink does not reciprocally bind to this worktree.',
    );
  }

  verifyGitAdminLayoutSync(gitAdminDir, gitCommonDir);
  return roots(worktreeRoot, gitAdminDir, gitCommonDir);
}

interface InspectedConfigStamp {
  absPath: string;
  absent?: boolean;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

interface InspectedRepoGitState {
  worktreeRoot: string;
  gitAdminDir: string;
  gitCommonDir: string;
  neutralizationArgs: string[];
  configStamps: InspectedConfigStamp[];
  objectFormat: 'sha1' | 'sha256';
  userName: string | null;
}

function inspectRepositoryGitConfigSync(startCwd: string): InspectedRepoGitState {
  const { worktreeRoot, gitAdminDir, gitCommonDir } = resolveVerifiedGitConfigRootsSync(startCwd);
  const filterNames = new Set<string>();
  const diffNames = new Set<string>();
  const configStamps: InspectedConfigStamp[] = [];
  let hasLocalAutoCrlf = false;
  let worktreeConfigEnabled = false;
  let objectFormat: 'sha1' | 'sha256' = 'sha1';
  let userName = null as string | null;
  let headBranch: string | null | undefined;

  const currentBranch = (): string | null => {
    if (headBranch !== undefined) return headBranch;
    const head = readPinnedRegularFileInRootSync(gitAdminDir, 'HEAD', { required: false, label: 'HEAD' });
    const text = head ? gitRecordText(head.bytes) : '';
    const target = gitSymbolicRef(text);
    if (target === null) { headBranch = null; return headBranch; }
    const ref = resolvePinnedRefOidSync(gitAdminDir, gitCommonDir, target).leafRef;
    headBranch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
    return headBranch;
  };

  const includeIsActive = (condition: string | null, configDir: string): boolean =>
    gitConfigConditionMatches(condition, gitAdminDir, condition?.toLowerCase().startsWith('onbranch:') ? currentBranch() : null, configDir, gitCommonDir);

  const validDriverName = (name: string): boolean =>
    name.length > 0 && !/[\0\r\n=]/.test(name) && !name.startsWith('-');

  const allowedRoots = Array.from(new Set([gitAdminDir, gitCommonDir, worktreeRoot]));
  const resolveRawIncludePath = (
    configDirAbs: string,
    rawIncludeTarget: string,
  ): { root: string; relPosix: string } => {
    const normalizedTarget = rawIncludeTarget.startsWith('./')
      ? rawIncludeTarget.slice(2)
      : rawIncludeTarget;
    if (
      !normalizedTarget ||
      normalizedTarget.includes('\0') ||
      normalizedTarget.includes('\\') ||
      normalizedTarget.startsWith('~') ||
      normalizedTarget.includes('%(') ||
      normalizedTarget.includes('*') ||
      normalizedTarget.includes('?') ||
      path.isAbsolute(normalizedTarget) ||
      /^[A-Za-z]:/.test(normalizedTarget)
    ) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        'Uninspectable Git config include path encountered during read-only observation.',
      );
    }
    const rawParts = normalizedTarget.split('/');
    if (rawParts.some((p) => p === '' || p === '.' || p === '..')) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        'Parent or dot traversal is not permitted in Git config include paths.',
      );
    }
    for (const seg of rawParts) assertSingleBasename(seg, 'git-config include');
    resolveSafeWorktreePath(configDirAbs, normalizedTarget);
    const candidateAbs = path.join(configDirAbs, ...rawParts);
    for (const root of allowedRoots) {
      const rel = path.relative(root, candidateAbs);
      if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
        const relPosix = rel.split(path.sep).join('/');
        resolveSafeWorktreePath(root, relPosix);
        return { root, relPosix };
      }
    }
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Git config include path escapes verified worktree and administrative roots.',
    );
  };

  const inspectConfigAt = (
    root: string,
    relPosix: string,
    required: boolean,
    depth: number,
    activeStack: Set<string>,
    allowEffectiveValues: boolean,
    commonBare = false,
  ): void => {
    if (depth > 8) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git config include nesting exceeds limit.');
    }
    const readRes = readPinnedRegularFileInRootSync(root, relPosix, {
      required,
      label: `git-config:${relPosix}`,
    });
    if (!readRes) {
      configStamps.push({
        absPath: resolveSafeWorktreePath(root, relPosix),
        absent: true,
        dev: 0,
        ino: 0,
        size: 0,
        mtimeMs: 0,
      });
      return;
    }
    configStamps.push({
      absPath: readRes.absPath,
      dev: readRes.stat.dev,
      ino: readRes.stat.ino,
      size: readRes.stat.size,
      mtimeMs: readRes.stat.mtimeMs,
    });
    const fileIdentity = `${readRes.stat.dev}:${readRes.stat.ino}`;
    if (activeStack.has(fileIdentity)) {
      throw new MissionSpecError('OPERATION_FAILED', 'Cyclic Git config include detected.');
    }
    const nextStack = new Set(activeStack);
    nextStack.add(fileIdentity);

    let rawText: string;
    try {
      rawText = FATAL_UTF8_DECODER.decode(readRes.bytes);
    } catch {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Invalid UTF-8 byte sequence in Git configuration "${relPosix}".`,
      );
    }
    const configDirAbs = path.dirname(readRes.absPath);
    let currentSection = '';
    let currentSub: string | null = null;

    for (const line of stripGitConfigCommentAndJoinLogicalLines(rawText)) {
      if (line.startsWith('[')) {
        const secMatch =
          /^\[\s*([A-Za-z0-9-]+)(?:\.([A-Za-z0-9._-]+)|\s+"((?:\\.|[^"\\])*)")?\s*\]$/.exec(line);
        if (!secMatch) {
          throw new MissionSpecError(
            'OPERATION_FAILED',
            'Malformed Git config section header encountered during read-only observation.',
          );
        }
        const secType = (secMatch[1] ?? '').toLowerCase();
        const hasSub = secMatch[2] !== undefined || secMatch[3] !== undefined;
        const secSub = hasSub
          ? secMatch[2] !== undefined
            ? secMatch[2].toLowerCase()
            : (secMatch[3] ?? '').replace(/\\(.)/g, '$1')
          : null;
        currentSection = secType;
        currentSub = secSub;
        if (hasSub && secSub !== null) {
          if (secType === 'filter') {
            if (!validDriverName(secSub)) throw new MissionSpecError('OPERATION_FAILED', 'Invalid Git filter driver name.');
            filterNames.add(secSub);
          } else if (secType === 'diff') {
            if (!validDriverName(secSub)) throw new MissionSpecError('OPERATION_FAILED', 'Invalid Git diff driver name.');
            diffNames.add(secSub);
          }
        }
        continue;
      }

      const eqIdx = line.indexOf('=');
      const rawKey = (eqIdx === -1 ? line : line.slice(0, eqIdx)).trim();
      const rawVal = eqIdx === -1 ? 'true' : unquoteGitConfigValue(line.slice(eqIdx + 1));
      const keyLower = rawKey.toLowerCase();
      const qualifiedKey =
        currentSection && currentSub === null && !rawKey.includes('.')
          ? `${currentSection}.${keyLower}`
          : keyLower;

      if (allowEffectiveValues && qualifiedKey === 'core.worktree') {
        const wtTarget = path.resolve(gitAdminDir, rawVal);
        assertNoSymlinkInAbsoluteChainSync(wtTarget, 'core.worktree');
        if (fs.realpathSync.native(wtTarget) !== worktreeRoot) {
          throw new MissionSpecError('OPERATION_FAILED', 'Conflicting core.worktree configuration escapes verified worktree root.');
        }
      } else if (allowEffectiveValues && !commonBare && qualifiedKey === 'core.bare' && /^(true|yes|on|1)$/i.test(rawVal.trim())) {
        throw new MissionSpecError('OPERATION_FAILED', 'Bare Git repositories are not supported.');
      } else if (allowEffectiveValues && qualifiedKey === 'extensions.refstorage' && rawVal.trim().toLowerCase() !== 'files') {
        throw new MissionSpecError('OPERATION_FAILED', `Unsupported Git extensions.refStorage "${rawVal.trim()}"; MissionSpec v1 requires files ref storage.`);
      } else if (allowEffectiveValues && qualifiedKey === 'extensions.objectformat' && rawVal.trim().toLowerCase() === 'sha256') {
        objectFormat = 'sha256';
      } else if (allowEffectiveValues && qualifiedKey === 'extensions.worktreeconfig' && /^(true|1|yes|on)$/i.test(rawVal.trim())) {
        worktreeConfigEnabled = true;
      } else if (allowEffectiveValues && qualifiedKey === 'core.autocrlf') {
        hasLocalAutoCrlf = true;
      } else if (allowEffectiveValues && qualifiedKey === 'user.name' && !/[\0\r\n]/.test(rawVal)) {
        userName = rawVal.trim();
      }

      const inlineDriverMatch = /^(filter|diff)\.(.+)\.([A-Za-z0-9-]+)$/.exec(
        currentSection && currentSub === null && !rawKey.includes('.')
          ? `${currentSection}.${rawKey}`
          : currentSection && currentSub !== null && !rawKey.includes('.')
            ? `${currentSection}.${currentSub}.${rawKey}`
            : rawKey,
      );
      if (inlineDriverMatch?.[1] && inlineDriverMatch[2]) {
        const kind = inlineDriverMatch[1].toLowerCase();
        const drvName = inlineDriverMatch[2];
        if (!validDriverName(drvName)) throw new MissionSpecError('OPERATION_FAILED', `Invalid Git ${kind} driver name.`);
        if (kind === 'filter') filterNames.add(drvName);
        else diffNames.add(drvName);
      }

      const isConditionalInclude =
        (currentSection === 'includeif' && keyLower === 'path') || /^includeif\..+\.path$/i.test(rawKey);
      const isUnconditionalInclude =
        !isConditionalInclude &&
        ((currentSection === 'include' && currentSub === null && keyLower === 'path') ||
          /^include\.path$/i.test(rawKey));
      if (isConditionalInclude || isUnconditionalInclude) {
        const contained = resolveRawIncludePath(configDirAbs, rawVal);
        const condition = currentSection === 'includeif' ? currentSub : /^includeif\.(.+)\.path$/i.exec(rawKey)?.[1] ?? null;
        inspectConfigAt(
          contained.root,
          contained.relPosix,
          false,
          depth + 1,
          nextStack,
          allowEffectiveValues && (isUnconditionalInclude || includeIsActive(condition, configDirAbs)),
          commonBare,
        );
      }
    }
  };

  inspectConfigAt(gitCommonDir, 'config', false, 0, new Set(), true, gitAdminDir !== gitCommonDir);
  if (gitAdminDir !== gitCommonDir) inspectConfigAt(gitAdminDir, 'config', false, 0, new Set(), false);
  inspectConfigAt(gitAdminDir, 'config.worktree', false, 0, new Set(), worktreeConfigEnabled);

  const neutralizationArgs: string[] = [];
  if (!hasLocalAutoCrlf) {
    const globalAutoCrlf = readGlobalGitAutoCrlfPureFsSync(process.env, { gitDir: gitAdminDir, gitCommonDir }) ?? readWin32SystemAutoCrlfPureFsSync();
    if (globalAutoCrlf) neutralizationArgs.push('-c', `core.autocrlf=${globalAutoCrlf}`);
  }
  for (const name of [...filterNames].sort()) {
    neutralizationArgs.push(
      '-c', `filter.${name}.clean=`,
      '-c', `filter.${name}.smudge=`,
      '-c', `filter.${name}.process=`,
      '-c', `filter.${name}.required=false`,
    );
  }
  for (const name of [...diffNames].sort()) {
    neutralizationArgs.push(
      '-c', `diff.${name}.textconv=`,
      '-c', `diff.${name}.command=`,
      '-c', `diff.${name}.cachetextconv=false`,
    );
  }

  return {
    worktreeRoot,
    gitAdminDir,
    gitCommonDir,
    neutralizationArgs,
    configStamps,
    objectFormat,
    userName,
  };
}

export function indexHasSplitLinkExtension(buf: Buffer, hashLen: 20 | 32): boolean {
  if (buf.length < 12 + hashLen || buf.toString('ascii', 0, 4) !== 'DIRC') return false;
  const ver = buf.readUInt32BE(4);
  const count = buf.readUInt32BE(8);
  const extraHash = hashLen - 20;
  let off = 12;
  const end = buf.length - hashLen;
  for (let i = 0; i < count && off < end; i++) {
    if (off + 62 + extraHash > end) return true;
    const flags = buf.readUInt16BE(off + 60 + extraHash);
    const baseLen = ver >= 3 && (flags & 0x4000) !== 0 ? 64 + extraHash : 62 + extraHash;
    if (ver === 4) {
      off += baseLen;
      while (off < end && (buf[off++]! & 0x80) !== 0) {
        /* advance v4 prefix-compression varint */
      }
      const nul = buf.indexOf(0, off);
      if (nul === -1 || nul >= end) return true;
      off = nul + 1;
    } else {
      const entryStart = off;
      off += baseLen;
      const nul = buf.indexOf(0, off);
      if (nul === -1 || nul >= end) return true;
      off = nul + 1;
      const entryLen = off - entryStart;
      off += (8 - (entryLen % 8)) % 8;
    }
  }
  while (off + 8 <= end) {
    const sig = buf.toString('ascii', off, off + 4);
    const extSize = buf.readUInt32BE(off + 4);
    if (sig === 'link') return true;
    off += 8 + extSize;
  }
  return false;
}

function verifyNoSymlinkUnderRefsSync(gitDirAbs: string): void {
  readPinnedRegularFileInRootSync(gitDirAbs, 'packed-refs', {
    required: false,
    label: 'packed-refs',
  });
  const refsRoot = path.join(gitDirAbs, 'refs');
  const walk = (curAbs: string, isRoot: boolean): void => {
    let dirents: fs.Dirent[];
    try {
      const st = fs.lstatSync(curAbs);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new MissionSpecError('OPERATION_FAILED', 'Invalid refs directory in .git.');
      }
      dirents = fs.readdirSync(curAbs, { withFileTypes: true });
    } catch (err: unknown) {
      if (err instanceof MissionSpecError) throw err;
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (isRoot && code === 'ENOENT') return;
      throw new MissionSpecError('OPERATION_FAILED', 'Unable to inspect .git/refs.');
    }
    for (const ent of dirents) {
      assertSingleBasename(ent.name, 'git refs entry');
      if (ent.isSymbolicLink()) {
        throw new MissionSpecError('OPERATION_FAILED', 'Symbolic link is not permitted inside .git/refs.');
      }
      if (ent.isDirectory()) {
        walk(path.join(curAbs, ent.name), false);
      }
    }
  };
  walk(refsRoot, true);
}

function verifyGitAdminSync(state: InspectedRepoGitState): {
  headRef: string | null;
  headOid: string | null;
} {
  const head = readGitHeadSync(state.gitAdminDir);
  verifyNoSymlinkUnderRefsSync(state.gitCommonDir);
  if (state.gitAdminDir !== state.gitCommonDir) {
    verifyNoSymlinkUnderRefsSync(state.gitAdminDir);
  }
  for (const gitDir of new Set([state.gitAdminDir, state.gitCommonDir])) {
    for (const name of ['info/exclude', 'info/attributes']) {
      readPinnedRegularFileInRootSync(gitDir, name, { required: false, label: name });
    }
  }
  let headRef = head.headRef;
  let headOid = head.headOid;
  if (headRef !== null) {
    const resolved = resolvePinnedRefOidSync(state.gitAdminDir, state.gitCommonDir, headRef);
    headRef = resolved.leafRef;
    headOid = resolved.oid;
  }

  const indexRead = readPinnedRegularFileInRootSync(state.gitAdminDir, 'index', {
    required: false,
    label: 'index',
  });
  if (
    indexRead !== null &&
    indexHasSplitLinkExtension(indexRead.bytes, state.objectFormat === 'sha256' ? 32 : 20)
  ) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Split-index Git layout is not supported for zero-write read-only observation.',
    );
  }

  const objectsDir = path.join(state.gitCommonDir, 'objects');
  assertNoSymlinkInAbsoluteChainSync(objectsDir, 'git objects directory');
  if (!fs.lstatSync(objectsDir).isDirectory()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Git objects path is not a directory.');
  }
  return { headRef, headOid };
}

function verifyGitAdminAndObjectStoreSync(state: InspectedRepoGitState): {
  headRef: string | null;
  headOid: string | null;
} {
  const head = verifyGitAdminSync(state);
  verifyObjectStoreSync(state.gitCommonDir);
  return head;
}

function verifyConfigStampsUnchangedSync(stamps: readonly InspectedConfigStamp[]): void {
  for (const s of stamps) {
    if (s.absent) {
      try {
        fs.lstatSync(s.absPath);
        throw new MissionSpecError(
          'OPERATION_FAILED',
          'Previously absent Git config include appeared concurrently during read-only observation.',
        );
      } catch (err: unknown) {
        if (err instanceof MissionSpecError) throw err;
        const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
        if (code !== 'ENOENT') {
          throw new MissionSpecError('OPERATION_FAILED', 'Unable to recheck absent Git config include.');
        }
      }
      continue;
    }
    const cur = fs.lstatSync(s.absPath);
    if (cur.isSymbolicLink() || !cur.isFile() || cur.dev !== s.dev || cur.ino !== s.ino || cur.size !== s.size || cur.mtimeMs !== s.mtimeMs) {
      throw new MissionSpecError('OPERATION_FAILED', 'Repository Git configuration changed concurrently during read-only observation.');
    }
  }
}

function resolvePinnedRefOidSync(
  gitAdminDir: string,
  gitCommonDir: string,
  startRef: string,
  chain?: string[],
): { leafRef: string; oid: string | null } {
  let curRef = startRef;
  const packedOid = (ref: string): string | null => {
    const packed = readPinnedRegularFileInRootSync(gitCommonDir, 'packed-refs', { required: false });
    if (packed) for (const raw of decodeGitPathname(packed.bytes).split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw, sep = line.indexOf(' ');
      if (line && !line.startsWith('#') && !line.startsWith('^') && sep > 0 && line.slice(sep + 1) === ref) {
        const oid = line.slice(0, sep).toLowerCase();
        if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(oid)) return oid;
      }
    }
    return null;
  };
  for (let depth = 0; depth < 5; depth++) {
    if (!isValidGitSymbolicRef(curRef)) {
      throw new MissionSpecError('OPERATION_FAILED', `Invalid symbolic ref "${curRef}" in HEAD.`);
    }
    chain?.push(curRef);
    const adminRef = readPinnedRegularFileInRootSync(gitAdminDir, curRef, { required: false });
    const commonRef = gitCommonDir !== gitAdminDir ? readPinnedRegularFileInRootSync(gitCommonDir, curRef, { required: false }) : adminRef;
    const privateRef = /^refs\/(?:bisect|worktree|rewritten)(?:\/|$)/.test(curRef);
    if (!privateRef && !commonRef) { const oid = packedOid(curRef); if (oid) return { leafRef: curRef, oid }; }
    const selected = privateRef ? adminRef : commonRef;
    if (selected) {
      const val = gitRecordText(selected.bytes), target = gitSymbolicRef(val);
      if (target !== null) { curRef = target; continue; }
      if (/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(val)) return { leafRef: curRef, oid: val.toLowerCase() };
      throw new MissionSpecError('OPERATION_FAILED', `Malformed Git ref content in "${curRef}".`);
    }
    const oid = privateRef ? null : packedOid(curRef);
    if (oid) return { leafRef: curRef, oid };
    return { leafRef: curRef, oid: null };
  }
  throw new MissionSpecError('OPERATION_FAILED', 'Symbolic ref indirection limit exceeded.');
}

function parseUserNameFromConfigText(rawConfigText: string): string | null {
  let currentSection = '';
  let resolved: string | null = null;
  try {
    for (const line of stripGitConfigCommentAndJoinLogicalLines(rawConfigText)) {
      if (line.startsWith('[')) {
        const secMatch = /^\[\s*([A-Za-z0-9-]+)(?:\.([A-Za-z0-9._-]+)|\s+"((?:\\.|[^"\\])*)")?\s*\]$/.exec(line);
        currentSection = secMatch && !secMatch[2] && secMatch[3] === undefined ? (secMatch[1] ?? '').toLowerCase() : '';
        continue;
      }
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const rawKey = line.slice(0, eqIdx).trim().toLowerCase();
      const rawVal = unquoteGitConfigValue(line.slice(eqIdx + 1)).trim();
      if ((currentSection === 'user' && rawKey === 'name') || rawKey === 'user.name') {
        resolved = rawVal && !/[\0\r\n]/.test(rawVal) ? rawVal : null;
      }
    }
  } catch {
    return null;
  }
  return resolved;
}

function readGlobalGitConfigValuePureFsSync(
  key: string,
  parser: (text: string) => string | null,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  context: { gitDir?: string; gitCommonDir?: string } = {},
): string | null {
  let resolved: string | null = null;
  const candidates: string[] = [];
  const home = sourceEnv.HOME?.trim() || sourceEnv.USERPROFILE?.trim() || os.homedir();
  const xdg = sourceEnv.XDG_CONFIG_HOME?.trim();
  if (xdg && path.isAbsolute(xdg)) candidates.push(path.join(xdg, 'git', 'config'));
  else if (home && path.isAbsolute(home)) candidates.push(path.join(home, '.config', 'git', 'config'));
  if (home && path.isAbsolute(home)) candidates.push(path.join(home, '.gitconfig'));

  const roots = [...new Set([home, xdg].filter((root): root is string => !!root && path.isAbsolute(root)))];
  const branch = (): string | null => {
    if (!context.gitDir) return null;
    const head = readPinnedRegularFileInRootSync(context.gitDir, 'HEAD', { required: false, label: 'HEAD' });
    const text = head ? gitRecordText(head.bytes) : '';
    const target = gitSymbolicRef(text);
    if (target === null) return null;
    const ref = resolvePinnedRefOidSync(context.gitDir, context.gitCommonDir ?? context.gitDir, target).leafRef;
    return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
  };
  const read = (cfgPath: string, depth: number, seen: Set<string>): void => {
    if (depth > 8) return;
    const root = roots.find((r) => isInsideOrEqualDir(r, cfgPath));
    if (!root) return;
    const rel = path.relative(root, cfgPath).split(path.sep).join('/');
    const res = readPinnedRegularFileInRootSync(root, rel, { required: false, label: 'global git config' });
    if (!res) return;
    const id = `${res.stat.dev}:${res.stat.ino}`;
    if (seen.has(id)) return;
    const next = new Set(seen); next.add(id);
    const text = res.bytes.toString('utf8');
    let section = '', sub: string | null = null, header = '';
    for (const line of stripGitConfigCommentAndJoinLogicalLines(text)) {
      if (line.startsWith('[')) {
        const m = /^\[\s*([A-Za-z0-9-]+)(?:\.([A-Za-z0-9._-]+)|\s+"((?:\\.|[^"\\])*)")?\s*\]$/.exec(line);
        section = m?.[1]?.toLowerCase() ?? '';
        sub = m?.[2] ?? m?.[3]?.replace(/\\(.)/g, '$1') ?? null;
        header = line; continue;
      }
      const eq = line.indexOf('='), name = (eq < 0 ? line : line.slice(0, eq)).trim().toLowerCase();
      const qualified = section && sub === null && !name.includes('.') ? `${section}.${name}` : name;
      if (qualified === key) {
        resolved = parser(`${header}\n${line}`);
        continue;
      }
      if (qualified !== 'include.path' && qualified !== 'includeif.path' && !(section === 'includeif' && name === 'path')) continue;
      if (qualified === 'includeif.path' || section === 'includeif') {
        if (!gitConfigConditionMatches(sub, context.gitDir ?? '', branch(), path.dirname(cfgPath), context.gitCommonDir)) continue;
      }
      const raw = unquoteGitConfigValue(eq < 0 ? '' : line.slice(eq + 1));
      if (!raw || raw.includes('\0') || raw.split(/[\\/]/).some((s) => s === '..')) continue;
      const target = raw.startsWith('~/') ? path.join(home, raw.slice(2)) : path.isAbsolute(raw) ? raw : path.resolve(path.dirname(cfgPath), raw);
      read(target, depth + 1, next);
    }
  };
  for (const cfgPath of candidates) {
    try {
      read(cfgPath, 0, new Set());
    } catch {
      /* ignore inaccessible global config */
    }
  }
  return resolved;
}

export function readGlobalGitUserNamePureFsSync(sourceEnv: NodeJS.ProcessEnv = process.env, context?: { gitDir?: string; gitCommonDir?: string }): string | null {
  return readGlobalGitConfigValuePureFsSync('user.name', parseUserNameFromConfigText, sourceEnv, context);
}

export function readGlobalGitAutoCrlfPureFsSync(sourceEnv: NodeJS.ProcessEnv = process.env, context?: { gitDir?: string; gitCommonDir?: string }): string | null {
  return readGlobalGitConfigValuePureFsSync('core.autocrlf', parseSystemAutoCrlfFromConfigText, sourceEnv, context);
}

async function streamNulGitlinkRecords(
  state: InspectedRepoGitState,
  subArgs: readonly string[],
  disallowedRoots: readonly string[],
  allowExitFailure = false,
  trackedPaths?: Set<string>,
): Promise<Array<{ oid: string; stage: number; relPath: string; skipWorktree: boolean }>> {
  verifyGitAdminAndObjectStoreSync(state);
  const trustedGit = resolveTrustedGitExecutableSync(disallowedRoots);
  const gitArgs = [
    ...OBSERVATIONAL_GIT_CONFIG_ARGS,
    ...state.neutralizationArgs,
    `--git-dir=${state.gitAdminDir}`,
    `--work-tree=${state.worktreeRoot}`,
    ...subArgs,
  ];
  const env = createObservationalGitEnv({ ...process.env, PATH: trustedGit.safePathEnv });
  const gitlinks: Array<{ oid: string; stage: number; relPath: string; skipWorktree: boolean }> = [];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(trustedGit.gitExecutablePath, gitArgs, {
      cwd: state.worktreeRoot,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let carry = Buffer.alloc(0);
    let stderrText = '';
    let failed = false;
    const fail = (err: unknown): void => { if (!failed) { failed = true; child.kill(); reject(err); } };
    const consumeRecord = (recBuf: Buffer) => {
      const raw = gitOutputText(recBuf, true);
      const tagged = /^[HSMRCK?] /.test(raw);
      const skipWorktree = raw.startsWith('S ');
      const rec = tagged ? raw.slice(2) : raw;
      const tabIdx = rec.indexOf('\t');
      if (tabIdx <= 0) return;
      const meta = rec.slice(0, tabIdx).trim().split(/\s+/);
      const subRelPath = rec.slice(tabIdx + 1);
      if (trackedPaths && subRelPath && meta[0] !== '160000') trackedPaths.add(subRelPath);
      if (meta[0] === '160000' && subRelPath) {
        const isLsTree = meta[1] === 'commit';
        const oid = (isLsTree ? meta[2] : meta[1])?.toLowerCase() ?? '';
        const stage = isLsTree ? 0 : Number.parseInt(meta[2] ?? '0', 10);
        if (oid) gitlinks.push({ oid, stage, relPath: subRelPath, skipWorktree });
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (failed) return;
      try {
        let buf = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
        let nulIdx = buf.indexOf(0);
        while (nulIdx !== -1) {
          consumeRecord(buf.subarray(0, nulIdx));
          buf = buf.subarray(nulIdx + 1);
          nulIdx = buf.indexOf(0);
        }
        if (buf.length > 1024 * 1024) throw new MissionSpecError('OPERATION_FAILED', 'Oversized record in git stream.');
        carry = Buffer.from(buf);
      } catch (err) { fail(err); }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 4096) stderrText += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (failed) return;
      if (code !== 0) {
        if (allowExitFailure) {
          resolve();
          return;
        }
        reject(new MissionSpecError('OPERATION_FAILED', `git ${subArgs[0]} failed: ${stderrText.trim()}`));
        return;
      }
      if (carry.length > 0) { try { consumeRecord(carry); } catch (err) { fail(err); return; } }
      resolve();
    });
  });

  verifyConfigStampsUnchangedSync(state.configStamps);
  return gitlinks;
}

/** Returns root-relative staged and working gitlinks; shares only nested traversals. */
export async function detectSubmoduleGitlinkDrift(
  worktreeRoot: string,
  inheritedDisallowedRoots: readonly string[] = [],
  reuseCompleted = false,
): Promise<SubmoduleGitlinkDrift> {
  return withGitObservationScope(() => {
    const state = inspectRepositoryGitConfigSync(worktreeRoot);
    const scope = observationScopes.getStore()!;
    const key = JSON.stringify([state.worktreeRoot, state.gitAdminDir, state.gitCommonDir]);
    const disallowed = Array.from(
      new Set([...inheritedDisallowedRoots, state.worktreeRoot, state.gitAdminDir, state.gitCommonDir]),
    );
    const roots = new Set(disallowed.map((root) => path.resolve(root)));
    const entries = scope.submoduleDrift.get(key) ?? [];
    const operation = driftOperations.getStore()!;
    // Reuse only traversals that excluded these Git executable roots.
    const cached = entries.find((entry) => [...roots].every((root) => entry.disallowed.has(root)) &&
      entry.root === operation.root && operation.started <= entry.started &&
      (entry.active || entry.owner !== operation.started || reuseCompleted));
    const copy = (drift: SubmoduleGitlinkDrift): SubmoduleGitlinkDrift => ({ stagedPaths: [...drift.stagedPaths], workingPaths: [...drift.workingPaths], dirtyPaths: [...drift.dirtyPaths], gitPaths: [...drift.gitPaths], skipWorktreePaths: [...drift.skipWorktreePaths] });
    if (cached) return cached.pending.then(copy);
    const entry: CachedSubmoduleDrift = { disallowed: roots, root: operation.root, started: ++scope.sequence, owner: operation.started, active: true, pending: Promise.resolve({ stagedPaths: [], workingPaths: [], dirtyPaths: [], gitPaths: [], skipWorktreePaths: [] }) };
    entry.pending = detectSubmoduleGitlinkDriftWithinScope(state, disallowed).then((drift) => {
      entry.active = false;
      return drift;
    }, (err: unknown) => {
      entry.active = false;
      const index = entries.indexOf(entry);
      if (index !== -1) entries.splice(index, 1);
      if (entries.length === 0) scope.submoduleDrift.delete(key);
      throw err;
    });
    const pending = entry.pending;
    entries.push(entry);
    scope.submoduleDrift.set(key, entries);
    return pending.then(copy);
  }, worktreeRoot, !reuseCompleted);
}

export async function detectSubmoduleGitlinkDriftPaths(worktreeRoot: string, inheritedDisallowedRoots: readonly string[] = []): Promise<string[]> {
  return (await detectSubmoduleGitlinkDrift(worktreeRoot, inheritedDisallowedRoots)).dirtyPaths;
}

async function detectSubmoduleGitlinkDriftWithinScope(
  state: InspectedRepoGitState,
  disallowed: readonly string[],
): Promise<SubmoduleGitlinkDrift> {
  const headSha = await resolveHeadSha(state.worktreeRoot, disallowed);
  const operation = driftOperations.getStore();
  const nested = !!operation && !sameGitWorktreeRoot(state.worktreeRoot, operation.root);
  const trackedPaths = dirtyPathVerifications.getStore() ? new Set<string>() : undefined;
  const [indexGitlinks, headGitlinks] = await Promise.all([
    streamNulGitlinkRecords(state, ['ls-files', '--stage', '-t', '-z'], disallowed, false, trackedPaths),
    headSha
      ? streamNulGitlinkRecords(state, ['ls-tree', '-r', '-z', 'HEAD'], disallowed)
      : Promise.resolve([]),
  ]);
  if (trackedPaths) {
    registerGitAdminObservations(state);
    registerTrackedWorkingPaths(state.worktreeRoot, trackedPaths, nested);
  }
  if (indexGitlinks.length === 0 && headGitlinks.length === 0) return { stagedPaths: [], workingPaths: [], dirtyPaths: [], gitPaths: [], skipWorktreePaths: [] };

  const staged = new Set<string>(), working = new Set<string>(), gitPaths = new Set<string>();
  const headByPath = new Map<string, string>();
  for (const h of headGitlinks) headByPath.set(h.relPath, h.oid);
  const indexStage0ByPath = new Map<string, string>();
  const skipWorktreePaths = new Set<string>();
  for (const idx of indexGitlinks) {
    if (idx.stage > 0) staged.add(idx.relPath);
    else {
      indexStage0ByPath.set(idx.relPath, idx.oid);
      if (idx.skipWorktree) skipWorktreePaths.add(idx.relPath);
    }
  }
  for (const [relPath, headOid] of headByPath) {
    if (indexStage0ByPath.get(relPath) !== headOid) staged.add(relPath);
  }
  for (const [relPath] of indexStage0ByPath) {
    if (!headByPath.has(relPath)) staged.add(relPath);
  }

  for (const [subRelPath, expectedOid] of indexStage0ByPath) {
    const subDir = resolveWorktreeObservationPath(state.worktreeRoot, subRelPath);
    if (!subDir) { working.add(subRelPath); continue; }
    let subPathStat: fs.Stats | null = null;
    try {
      subPathStat = fs.lstatSync(subDir);
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (code === 'ENOENT') {
        registerUninitializedGitlink(subDir);
        if (!skipWorktreePaths.has(subRelPath)) working.add(subRelPath);
        continue;
      }
      throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect submodule path "${subRelPath}".`);
    }
    if (!subPathStat.isDirectory() || subPathStat.isSymbolicLink()) {
      working.add(subRelPath);
      continue;
    }

    let subDotGitStat: fs.Stats | null = null;
    try {
      subDotGitStat = fs.lstatSync(gitMarkerPath(state.worktreeRoot, subRelPath));
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (code !== 'ENOENT') {
        throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect submodule "${subRelPath}" .git.`);
      }
    }
    if (!subDotGitStat) {
      registerUninitializedGitlink(subDir);
      if (fs.readdirSync(subDir).length > 0) working.add(subRelPath);
      continue;
    }
    if (subDotGitStat.isSymbolicLink()) {
      throw new MissionSpecError('OPERATION_FAILED', `Symbolic link .git in submodule "${subRelPath}" is not permitted.`);
    }
    gitPaths.add(subRelPath);

    const subState = inspectRepositoryGitConfigSync(subDir);
    if (!sameGitWorktreeRoot(subState.worktreeRoot, subDir)) { working.add(subRelPath); continue; }
    const subDisallowed = Array.from(
      new Set([...disallowed, subState.worktreeRoot, subState.gitAdminDir, subState.gitCommonDir]),
    );
    const subHeadRead = readPinnedRegularFileInRootSync(subState.gitAdminDir, 'HEAD', {
      required: true,
      label: `${subRelPath}/HEAD`,
    });
    const headText = gitRecordText(subHeadRead!.bytes), target = gitSymbolicRef(headText);
    const actualOid = target !== null
      ? resolvePinnedRefOidSync(subState.gitAdminDir, subState.gitCommonDir, target).oid
      : /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(headText)
        ? headText.toLowerCase()
        : null;
    if (!actualOid || actualOid !== expectedOid) {
      working.add(subRelPath);
      continue;
    }

    const managed = observeManagedSkills(subDir), managedObservations = new Map<string, ManagedPathObservation>();
    const ignored = dirtyPathVerifications.getStore() ? await listIgnoredGitDirectories(subDir, subDisallowed) : new Set<string>();
    const membership = dirtyPathVerifications.getStore() ? directoryMembership(subDir, ignored) : null;
    if (dirtyPathVerifications.getStore()) {
      registerGitObservation(`managed:${subDir}`, () => verifyManagedSkills(subDir, managed));
      registerGitObservation(`managed-paths:${subDir}`, () => verifyManagedPaths(subDir, managedObservations));
    }
    const nestedDrift = await detectSubmoduleGitlinkDrift(subDir, subDisallowed, true);
    const subStatus = await runGit(
      subDir,
      ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all'],
      { disallowedRoots: subDisallowed },
    );
    if (membership) registerDirectoryMembership(subDir, membership, subStatus.stdout, subDisallowed, ignored);
    const records = parseGitStatusV1(subStatus.stdout).filter((record) =>
      !isMissionSpecMetadata(record.path) || !!record.original && !isMissionSpecMetadata(record.original),
    );
    const cleanLfs = await findCleanLfsWorkingPaths(
      subDir,
      records.filter((record) => record.xy[0] === ' ' && record.xy[1] === 'M').map((record) => record.path),
    );
    let dirty = false;
    for (const record of records) {
      if (cleanLfs.has(record.path) || record.xy === '??' && isCleanManagedSkillPath(subDir, record.path, managed.hashes, managedObservations)) continue;
      dirty = true;
    }
    const nested = nestedDrift.dirtyPaths.filter((p) => !isMissionSpecMetadata(p));
    verifyManagedSkills(subDir, managed);
    verifyManagedPaths(subDir, managedObservations);
    if (dirty || nested.length > 0) working.add(subRelPath);
  }
  return { stagedPaths: [...staged], workingPaths: [...working], dirtyPaths: [...new Set([...staged, ...working])], gitPaths: [...gitPaths], skipWorktreePaths: [...skipWorktreePaths] };
}

export function runGit(
  cwd: string,
  args: readonly string[],
  options?: GitRunOptions & { binary?: false },
): Promise<GitExecResult>;
export function runGit(
  cwd: string,
  args: readonly string[],
  options: GitRunOptions & { binary: true },
): Promise<{ stdout: Buffer; stderr: string; exitCode: number }>;
export async function runGit(
  cwd: string,
  args: readonly string[],
  options?: GitRunOptions,
): Promise<{ stdout: string | Buffer; stderr: string; exitCode: number }> {
  let state: InspectedRepoGitState;
  try {
    state = inspectRepositoryGitConfigSync(cwd);
  } catch (err: unknown) {
    if (err instanceof MissionSpecError && err.code === 'NOT_INITIALIZED' && options?.allowFailure) {
      return { stdout: options.binary ? Buffer.alloc(0) : '', stderr: err.message, exitCode: 128 };
    }
    throw err;
  }

  verifyGitAdminAndObjectStoreSync(state);
  const trustedGit = resolveTrustedGitExecutableSync([
    ...(options?.disallowedRoots ?? []),
    state.worktreeRoot,
    state.gitAdminDir,
    state.gitCommonDir,
  ]);
  const restArgs = args[0] === '--no-optional-locks' ? args.slice(1) : args;
  const pathname = restArgs.some((arg) => ['status', 'ls-files', 'ls-tree', 'check-attr', '--name-only'].includes(arg));
  const gitArgs = [
    ...OBSERVATIONAL_GIT_CONFIG_ARGS,
    ...state.neutralizationArgs,
    `--git-dir=${state.gitAdminDir}`,
    `--work-tree=${state.worktreeRoot}`,
    ...restArgs,
  ];
  const env = createObservationalGitEnv({ ...process.env, PATH: trustedGit.safePathEnv });

  try {
    verifyConfigStampsUnchangedSync(state.configStamps);
    const execOptions = {
      cwd: state.worktreeRoot,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      env,
    };
    const output = options?.input === undefined && !options?.binary && !pathname
      ? await execFileAsync(trustedGit.gitExecutablePath, gitArgs, { ...execOptions, encoding: 'utf8' })
      : await execFileWithInputAsync(trustedGit.gitExecutablePath, gitArgs, execOptions, options?.input);
    verifyConfigStampsUnchangedSync(state.configStamps);
    return { stdout: options?.binary ? gitOutputBuffer(output.stdout) : gitOutputText(output.stdout, pathname), stderr: gitOutputText(output.stderr), exitCode: 0 };
  } catch (err: unknown) {
    if (err instanceof MissionSpecError) throw err;
    verifyConfigStampsUnchangedSync(state.configStamps);
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; code?: number | string };
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    if (options?.allowFailure) {
      return { stdout: options.binary ? gitOutputBuffer(e.stdout) : gitOutputText(e.stdout, pathname), stderr: gitOutputText(e.stderr), exitCode };
    }
    throw new MissionSpecError(
      'OPERATION_FAILED',
      `Git command "git ${args.join(' ')}" failed: ${(gitOutputText(e.stderr) || String(err)).trim()}`,
    );
  }
}

export function parseGitStatusV1(stdout: string): Array<{ xy: string; path: string; original?: string }> {
  const records: Array<{ xy: string; path: string; original?: string }> = [];
  const tokens = stdout.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.length < 4) continue;
    const xy = token.slice(0, 2), rawPath = token.slice(3);
    const relPath = xy === '??' && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
    if (!relPath) continue;
    if (xy.includes('R') || xy.includes('C')) {
      const original = tokens[++i];
      records.push({ xy, path: relPath, ...(original ? { original } : {}) });
    } else records.push({ xy, path: relPath });
  }
  return records;
}

export function isGitExecutableMode(mode: number): boolean {
  return (mode & 0o100) !== 0;
}

export function workingPathStamp(absPath: string): string | null {
  try {
    const stat = fs.lstatSync(absPath, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}${stat.isSymbolicLink() ? `:${fs.readlinkSync(absPath)}` : ''}`;
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function gitAdminObservationChecks(state: InspectedRepoGitState): Map<string, () => void> {
  const checks = new Map<string, () => void>();
  const marker = gitMarkerPath(state.worktreeRoot);
  const binding = () => {
    const id = directoryIdentityStamp(marker);
    if (!id || !fs.lstatSync(marker).isFile()) return id;
    const file = readPinnedRegularFileInRootSync(state.worktreeRoot, '.git', { required: true, hashOnly: true });
    const { gitAdminDir, gitCommonDir } = resolveVerifiedGitConfigRootsSync(state.worktreeRoot);
    if (gitAdminDir !== state.gitAdminDir || gitCommonDir !== state.gitCommonDir) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git administrative binding changed during observation.');
    }
    return `${id}:${file!.sha256}:${directoryIdentityStamp(gitAdminDir)}`;
  };
  const initial = binding();
  checks.set(`marker:${marker}`, () => {
    if (!initial || binding() !== initial) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule marker changed during observation.');
  });
  const index = gitIndexStampSync(state.gitAdminDir);
  checks.set(`index:${state.gitAdminDir}`, () => {
    if (gitIndexStampSync(state.gitAdminDir) !== index) throw new MissionSpecError('OPERATION_FAILED', 'Git index or working tree changed during Git observation.');
  });
  const checkout = () => {
    const { headRef, headOid } = readGitHeadSync(state.gitAdminDir);
    const chain: string[] = [];
    const oid = headRef === null ? headOid : resolvePinnedRefOidSync(state.gitAdminDir, state.gitCommonDir, headRef, chain).oid;
    return JSON.stringify([chain, oid]);
  };
  const baseline = checkout();
  checks.set(`checkout:${state.gitAdminDir}`, () => {
    if (checkout() !== baseline) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule checkout changed during Git observation.');
  });
  for (const gitDir of new Set([state.gitAdminDir, state.gitCommonDir])) {
    checks.set(`layout:${gitDir}`, () => verifyNoSymlinkUnderRefsSync(gitDir));
    for (const name of ['info/exclude', 'info/attributes']) {
      const digest = () => readPinnedRegularFileInRootSync(gitDir, name, { required: false, hashOnly: true })?.sha256;
      const initialDigest = digest();
      checks.set(`${name}:${gitDir}`, () => {
        if (digest() !== initialDigest) throw new MissionSpecError('OPERATION_FAILED', `Git submodule ${name} changed during observation.`);
      });
    }
  }
  checks.set(`config:${state.gitAdminDir}`, () => verifyConfigStampsUnchangedSync(state.configStamps));
  return checks;
}

function registerGitAdminObservations(state: InspectedRepoGitState): void {
  for (const [key, check] of gitAdminObservationChecks(state)) registerGitObservation(key, check);
}

export function captureGitAdminObservationsSync(worktreeRoot: string, expectedAdmin: string): () => void {
  const state = inspectRepositoryGitConfigSync(worktreeRoot);
  if (state.worktreeRoot !== worktreeRoot || state.gitAdminDir !== expectedAdmin) {
    throw new MissionSpecError('OPERATION_FAILED', 'Git submodule binding changed during snapshot.');
  }
  const checks = gitAdminObservationChecks(state);
  return () => { for (const check of checks.values()) check(); };
}

function directoryIdentityStamp(abs: string): string | null {
  try {
    const stat = fs.lstatSync(abs, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.mode}`;
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function registerDirectoryIdentity(abs: string): void {
  const stamp = directoryIdentityStamp(abs);
  registerGitObservation(`directory:${abs}`, () => {
    if (directoryIdentityStamp(abs) !== stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during dirty-path observation.');
  });
}

function registerTrackedWorkingPaths(worktreeRoot: string, paths: Set<string>, nested: boolean): void {
  registerDirectoryIdentity(worktreeRoot);
  for (const rel of paths) {
    if (isMissionSpecMetadata(rel)) continue;
    const abs = resolveWorktreeObservationPath(worktreeRoot, rel);
    if (!abs) continue;
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) registerDirectoryIdentity(path.join(worktreeRoot, ...parts.slice(0, i)));
    const stamp = workingPathStamp(abs);
    registerGitObservation(`working:${worktreeRoot}:${rel}`, () => {
      const current = resolveWorktreeObservationPath(worktreeRoot, rel);
      if (!current || workingPathStamp(current) !== stamp) throw new MissionSpecError('OPERATION_FAILED',
        `Git ${nested ? 'submodule' : 'index or'} working tree changed during dirty-path observation.`);
    });
  }
}

export async function listIgnoredGitDirectories(worktreeRoot: string, disallowed: readonly string[] = []): Promise<Set<string>> {
  const result = await runGit(worktreeRoot, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { disallowedRoots: disallowed });
  return new Set(result.stdout.split('\0').filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)));
}

export function isMissionSpecMetadata(rel: string): boolean {
  return rel === '.missionspec' || rel.startsWith('.missionspec/');
}

export function gitMarkerPath(root: string, relative = ''): string {
  const marker = resolveWorktreeObservationPath(root, relative ? `${relative}/.git` : '.git');
  if (!marker) throw new MissionSpecError('INVALID_PATH', 'Git marker parent changed during observation.');
  return marker;
}

export function directoryMembership(worktreeRoot: string, ignored = new Set<string>(), stamps?: Map<string, string | null>): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const hasGitMarker = (child: string): boolean => {
    try { fs.lstatSync(gitMarkerPath(worktreeRoot, child)); return true; }
    catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
      throw err;
    }
  };
  const walk = (rel: string): void => {
    const abs = rel ? resolveSafeWorktreePath(worktreeRoot, rel) : worktreeRoot;
    if (stamps || dirtyPathVerifications.getStore()) for (const name of ['.gitignore', '.gitattributes']) {
      const file = resolveWorktreeObservationPath(worktreeRoot, rel ? `${rel}/${name}` : name);
      if (!file) continue;
      const stamp = workingPathStamp(file);
      if (stamps) stamps.set(file, stamp);
      else registerGitObservation(`rule:${file}`, () => {
        if (workingPathStamp(file) !== stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git working tree changed during rule observation.');
      });
    }
    const entries = fs.readdirSync(abs, { withFileTypes: true, encoding: 'buffer' })
      .map((entry) => ({ name: decodeGitPathname(entry.name), kind: entry.isSymbolicLink() ? 'l' : entry.isDirectory() ? 'd' : 'f' }))
      .filter((entry) => entry.name !== '.git' && !isMissionSpecMetadata(rel ? `${rel}/${entry.name}` : entry.name) &&
        !(entry.kind === 'd' && ignored.has(rel ? `${rel}/${entry.name}` : entry.name)))
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    result.set(rel, entries.map((entry) => `${entry.kind}:${entry.name}`));
    for (const entry of entries) if (entry.kind === 'd') {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (!hasGitMarker(child)) walk(child);
    }
  };
  walk('');
  return result;
}

export function sameDirectoryMembership(a: Map<string, string[]>, b: Map<string, string[]>): boolean {
  return a.size === b.size && [...a].every(([rel, names]) => {
    const other = b.get(rel);
    return !!other && names.length === other.length && names.every((name, index) => name === other[index]);
  });
}

export function relevantGitStatusV1(stdout: string): string {
  return parseGitStatusV1(stdout)
    .filter((record) => !isMissionSpecMetadata(record.path) || !!record.original && !isMissionSpecMetadata(record.original))
    .map((record) => JSON.stringify([record.xy, record.path, record.original ?? null]))
    .sort()
    .join('\0');
}

export function registerDirectoryMembership(worktreeRoot: string, baseline: Map<string, string[]>, baselineStatus: string, disallowed: readonly string[], ignored: Set<string>): void {
  registerGitObservation(`membership:${worktreeRoot}`, () => {
    const current = directoryMembership(worktreeRoot, ignored);
    if (sameDirectoryMembership(baseline, current)) return;
    return (async () => {
      ignored = await listIgnoredGitDirectories(worktreeRoot, disallowed);
      const finalMembership = directoryMembership(worktreeRoot, ignored);
      if (sameDirectoryMembership(baseline, finalMembership)) return;
      const final = await runGit(worktreeRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all'], { disallowedRoots: disallowed });
      if (relevantGitStatusV1(baselineStatus) !== relevantGitStatusV1(final.stdout)) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule working tree changed during dirty-path observation.');
      baseline = finalMembership;
    })();
  });
}

function registerUninitializedGitlink(subDir: string): void {
  if (!dirtyPathVerifications.getStore()) return;
  const membership = (): string | null => {
    try {
      const stat = fs.lstatSync(subDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return `type:${stat.mode}`;
      return `dir:${fs.readdirSync(subDir, { encoding: 'buffer' }).map(decodeGitPathname).sort().join('\0')}`;
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
      throw err;
    }
  };
  const baseline = membership();
  registerGitObservation(`uninitialized:${subDir}`, () => {
    if (membership() !== baseline) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during dirty-path observation.');
  });
}

export interface ManagedPathObservation { stamp: string; sha256: string }
export interface ManagedSkillState { hashes: Map<string, string>; stamp: string | null; sha256: string | null }

function regularObservationFile(abs: string): boolean {
  try { return fs.lstatSync(abs).isFile(); }
  catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
    throw err;
  }
}

export function sameGitWorktreeRoot(actual: string, expected: string): boolean {
  const a = fs.realpathSync.native(actual), b = fs.realpathSync.native(expected);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function observeManagedSkills(worktreeRoot: string): ManagedSkillState {
  const hashes = new Map<string, string>();
  const rel = '.missionspec/managed-skills.json', abs = resolveSafeWorktreePath(worktreeRoot, rel);
  const before = workingPathStamp(abs);
  if (!before) return { hashes, stamp: null, sha256: null };
  if (!regularObservationFile(abs)) {
    if (workingPathStamp(abs) !== before) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during Git observation.');
    return { hashes, stamp: before, sha256: null };
  }
  const read = readPinnedRegularFileInRootSync(worktreeRoot, rel, { required: false, label: rel });
  const stamp = workingPathStamp(abs);
  if (stamp !== before || !read) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during Git observation.');
  const sha256 = crypto.createHash('sha256').update(read.bytes).digest('hex');
  try {
    const manifest = parseAndValidateJson<ManagedSkillsManifest>('managed-skills', read.bytes.toString('utf8'), abs);
    for (const entry of manifest.files) hashes.set(entry.path, entry.sha256);
  } catch (err: unknown) {
    if (!(err instanceof MissionSpecError) || !['SCHEMA_VALIDATION_FAILED', 'SCHEMA_UNSUPPORTED', 'DUPLICATE_JSON_KEY'].includes(err.code)) throw err;
  }
  return { hashes, stamp, sha256 };
}

export function verifyManagedSkills(worktreeRoot: string, initial: ManagedSkillState): void {
  const final = observeManagedSkills(worktreeRoot);
  if (final.stamp !== initial.stamp || final.sha256 !== initial.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during Git observation.');
}

export function observeManagedPath(worktreeRoot: string, relPath: string): ManagedPathObservation | null {
  const abs = resolveWorktreeObservationPath(worktreeRoot, relPath);
  if (!abs) return null;
  const before = workingPathStamp(abs);
  if (!before) return null;
  if (!regularObservationFile(abs)) {
    if (workingPathStamp(abs) !== before) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during Git observation.');
    return null;
  }
  const read = readPinnedRegularFileInRootSync(worktreeRoot, relPath, { required: false, label: `managed:${relPath}`, hashOnly: true });
  const stamp = workingPathStamp(abs);
  if (stamp !== before || !read?.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during Git observation.');
  return { stamp, sha256: read.sha256 };
}

export function isCleanManagedSkillPath(worktreeRoot: string, relPath: string, hashes: Map<string, string>, observations: Map<string, ManagedPathObservation>): boolean {
  if (observations.has(relPath)) return true;
  const expected = hashes.get(relPath);
  if (!expected) return false;
  const observation = observeManagedPath(worktreeRoot, relPath);
  if (!observation || observation.sha256 !== expected) return false;
  observations.set(relPath, observation);
  return true;
}

export function verifyManagedPaths(worktreeRoot: string, observations: Map<string, ManagedPathObservation>): void {
  for (const [p, observation] of observations) {
    const current = observeManagedPath(worktreeRoot, p);
    if (!current || current.stamp !== observation.stamp || current.sha256 !== observation.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during Git observation.');
  }
}

function parseGitBatchObjects(output: Buffer): Map<string, Buffer> {
  const objects = new Map<string, Buffer>(); let offset = 0;
  while (offset < output.length) {
    const end = output.indexOf(10, offset);
    if (end < 0) throw new MissionSpecError('OPERATION_FAILED', 'Malformed Git batch object header.');
    const [oid, type, sizeText] = output.subarray(offset, end).toString('ascii').trim().split(/\s+/);
    if (!oid || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(oid)) throw new MissionSpecError('OPERATION_FAILED', 'Malformed Git batch object ID.');
    offset = end + 1;
    if (type === 'missing') throw new MissionSpecError('OPERATION_FAILED', `Missing Git object "${oid}" for LFS observation.`);
    const size = Number(sizeText);
    if (type !== 'blob' || !Number.isSafeInteger(size) || size < 0 || offset + size > output.length) throw new MissionSpecError('OPERATION_FAILED', 'Malformed Git batch object size.');
    objects.set(oid.toLowerCase(), output.subarray(offset, offset + size)); offset += size;
    if (output[offset] === 10) offset++;
  }
  return objects;
}

export interface CleanLfsWorkingPathObservation { stamp: string; mode: '100644' | '100755'; size: number; sha256: string }

function cleanKnownLfsWorkingPath(worktreeRoot: string, relPath: string, record: string, pointer: string, fileMode: boolean): CleanLfsWorkingPathObservation | null {
  const meta = record.slice(0, record.indexOf('\t')).split(/\s+/);
  if (meta[2] !== '0' || !/^(100644|100755)$/.test(meta[0] ?? '') || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(meta[1] ?? '')) return null;
  const match = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize (0|[1-9]\d*)\n$/.exec(pointer);
  const hash = match?.[1], expectedSize = match?.[2];
  if (!hash || !expectedSize || !Number.isSafeInteger(Number(expectedSize))) return null;
  const abs = resolveSafeWorktreePath(worktreeRoot, relPath);
  let stat: fs.Stats;
  try { stat = fs.lstatSync(abs); } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return null;
    throw err;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== Number(expectedSize)) return null;
  if (fileMode && isGitExecutableMode(stat.mode) !== (meta[0] === '100755')) return null;
  const stamp = workingPathStamp(abs);
  if (!stamp) return null;
  const read = readPinnedRegularFileInRootSync(worktreeRoot, relPath, { required: true, label: `lfs:${relPath}`, hashOnly: true });
  if (!read?.sha256 || read.sha256 !== hash || read.stat.dev !== stat.dev || read.stat.ino !== stat.ino || read.stat.size !== Number(expectedSize) || workingPathStamp(abs) !== stamp) return null;
  return { stamp, mode: isGitExecutableMode(read.stat.mode) ? '100755' : '100644', size: read.stat.size, sha256: read.sha256 };
}

export function partitionGitPathArgs(paths: readonly string[], baseArgs: readonly string[], executable: string, windows = process.platform === 'win32'): string[][] {
  const quotedUnits = (value: string): number => value.length + 2 + (value.match(/[\\"]/g)?.length ?? 0);
  const base = windows ? quotedUnits(executable) + baseArgs.reduce((n, arg) => n + 1 + quotedUnits(arg), 0) : 0;
  const limit = windows ? 30000 : 32768;
  const groups: string[][] = [];
  let group: string[] = [], used = base;
  for (const p of paths) {
    const size = windows ? 1 + quotedUnits(p) : Buffer.byteLength(p, 'utf8') + 1;
    if (base + size > limit) throw new MissionSpecError('OPERATION_FAILED', 'Git path exceeds the safe command-line budget.');
    if (group.length && (group.length >= 128 || used + size > limit)) { groups.push(group); group = []; used = base; }
    group.push(p); used += size;
  }
  if (group.length) groups.push(group);
  return groups;
}

export function partitionGitStdinPaths(paths: readonly string[]): string[][] {
  const groups: string[][] = [];
  for (let i = 0; i < paths.length; i += 2048) groups.push(paths.slice(i, i + 2048));
  return groups;
}

export async function findCleanLfsWorkingPathObservations(worktreeRoot: string, relPaths: readonly string[]): Promise<Map<string, CleanLfsWorkingPathObservation>> {
  const clean = new Map<string, CleanLfsWorkingPathObservation>(), paths = [...new Set(relPaths)].sort();
  if (paths.length === 0) return clean;
  const records = new Map<string, string>();
  const lfs: string[] = [];
  for (const group of partitionGitStdinPaths(paths)) {
    const attr = await runGit(worktreeRoot, ['--literal-pathspecs', 'check-attr', '-z', '--stdin', 'filter'], { input: `${group.join('\0')}\0` });
    const fields = attr.stdout.split('\0');
    for (let i = 0; i + 2 < fields.length; i += 3) {
      if (fields[i + 1] === 'filter' && fields[i + 2] === 'lfs') lfs.push(fields[i]!);
    }
  }
  if (lfs.length === 0) return clean;
  const state = inspectRepositoryGitConfigSync(worktreeRoot);
  const trusted = resolveTrustedGitExecutableSync([state.worktreeRoot, state.gitAdminDir, state.gitCommonDir]);
  const baseArgs = [...OBSERVATIONAL_GIT_CONFIG_ARGS, ...state.neutralizationArgs, `--git-dir=${state.gitAdminDir}`, `--work-tree=${state.worktreeRoot}`, '--literal-pathspecs', 'ls-files', '--stage', '-z', '--'];
  for (const group of partitionGitPathArgs(lfs, baseArgs, trusted.gitExecutablePath)) {
    const index = await runGit(worktreeRoot, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...group]);
    for (const record of index.stdout.split('\0').filter(Boolean)) {
      const tab = record.indexOf('\t');
      if (tab > 0) records.set(record.slice(tab + 1), record);
    }
  }
  if (records.size === 0) return clean;
  const oids = new Set<string>();
  for (const record of records.values()) {
    const meta = record.slice(0, record.indexOf('\t')).split(/\s+/);
    if (meta[2] === '0' && /^(100644|100755)$/.test(meta[0] ?? '') && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(meta[1] ?? '')) oids.add(meta[1]!);
  }
  if (oids.size === 0) return clean;
  const small = new Set<string>();
  for (const group of partitionGitStdinPaths([...oids])) {
    const sizes = (await runGit(worktreeRoot, ['cat-file', '--batch-check'], { input: `${group.join('\n')}\n` })).stdout;
    for (const line of sizes.split('\n').filter(Boolean)) {
      const [oid, type, sizeText] = line.trim().split(/\s+/);
      if (!oid || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(oid)) throw new MissionSpecError('OPERATION_FAILED', 'Malformed Git batch object ID.');
      if (type === 'missing') throw new MissionSpecError('OPERATION_FAILED', `Missing Git object "${oid}" for LFS observation.`);
      const size = Number(sizeText);
      if (type === 'blob' && Number.isSafeInteger(size) && size <= 1024) small.add(oid.toLowerCase());
    }
  }
  if (small.size === 0) return clean;
  const objects = new Map<string, Buffer>();
  const smallOids = [...small];
  for (let i = 0; i < smallOids.length; i += 8192) {
    const group = smallOids.slice(i, i + 8192);
    const batch = parseGitBatchObjects((await runGit(worktreeRoot, ['cat-file', '--batch'], { input: `${group.join('\n')}\n`, binary: true })).stdout);
    for (const [oid, bytes] of batch) objects.set(oid, bytes);
  }
  const mode = (await runGit(worktreeRoot, ['config', '--bool', 'core.filemode'], { allowFailure: true })).stdout.trim();
  const fileMode = mode === 'true' || (!mode && process.platform !== 'win32');
  for (const [relPath, record] of records) {
    const oid = record.slice(0, record.indexOf('\t')).split(/\s+/)[1]?.toLowerCase();
    const pointer = oid ? objects.get(oid) : undefined;
    if (pointer) {
      const observation = cleanKnownLfsWorkingPath(worktreeRoot, relPath, record, pointer.toString('utf8'), fileMode);
      if (observation) clean.set(relPath, observation);
    }
  }
  return clean;
}

export async function findCleanLfsWorkingPaths(worktreeRoot: string, relPaths: readonly string[]): Promise<Set<string>> {
  return new Set((await findCleanLfsWorkingPathObservations(worktreeRoot, relPaths)).keys());
}

export async function resolveGitWorktreeDirs(
  startCwd: string,
): Promise<{ worktreeRoot: string; gitAdminDir: string }> {
  const state = inspectRepositoryGitConfigSync(startCwd);
  readGitHeadSync(state.gitAdminDir);
  return { worktreeRoot: state.worktreeRoot, gitAdminDir: state.gitAdminDir };
}

export async function resolveSourceCheckout(
  worktreeRoot: string,
  _disallowedRoots?: readonly string[],
): Promise<CheckoutIdentity> {
  const state = inspectRepositoryGitConfigSync(worktreeRoot);
  const { headRef, headOid } = verifyGitAdminSync(state);
  verifyConfigStampsUnchangedSync(state.configStamps);
  if (headRef && headRef.startsWith('refs/heads/')) {
    return { kind: 'branch', ref: headRef };
  }
  if (headOid) {
    return { kind: 'detached', oid: headOid };
  }
  throw new MissionSpecError(
    'OPERATION_FAILED',
    `Unable to resolve checkout identity from HEAD in "${worktreeRoot}".`,
  );
}

export async function resolveHeadSha(
  worktreeRoot: string,
  _disallowedRoots?: readonly string[],
): Promise<string | null> {
  const state = inspectRepositoryGitConfigSync(worktreeRoot);
  const { headOid } = verifyGitAdminSync(state);
  verifyConfigStampsUnchangedSync(state.configStamps);
  return headOid;
}

export async function resolveGitUserName(worktreeRoot: string): Promise<string> {
  const state = inspectRepositoryGitConfigSync(worktreeRoot);
  if (state.userName !== null) return state.userName || 'developer';
  const globalName = readGlobalGitUserNamePureFsSync(process.env, { gitDir: state.gitAdminDir, gitCommonDir: state.gitCommonDir });
  if (globalName) return globalName;
  const envAuthor = process.env.GIT_AUTHOR_NAME?.trim();
  if (envAuthor && !/[\0\r\n]/.test(envAuthor)) return envAuthor;
  return 'developer';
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
