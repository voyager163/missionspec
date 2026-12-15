import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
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
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0')
  ) {
    throw new MissionSpecError('OPERATION_FAILED', `Invalid path component in ${label}.`);
  }
}

function assertNoSymlinkInAbsoluteChainSync(absTargetPath: string, label: string): void {
  const resolved = path.resolve(absTargetPath);
  const parsed = path.parse(resolved);
  const remainder = resolved.slice(parsed.root.length);
  const segments = remainder ? remainder.split(path.sep).filter(Boolean) : [];
  let cur = parsed.root;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (code === 'ENOENT') {
        throw new MissionSpecError('OPERATION_FAILED', `Missing expected path for ${label}.`);
      }
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Unable to inspect path chain for ${label}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (st.isSymbolicLink()) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Symbolic link is not permitted along ${label}.`,
      );
    }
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
  for (const seg of segments) {
    assertSingleBasename(seg, label);
  }

  const dirFlags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
  const fileFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const openDirs: Array<{ absPath: string; fd: number; stat: fs.Stats }> = [];
  let fileFd: number | null = null;
  const savedCwd = process.cwd();

  try {
    const rootLstat = fs.lstatSync(canonicalRoot);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
      throw new MissionSpecError('OPERATION_FAILED', `Invalid root directory for ${label}.`);
    }
    const rootFd = fs.openSync(canonicalRoot, dirFlags);
    const rootStat = fs.fstatSync(rootFd);
    openDirs.push({ absPath: canonicalRoot, fd: rootFd, stat: rootStat });
    if (!rootStat.isDirectory() || rootStat.dev !== rootLstat.dev || rootStat.ino !== rootLstat.ino) {
      throw new MissionSpecError('OPERATION_FAILED', `Root directory changed for ${label}.`);
    }
    process.chdir(canonicalRoot);
    const dotRoot = fs.lstatSync('.');
    if (dotRoot.dev !== rootStat.dev || dotRoot.ino !== rootStat.ino) {
      throw new MissionSpecError('OPERATION_FAILED', `Failed to pin root cwd for ${label}.`);
    }

    let curAbs = canonicalRoot;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      curAbs = path.join(curAbs, seg);
      let dirLstat: fs.Stats;
      try {
        dirLstat = fs.lstatSync(seg);
      } catch (err: unknown) {
        const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
        if (!options.required && code === 'ENOENT') {
          return null;
        }
        throw new MissionSpecError(
          'OPERATION_FAILED',
          `Unable to inspect directory for ${label}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
        throw new MissionSpecError(
          'OPERATION_FAILED',
          `Non-directory or symlink encountered while reading ${label}.`,
        );
      }
      const dirFd = fs.openSync(seg, dirFlags);
      const dirStat = fs.fstatSync(dirFd);
      openDirs.push({ absPath: curAbs, fd: dirFd, stat: dirStat });
      if (!dirStat.isDirectory() || dirStat.dev !== dirLstat.dev || dirStat.ino !== dirLstat.ino) {
        throw new MissionSpecError('OPERATION_FAILED', `Directory identity changed for ${label}.`);
      }
      process.chdir(seg);
      const dotDir = fs.lstatSync('.');
      if (dotDir.dev !== dirStat.dev || dotDir.ino !== dirStat.ino) {
        throw new MissionSpecError('OPERATION_FAILED', `Failed to pin directory cwd for ${label}.`);
      }
    }

    const leafName = segments[segments.length - 1]!;
    let fileLstat: fs.Stats;
    try {
      fileLstat = fs.lstatSync(leafName);
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (!options.required && code === 'ENOENT') {
        return null;
      }
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Unable to inspect ${label}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (fileLstat.isSymbolicLink() || !fileLstat.isFile()) {
      throw new MissionSpecError(
        'OPERATION_FAILED',
        `Expected regular non-symlink file for ${label}.`,
      );
    }
    fileFd = fs.openSync(leafName, fileFlags);
    const fileStat = fs.fstatSync(fileFd);
    if (!fileStat.isFile() || fileStat.dev !== fileLstat.dev || fileStat.ino !== fileLstat.ino) {
      throw new MissionSpecError('OPERATION_FAILED', `File identity changed while opening ${label}.`);
    }
    const bytes = fs.readFileSync(fileFd);

    process.chdir(savedCwd);
    for (const rec of openDirs) {
      const checkStat = fs.lstatSync(rec.absPath);
      if (
        checkStat.isSymbolicLink() ||
        !checkStat.isDirectory() ||
        checkStat.dev !== rec.stat.dev ||
        checkStat.ino !== rec.stat.ino
      ) {
        throw new MissionSpecError('OPERATION_FAILED', `Ancestor path changed while reading ${label}.`);
      }
    }
    const postLeaf = fs.lstatSync(resolvedTarget);
    if (
      postLeaf.isSymbolicLink() ||
      !postLeaf.isFile() ||
      postLeaf.dev !== fileStat.dev ||
      postLeaf.ino !== fileStat.ino
    ) {
      throw new MissionSpecError('OPERATION_FAILED', `Target path changed while reading ${label}.`);
    }
    return { bytes, absPath: resolvedTarget, stat: fileStat };
  } finally {
    try {
      process.chdir(savedCwd);
    } catch {
      /* ignore restore errors */
    }
    if (fileFd !== null) {
      try {
        fs.closeSync(fileFd);
      } catch {
        /* ignore close errors */
      }
    }
    for (let i = openDirs.length - 1; i >= 0; i--) {
      try {
        fs.closeSync(openDirs[i]!.fd);
      } catch {
        /* ignore close errors */
      }
    }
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
  const trimmed = rawVal.trim();
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === '\\' && i + 1 < trimmed.length) {
      const next = trimmed[i + 1]!;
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

function buildRepoConfigNeutralizationArgsSync(startCwd: string): string[] {
  const { worktreeRoot, gitAdminDir, gitCommonDir } = resolveVerifiedGitConfigRootsSync(startCwd);
  const filterNames = new Set<string>();
  const diffNames = new Set<string>();
  let hasLocalAutoCrlf = false;

  const validDriverName = (name: string): boolean =>
    name.length > 0 && !/[\0\r\n=]/.test(name) && !name.startsWith('-');

  const allowedRoots = Array.from(new Set([gitAdminDir, gitCommonDir, worktreeRoot]));
  const resolveContainedConfigTarget = (candidateAbs: string): { root: string; relPosix: string } => {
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
  ): void => {
    if (depth > 8) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git config include nesting exceeds limit.');
    }
    const readRes = readPinnedRegularFileInRootSync(root, relPosix, {
      required,
      label: `git-config:${relPosix}`,
    });
    if (!readRes) {
      return;
    }
    const fileIdentity = `${readRes.stat.dev}:${readRes.stat.ino}`;
    if (activeStack.has(fileIdentity)) {
      throw new MissionSpecError('OPERATION_FAILED', 'Cyclic Git config include detected.');
    }
    const nextStack = new Set(activeStack);
    nextStack.add(fileIdentity);

    const rawText = readRes.bytes.toString('utf8');
    const configDirAbs = path.dirname(readRes.absPath);
    let currentSection = '';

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
        const secSub =
          secMatch[2] !== undefined
            ? secMatch[2].toLowerCase()
            : (secMatch[3] ?? '').replace(/\\(.)/g, '$1');
        currentSection = secType;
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
        continue;
      }

      const eqIdx = line.indexOf('=');
      const rawKey = (eqIdx === -1 ? line : line.slice(0, eqIdx)).trim();
      const rawVal = eqIdx === -1 ? 'true' : unquoteGitConfigValue(line.slice(eqIdx + 1));

      if (currentSection === 'core' && rawKey.toLowerCase() === 'autocrlf') {
        hasLocalAutoCrlf = true;
      } else if (rawKey.toLowerCase() === 'core.autocrlf') {
        hasLocalAutoCrlf = true;
      }

      const inlineDriverMatch = /^(filter|diff)\.(.+)\.([A-Za-z0-9-]+)$/.exec(
        currentSection && !rawKey.includes('.') ? `${currentSection}.${rawKey}` : rawKey,
      );
      if (inlineDriverMatch?.[1] && inlineDriverMatch[2]) {
        const kind = inlineDriverMatch[1].toLowerCase();
        const drvName = inlineDriverMatch[2];
        if (kind === 'filter' || kind === 'diff') {
          if (!validDriverName(drvName)) {
            throw new MissionSpecError('OPERATION_FAILED', `Invalid Git ${kind} driver name.`);
          }
          if (kind === 'filter') filterNames.add(drvName);
          else diffNames.add(drvName);
        }
      }

      const isIncludePath =
        ((currentSection === 'include' || currentSection === 'includeif') &&
          rawKey.toLowerCase() === 'path') ||
        /^include(?:\..+)?\.path$/i.test(rawKey) ||
        /^includeif\..+\.path$/i.test(rawKey);
      if (isIncludePath) {
        const incTarget = rawVal.trim();
        if (
          !incTarget ||
          incTarget.includes('\0') ||
          incTarget.startsWith('~') ||
          incTarget.includes('*') ||
          incTarget.includes('?')
        ) {
          throw new MissionSpecError(
            'OPERATION_FAILED',
            'Uninspectable Git config include path encountered during read-only observation.',
          );
        }
        const resolvedIncAbs = path.resolve(configDirAbs, incTarget);
        const contained = resolveContainedConfigTarget(resolvedIncAbs);
        inspectConfigAt(contained.root, contained.relPosix, false, depth + 1, nextStack);
      }
    }
  };

  inspectConfigAt(gitCommonDir, 'config', true, 0, new Set());
  if (gitAdminDir !== gitCommonDir) {
    inspectConfigAt(gitAdminDir, 'config', false, 0, new Set());
  }
  inspectConfigAt(gitCommonDir, 'config.worktree', false, 0, new Set());
  if (gitAdminDir !== gitCommonDir) {
    inspectConfigAt(gitAdminDir, 'config.worktree', false, 0, new Set());
  }

  const extraArgs: string[] = [];
  if (!hasLocalAutoCrlf) {
    const winAutoCrlf = readWin32SystemAutoCrlfPureFsSync();
    if (winAutoCrlf) {
      extraArgs.push('-c', `core.autocrlf=${winAutoCrlf}`);
    }
  }
  for (const name of [...filterNames].sort()) {
    extraArgs.push(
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
    extraArgs.push(
      '-c',
      `diff.${name}.textconv=`,
      '-c',
      `diff.${name}.command=`,
      '-c',
      `diff.${name}.cachetextconv=false`,
    );
  }
  return extraArgs;
}

export async function runGit(
  cwd: string,
  args: readonly string[],
  options?: { allowFailure?: boolean },
): Promise<GitExecResult> {
  let repoOverrides: string[];
  try {
    repoOverrides = buildRepoConfigNeutralizationArgsSync(cwd);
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

  const restArgs = args[0] === '--no-optional-locks' ? args.slice(1) : args;
  const gitArgs = [...OBSERVATIONAL_GIT_CONFIG_ARGS, ...repoOverrides, ...restArgs];
  try {
    const { stdout, stderr } = await execFileAsync('git', gitArgs, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      env: createObservationalGitEnv(),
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
