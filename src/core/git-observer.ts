import { execFile, execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { MissionSpecError } from '../cli/errors.js';
import { resolveSafeWorktreePath } from './root-resolver.js';
import type { CheckoutIdentity } from './types.js';

const execFileAsync = promisify(execFile);

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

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

function readPinnedRegularFileInRootSync(
  pinnedRoot: string,
  relPosixPath: string,
  options: { required: boolean; label?: string },
): { bytes: Buffer; absPath: string; stat: fs.Stats } | null {
  const label = options.label ?? relPosixPath;
  const resolvedTarget = resolveSafeWorktreePath(pinnedRoot, relPosixPath);
  const canonicalRoot = fs.realpathSync.native(pinnedRoot);
  const segments = relPosixPath.split('/');
  for (const seg of segments) assertSingleBasename(seg, label);
  const dirFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
  const fileFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const openDirs: Array<{ absPath: string; fd: number; stat: fs.Stats }> = [];
  let fileFd: number | null = null;
  const savedCwd = process.cwd();
  try {
    const rootLstat = fs.lstatSync(canonicalRoot);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) throw new MissionSpecError('OPERATION_FAILED', `Invalid root for ${label}.`);
    const rootFd = fs.openSync(canonicalRoot, dirFlags);
    const rootStat = fs.fstatSync(rootFd);
    openDirs.push({ absPath: canonicalRoot, fd: rootFd, stat: rootStat });
    if (!rootStat.isDirectory() || rootStat.dev !== rootLstat.dev || rootStat.ino !== rootLstat.ino) throw new MissionSpecError('OPERATION_FAILED', `Root changed for ${label}.`);
    process.chdir(canonicalRoot);
    const dotRoot = fs.lstatSync('.');
    if (dotRoot.dev !== rootStat.dev || dotRoot.ino !== rootStat.ino) throw new MissionSpecError('OPERATION_FAILED', `Failed to pin root cwd for ${label}.`);
    let curAbs = canonicalRoot;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      curAbs = path.join(curAbs, seg);
      let dirLstat: fs.Stats;
      try { dirLstat = fs.lstatSync(seg); } catch (err: unknown) {
        if (!options.required && err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return null;
        throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect directory for ${label}.`);
      }
      if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) throw new MissionSpecError('OPERATION_FAILED', `Invalid directory for ${label}.`);
      const dirFd = fs.openSync(seg, dirFlags);
      const dirStat = fs.fstatSync(dirFd);
      openDirs.push({ absPath: curAbs, fd: dirFd, stat: dirStat });
      if (!dirStat.isDirectory() || dirStat.dev !== dirLstat.dev || dirStat.ino !== dirLstat.ino) throw new MissionSpecError('OPERATION_FAILED', `Directory changed for ${label}.`);
      process.chdir(seg);
      const dotDir = fs.lstatSync('.');
      if (dotDir.dev !== dirStat.dev || dotDir.ino !== dirStat.ino) throw new MissionSpecError('OPERATION_FAILED', `Failed to pin directory cwd for ${label}.`);
    }
    const leafName = segments[segments.length - 1]!;
    let fileLstat: fs.Stats;
    try { fileLstat = fs.lstatSync(leafName); } catch (err: unknown) {
      if (!options.required && err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return null;
      throw new MissionSpecError('OPERATION_FAILED', `Unable to inspect ${label}.`);
    }
    if (fileLstat.isSymbolicLink() || !fileLstat.isFile()) throw new MissionSpecError('OPERATION_FAILED', `Expected regular file for ${label}.`);
    fileFd = fs.openSync(leafName, fileFlags);
    const fileStat = fs.fstatSync(fileFd);
    if (!fileStat.isFile() || fileStat.dev !== fileLstat.dev || fileStat.ino !== fileLstat.ino) throw new MissionSpecError('OPERATION_FAILED', `File changed while opening ${label}.`);
    const bytes = fs.readFileSync(fileFd);
    process.chdir(savedCwd);
    for (const rec of openDirs) {
      const checkStat = fs.lstatSync(rec.absPath);
      if (checkStat.isSymbolicLink() || !checkStat.isDirectory() || checkStat.dev !== rec.stat.dev || checkStat.ino !== rec.stat.ino) {
        throw new MissionSpecError('OPERATION_FAILED', `Ancestor changed while reading ${label}.`);
      }
    }
    const postLeaf = fs.lstatSync(resolvedTarget);
    if (postLeaf.isSymbolicLink() || !postLeaf.isFile() || postLeaf.dev !== fileStat.dev || postLeaf.ino !== fileStat.ino) {
      throw new MissionSpecError('OPERATION_FAILED', `Target changed while reading ${label}.`);
    }
    return { bytes, absPath: resolvedTarget, stat: fileStat };
  } finally {
    try { process.chdir(savedCwd); } catch { /* ignore */ }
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
  if (!Number.isInteger(major) || !Number.isInteger(minor) || major < 2 || (major === 2 && minor < 36)) {
    throw new MissionSpecError(
      'OPERATION_FAILED',
      `MissionSpec requires Git >= 2.36.0 for --no-lazy-fetch read-only observation (found "${rawVersionText.trim() || 'unknown'}").`,
    );
  }
  return { major, minor };
}

function isInsideOrEqualDir(rootAbs: string, candidateAbs: string): boolean {
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

const verifiedGitBinaries = new Set<string>();

function resolveTrustedGitExecutableSync(
  disallowedRoots: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): { gitExecutablePath: string; safePathEnv: string } {
  const tmpRoot = fs.realpathSync.native(os.tmpdir());
  const blocked = [...disallowedRoots, tmpRoot];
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
      versionOut = execFileSync(chosenGitReal, ['--version'], {
        encoding: 'utf8',
        windowsHide: true,
        env: probeEnv,
      });
    } catch (err: unknown) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Failed to query Git version from "${chosenGitReal}": ${err instanceof Error ? err.message : String(err)}`,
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
      resolved = /^(true|false|input)$/i.test(rawVal) ? rawVal.toLowerCase() : null;
    }
  }
  return resolved;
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

  let worktreeRoot: string | null = null;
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
      if (!st.isDirectory() && !st.isFile()) {
        throw new MissionSpecError('OPERATION_FAILED', `Invalid .git entry at "${candidate}".`);
      }
      worktreeRoot = cur;
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }

  if (!worktreeRoot) {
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
    return { worktreeRoot, gitAdminDir, gitCommonDir: gitAdminDir };
  }

  if (!dotGitStat.isFile()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Unsupported .git entry type.');
  }

  const dotGitRead = readPinnedRegularFileInRootSync(worktreeRoot, '.git', {
    required: true,
    label: '.git',
  });
  const dotGitText = dotGitRead?.bytes.toString('utf8') ?? '';
  const gitdirMatch = /^gitdir:\s*(.+)$/m.exec(dotGitText);
  if (!gitdirMatch?.[1] || gitdirMatch[1].includes('\0')) {
    throw new MissionSpecError('OPERATION_FAILED', 'Malformed linked-worktree .git file.');
  }
  const rawAdminDir = path.resolve(worktreeRoot, gitdirMatch[1].trim());
  assertNoSymlinkInAbsoluteChainSync(rawAdminDir, 'linked worktree gitAdminDir');
  if (!fs.lstatSync(rawAdminDir).isDirectory()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Linked worktree gitdir is not a directory.');
  }
  const gitAdminDir = fs.realpathSync.native(rawAdminDir);

  const commonDirRead = readPinnedRegularFileInRootSync(gitAdminDir, 'commondir', {
    required: true,
    label: 'commondir',
  });
  const commonDirTarget = commonDirRead?.bytes.toString('utf8').trim() ?? '';
  if (!commonDirTarget || commonDirTarget.includes('\0')) {
    throw new MissionSpecError('OPERATION_FAILED', 'Malformed linked-worktree commondir file.');
  }
  const rawCommonDir = path.resolve(gitAdminDir, commonDirTarget);
  assertNoSymlinkInAbsoluteChainSync(rawCommonDir, 'linked worktree gitCommonDir');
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
  const backlinkTarget = backlinkRead?.bytes.toString('utf8').trim() ?? '';
  if (!backlinkTarget || backlinkTarget.includes('\0')) {
    throw new MissionSpecError('OPERATION_FAILED', 'Malformed linked-worktree gitdir backlink.');
  }
  const resolvedBacklink = path.resolve(gitAdminDir, backlinkTarget);
  assertNoSymlinkInAbsoluteChainSync(resolvedBacklink, 'linked worktree backlink');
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

  return { worktreeRoot, gitAdminDir, gitCommonDir };
}

interface InspectedRepoGitState {
  worktreeRoot: string;
  gitAdminDir: string;
  gitCommonDir: string;
  neutralizationArgs: string[];
  sanitizedConfigText: string;
  userName: string | null;
}

function inspectRepositoryGitConfigSync(startCwd: string): InspectedRepoGitState {
  const { worktreeRoot, gitAdminDir, gitCommonDir } = resolveVerifiedGitConfigRootsSync(startCwd);
  const filterNames = new Set<string>();
  const diffNames = new Set<string>();
  const coreSettings = new Map<string, string>();
  let objectFormat = null as string | null;
  let userName = null as string | null;

  const validDriverName = (name: string): boolean =>
    name.length > 0 && !/[\0\r\n=]/.test(name) && !name.startsWith('-');

  const allowedRoots = Array.from(new Set([gitAdminDir, gitCommonDir, worktreeRoot]));
  const findContainingRoot = (candidateAbs: string): { root: string; relPosix: string } => {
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
      'Git config path escapes verified worktree and administrative roots.',
    );
  };

  const resolveRawIncludePath = (
    configDirAbs: string,
    rawIncludeTarget: string,
  ): { root: string; relPosix: string } | null => {
    if (
      !rawIncludeTarget ||
      rawIncludeTarget.includes('\0') ||
      rawIncludeTarget.includes('\\') ||
      rawIncludeTarget.startsWith('~') ||
      rawIncludeTarget.includes('%(') ||
      rawIncludeTarget.includes('*') ||
      rawIncludeTarget.includes('?') ||
      path.isAbsolute(rawIncludeTarget) ||
      /^[A-Za-z]:/.test(rawIncludeTarget)
    ) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        'Uninspectable Git config include path encountered during read-only observation.',
      );
    }
    const rawParts = rawIncludeTarget.split('/');
    if (rawParts.some((p) => p === '') || rawParts[rawParts.length - 1] === '.' || rawParts[rawParts.length - 1] === '..') {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        'Malformed Git config include path encountered during read-only observation.',
      );
    }

    let curDir = configDirAbs;
    for (let i = 0; i < rawParts.length - 1; i++) {
      const seg = rawParts[i]!;
      if (seg === '.') continue;
      if (seg === '..') {
        const curStat = fs.lstatSync(curDir);
        if (curStat.isSymbolicLink() || !curStat.isDirectory()) {
          throw new MissionSpecError('OPERATION_FAILED', 'Invalid parent directory in Git config include.');
        }
        const parentDir = path.dirname(curDir);
        if (parentDir === curDir || !allowedRoots.some((r) => isInsideOrEqualDir(r, parentDir))) {
          throw new MissionSpecError(
            'OPERATION_FAILED',
            'Git config include traversal escapes verified roots.',
          );
        }
        curDir = parentDir;
        continue;
      }
      assertSingleBasename(seg, 'git-config include');
      const nextDir = path.join(curDir, seg);
      if (!allowedRoots.some((r) => isInsideOrEqualDir(r, nextDir))) {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          'Git config include directory escapes verified roots.',
        );
      }
      let st: fs.Stats;
      try {
        st = fs.lstatSync(nextDir);
      } catch (err: unknown) {
        const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
        if (code === 'ENOENT') {
          for (let j = i + 1; j < rawParts.length - 1; j++) {
            if (rawParts[j] === '..') {
              throw new MissionSpecError(
                'OPERATION_FAILED',
                'Git config include cannot traverse ".." across missing directory.',
              );
            }
          }
          return null;
        }
        throw new MissionSpecError('OPERATION_FAILED', 'Unable to inspect Git config include directory.');
      }
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          'Symlink or non-directory encountered in Git config include path.',
        );
      }
      curDir = nextDir;
    }

    const leaf = rawParts[rawParts.length - 1]!;
    assertSingleBasename(leaf, 'git-config include');
    return findContainingRoot(path.join(curDir, leaf));
  };

  const inspectConfigAt = (
    root: string,
    relPosix: string,
    required: boolean,
    depth: number,
    activeStack: Set<string>,
  ): void => {
    if (depth > 8) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git config include nesting exceeds limit.');
    }
    const readRes = readPinnedRegularFileInRootSync(root, relPosix, {
      required,
      label: `git-config:${relPosix}`,
    });
    if (!readRes) return;
    const fileIdentity = `${readRes.stat.dev}:${readRes.stat.ino}`;
    if (activeStack.has(fileIdentity)) {
      throw new MissionSpecError('OPERATION_FAILED', 'Cyclic Git config include detected.');
    }
    const nextStack = new Set(activeStack);
    nextStack.add(fileIdentity);

    const rawText = readRes.bytes.toString('utf8');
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
            if (!validDriverName(secSub)) {
              throw new MissionSpecError('OPERATION_FAILED', 'Invalid Git filter driver name.');
            }
            filterNames.add(secSub);
          } else if (secType === 'diff') {
            if (!validDriverName(secSub)) {
              throw new MissionSpecError('OPERATION_FAILED', 'Invalid Git diff driver name.');
            }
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

      if (qualifiedKey === 'core.worktree') {
        const wtTarget = path.resolve(gitCommonDir, rawVal);
        assertNoSymlinkInAbsoluteChainSync(wtTarget, 'core.worktree');
        if (fs.realpathSync.native(wtTarget) !== worktreeRoot) {
          throw new MissionSpecError(
            'OPERATION_FAILED',
            'Conflicting core.worktree configuration escapes verified worktree root.',
          );
        }
      } else if (qualifiedKey === 'core.bare' && rawVal.trim().toLowerCase() === 'true') {
        throw new MissionSpecError('OPERATION_FAILED', 'Bare Git repositories are not supported.');
      } else if (qualifiedKey === 'core.filemode' && /^(true|false)$/i.test(rawVal.trim())) {
        coreSettings.set('filemode', rawVal.trim().toLowerCase());
      } else if (qualifiedKey === 'core.ignorecase' && /^(true|false)$/i.test(rawVal.trim())) {
        coreSettings.set('ignorecase', rawVal.trim().toLowerCase());
      } else if (qualifiedKey === 'core.precomposeunicode' && /^(true|false)$/i.test(rawVal.trim())) {
        coreSettings.set('precomposeunicode', rawVal.trim().toLowerCase());
      } else if (qualifiedKey === 'core.autocrlf' && /^(true|false|input)$/i.test(rawVal.trim())) {
        coreSettings.set('autocrlf', rawVal.trim().toLowerCase());
      } else if (qualifiedKey === 'core.eol' && /^(lf|crlf|native)$/i.test(rawVal.trim())) {
        coreSettings.set('eol', rawVal.trim().toLowerCase());
      } else if (qualifiedKey === 'extensions.objectformat' && /^(sha1|sha256)$/i.test(rawVal.trim())) {
        objectFormat = rawVal.trim().toLowerCase();
      } else if (qualifiedKey === 'user.name' && !/[\0\r\n]/.test(rawVal)) {
        userName = rawVal.trim() || null;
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
        if (!validDriverName(drvName)) {
          throw new MissionSpecError('OPERATION_FAILED', `Invalid Git ${kind} driver name.`);
        }
        if (kind === 'filter') filterNames.add(drvName);
        else diffNames.add(drvName);
      }

      const isIncludePath =
        ((currentSection === 'include' || currentSection === 'includeif') && keyLower === 'path') ||
        /^include(?:\..+)?\.path$/i.test(rawKey) ||
        /^includeif\..+\.path$/i.test(rawKey);
      if (isIncludePath) {
        const contained = resolveRawIncludePath(configDirAbs, rawVal);
        if (contained) {
          inspectConfigAt(contained.root, contained.relPosix, false, depth + 1, nextStack);
        }
      }
    }
  };

  inspectConfigAt(gitCommonDir, 'config', true, 0, new Set());
  if (gitAdminDir !== gitCommonDir) inspectConfigAt(gitAdminDir, 'config', false, 0, new Set());
  inspectConfigAt(gitCommonDir, 'config.worktree', false, 0, new Set());
  if (gitAdminDir !== gitCommonDir) inspectConfigAt(gitAdminDir, 'config.worktree', false, 0, new Set());

  if (!coreSettings.has('autocrlf')) {
    const winAutoCrlf = readWin32SystemAutoCrlfPureFsSync();
    if (winAutoCrlf) coreSettings.set('autocrlf', winAutoCrlf);
  }

  const neutralizationArgs: string[] = [];
  if (coreSettings.has('autocrlf')) {
    neutralizationArgs.push('-c', `core.autocrlf=${coreSettings.get('autocrlf')!}`);
  }
  for (const name of [...filterNames].sort()) {
    neutralizationArgs.push(
      '-c',
      `filter.${name}.clean=`,
      '-c',
      `filter.${name}.smudge=`,
      '-c',
      `filter.${name}.process=`,
      '-c',
      `filter.${name}.required=false`,
    );
  }
  for (const name of [...diffNames].sort()) {
    neutralizationArgs.push(
      '-c',
      `diff.${name}.textconv=`,
      '-c',
      `diff.${name}.command=`,
      '-c',
      `diff.${name}.cachetextconv=false`,
    );
  }

  const cfgLines = [
    '[core]',
    `\trepositoryformatversion = ${objectFormat === 'sha256' ? '1' : '0'}`,
    '\tbare = false',
    '\tsafecrlf = false',
  ];
  for (const [k, v] of coreSettings) cfgLines.push(`\t${k} = ${v}`);
  if (objectFormat === 'sha256') {
    cfgLines.push('[extensions]', '\tobjectformat = sha256');
  }
  if (userName) {
    cfgLines.push('[user]', `\tname = "${userName.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  }

  return {
    worktreeRoot,
    gitAdminDir,
    gitCommonDir,
    neutralizationArgs,
    sanitizedConfigText: `${cfgLines.join('\n')}\n`,
    userName,
  };
}

function resolvePinnedRefOidSync(
  gitAdminDir: string,
  gitCommonDir: string,
  startRef: string,
): { leafRef: string; oid: string | null } {
  let curRef = startRef;
  for (let depth = 0; depth < 5; depth++) {
    if (
      !curRef.startsWith('refs/') ||
      curRef.includes('\0') ||
      curRef.includes('\\') ||
      curRef.includes('..') ||
      curRef.split('/').some((s) => !s || s === '.')
    ) {
      throw new MissionSpecError('OPERATION_FAILED', `Invalid symbolic ref "${curRef}" in HEAD.`);
    }
    const adminRef = readPinnedRegularFileInRootSync(gitAdminDir, curRef, { required: false });
    const commonRef =
      adminRef ??
      (gitCommonDir !== gitAdminDir
        ? readPinnedRegularFileInRootSync(gitCommonDir, curRef, { required: false })
        : null);
    if (commonRef) {
      const val = commonRef.bytes.toString('utf8').trim();
      if (val.startsWith('ref:')) {
        curRef = val.slice(4).trim();
        continue;
      }
      if (/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(val)) {
        return { leafRef: curRef, oid: val.toLowerCase() };
      }
      throw new MissionSpecError('OPERATION_FAILED', `Malformed Git ref content in "${curRef}".`);
    }
    const packed = readPinnedRegularFileInRootSync(gitCommonDir, 'packed-refs', { required: false });
    if (packed) {
      for (const rawLine of packed.bytes.toString('utf8').split(/\r?\n/)) {
        const t = rawLine.trim();
        if (!t || t.startsWith('#') || t.startsWith('^')) continue;
        const sp = t.indexOf(' ');
        if (sp > 0 && t.slice(sp + 1).trim() === curRef) {
          const oid = t.slice(0, sp).trim().toLowerCase();
          if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(oid)) return { leafRef: curRef, oid };
        }
      }
    }
    return { leafRef: curRef, oid: null };
  }
  throw new MissionSpecError('OPERATION_FAILED', 'Symbolic ref indirection limit exceeded.');
}

function writeNoFollowFileSync(filePath: string, bytes: Buffer | string): void {
  const fd = fs.openSync(
    filePath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    fs.writeFileSync(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
}

function cleanupBoundTempDirSync(
  parentPath: string,
  parentDev: number,
  parentIno: number,
  leafName: string,
  dirDev: number,
  dirIno: number,
): void {
  const dirFlags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
  const savedCwd = process.cwd();
  const openFds: number[] = [];
  const emptyCurrentPinnedDir = (curStat: fs.Stats): void => {
    for (const entName of fs.readdirSync('.')) {
      assertSingleBasename(entName, 'sanitized-git-dir');
      const entStat = fs.lstatSync(entName);
      if (!entStat.isSymbolicLink() && entStat.isDirectory()) {
        const childFd = fs.openSync(entName, dirFlags);
        openFds.push(childFd);
        const childFstat = fs.fstatSync(childFd);
        if (childFstat.dev !== entStat.dev || childFstat.ino !== entStat.ino) {
          throw new Error('Child directory identity changed during cleanup.');
        }
        process.chdir(entName);
        emptyCurrentPinnedDir(childFstat);
        process.chdir('..');
        const backStat = fs.lstatSync('.');
        if (backStat.dev !== curStat.dev || backStat.ino !== curStat.ino) {
          throw new Error('Parent directory identity changed during cleanup.');
        }
        fs.rmdirSync(entName);
      } else {
        fs.unlinkSync(entName);
      }
    }
  };
  try {
    const pFd = fs.openSync(parentPath, dirFlags);
    openFds.push(pFd);
    const pStat = fs.fstatSync(pFd);
    if (pStat.dev !== parentDev || pStat.ino !== parentIno) return;
    process.chdir(parentPath);
    const dotParent = fs.lstatSync('.');
    if (dotParent.dev !== parentDev || dotParent.ino !== parentIno) return;
    const leafStat = fs.lstatSync(leafName);
    if (leafStat.isSymbolicLink() || !leafStat.isDirectory() || leafStat.dev !== dirDev || leafStat.ino !== dirIno) {
      return;
    }
    const dFd = fs.openSync(leafName, dirFlags);
    openFds.push(dFd);
    const dStat = fs.fstatSync(dFd);
    if (dStat.dev !== dirDev || dStat.ino !== dirIno) return;
    process.chdir(leafName);
    emptyCurrentPinnedDir(dStat);
    process.chdir(parentPath);
    fs.rmdirSync(leafName);
  } catch {
    /* ignore cleanup failures */
  } finally {
    try {
      process.chdir(savedCwd);
    } catch {
      /* ignore */
    }
    for (let i = openFds.length - 1; i >= 0; i--) {
      try {
        fs.closeSync(openFds[i]!);
      } catch {
        /* ignore */
      }
    }
  }
}

function createSanitizedGitAdminViewSync(state: InspectedRepoGitState): {
  sanitizedGitDir: string;
  objectsDir: string;
  cleanup: () => void;
} {
  const objectsDir = path.join(state.gitCommonDir, 'objects');
  assertNoSymlinkInAbsoluteChainSync(objectsDir, 'git objects directory');
  if (!fs.lstatSync(objectsDir).isDirectory()) {
    throw new MissionSpecError('OPERATION_FAILED', 'Git objects path is not a directory.');
  }
  const alternatesPath = path.join(objectsDir, 'info', 'alternates');
  try {
    fs.lstatSync(alternatesPath);
    throw new MissionSpecError(
      'OPERATION_FAILED',
      'Git object alternates are not permitted during isolated read-only observation.',
    );
  } catch (err: unknown) {
    if (err instanceof MissionSpecError) throw err;
    const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
    if (code !== 'ENOENT') {
      throw new MissionSpecError('OPERATION_FAILED', 'Unable to inspect Git objects/info/alternates.');
    }
  }

  const headRead = readPinnedRegularFileInRootSync(state.gitAdminDir, 'HEAD', {
    required: true,
    label: 'HEAD',
  });
  const headBytes = headRead!.bytes;
  const headText = headBytes.toString('utf8').trim();
  const startRef = headText.startsWith('ref:') ? headText.slice(4).trim() : null;
  const resolvedSymRef = startRef
    ? resolvePinnedRefOidSync(state.gitAdminDir, state.gitCommonDir, startRef)
    : null;
  const indexRead = readPinnedRegularFileInRootSync(state.gitAdminDir, 'index', {
    required: false,
    label: 'index',
  });
  const excludeRead = readPinnedRegularFileInRootSync(state.gitCommonDir, 'info/exclude', {
    required: false,
    label: 'info/exclude',
  });

  const tmpRoot = fs.realpathSync.native(os.tmpdir());
  const parentStat = fs.lstatSync(tmpRoot);
  const createdDir = fs.mkdtempSync(path.join(tmpRoot, 'ms-git-obs-'));
  fs.chmodSync(createdDir, 0o700);
  const dirStat = fs.lstatSync(createdDir);
  const leafName = path.basename(createdDir);
  const cleanup = () =>
    cleanupBoundTempDirSync(tmpRoot, parentStat.dev, parentStat.ino, leafName, dirStat.dev, dirStat.ino);

  try {
    writeNoFollowFileSync(path.join(createdDir, 'config'), state.sanitizedConfigText);
    writeNoFollowFileSync(path.join(createdDir, 'HEAD'), headBytes);
    fs.mkdirSync(path.join(createdDir, 'refs', 'heads'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(createdDir, 'objects'), { recursive: false, mode: 0o700 });
    if (startRef && resolvedSymRef?.oid) {
      const refFileAbs = path.join(createdDir, ...startRef.split('/'));
      fs.mkdirSync(path.dirname(refFileAbs), { recursive: true, mode: 0o700 });
      writeNoFollowFileSync(refFileAbs, `${resolvedSymRef.oid}\n`);
    }
    if (indexRead) {
      writeNoFollowFileSync(path.join(createdDir, 'index'), indexRead.bytes);
    }
    if (excludeRead) {
      fs.mkdirSync(path.join(createdDir, 'info'), { recursive: false, mode: 0o700 });
      writeNoFollowFileSync(path.join(createdDir, 'info', 'exclude'), excludeRead.bytes);
    }
    return { sanitizedGitDir: createdDir, objectsDir, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export async function runGit(
  cwd: string,
  args: readonly string[],
  options?: { allowFailure?: boolean },
): Promise<GitExecResult> {
  let state: InspectedRepoGitState;
  try {
    state = inspectRepositoryGitConfigSync(cwd);
  } catch (err: unknown) {
    if (err instanceof MissionSpecError && err.code === 'NOT_INITIALIZED' && options?.allowFailure) {
      return {
        stdout: '',
        stderr: err.message,
        exitCode: 128,
      };
    }
    throw err;
  }

  const trustedGit = resolveTrustedGitExecutableSync([
    state.worktreeRoot,
    state.gitAdminDir,
    state.gitCommonDir,
  ]);
  const adminView = createSanitizedGitAdminViewSync(state);
  const restArgs = args[0] === '--no-optional-locks' ? args.slice(1) : args;
  const gitArgs = [
    ...OBSERVATIONAL_GIT_CONFIG_ARGS,
    ...state.neutralizationArgs,
    `--git-dir=${adminView.sanitizedGitDir}`,
    `--work-tree=${state.worktreeRoot}`,
    ...restArgs,
  ];
  const env = createObservationalGitEnv({ ...process.env, PATH: trustedGit.safePathEnv });
  env.GIT_OBJECT_DIRECTORY = adminView.objectsDir;

  try {
    const { stdout, stderr } = await execFileAsync(trustedGit.gitExecutablePath, gitArgs, {
      cwd: state.worktreeRoot,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      env,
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
  } finally {
    adminView.cleanup();
  }
}

export async function resolveGitWorktreeDirs(
  startCwd: string,
): Promise<{ worktreeRoot: string; gitAdminDir: string }> {
  const state = inspectRepositoryGitConfigSync(startCwd);
  readPinnedRegularFileInRootSync(state.gitAdminDir, 'HEAD', { required: true, label: 'HEAD' });
  return { worktreeRoot: state.worktreeRoot, gitAdminDir: state.gitAdminDir };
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
  const state = inspectRepositoryGitConfigSync(worktreeRoot);
  return state.userName || 'developer';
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
