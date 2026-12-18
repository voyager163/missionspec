import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  detectSubmoduleGitlinkDriftPaths,
  resolveGitWorktreeDirs,
  resolveHeadSha,
  resolveSourceCheckout,
  runGit,
} from './git-observer.js';
import { readJsonSync, sha256Hex } from './record-store.js';
import { resolveSafeWorktreePath } from './root-resolver.js';
import type {
  CheckoutIdentity,
  IndexPathObservation,
  IndexStageEntry,
  ManagedSkillsManifest,
  WorkingPathObservation,
} from './types.js';

export interface GitTwoLayerSnapshot {
  headSha: string | null;
  sourceCheckout: CheckoutIdentity;
  indexLayer: Record<string, IndexPathObservation>;
  workingLayer: Record<string, WorkingPathObservation>;
  dirtyPaths: string[];
}

export interface GitTwoLayerDriftComparison {
  headMoved: boolean;
  indexDriftPaths: string[];
  workingDriftPaths: string[];
  hasAnyDrift: boolean;
}

function isExcludedMissionSpecPath(relPosixPath: string): boolean {
  return (
    relPosixPath === '.missionspec' ||
    relPosixPath.startsWith('.missionspec/')
  );
}

function loadManagedSkillHashes(worktreeRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  const manifestPath = path.join(worktreeRoot, '.missionspec', 'managed-skills.json');
  if (!fs.existsSync(manifestPath)) {
    return map;
  }
  try {
    const manifest = readJsonSync<ManagedSkillsManifest>('managed-skills', manifestPath);
    for (const entry of manifest.files) {
      map.set(entry.path, entry.sha256);
    }
  } catch {
    // Ignore unreadable manifest during snapshot
  }
  return map;
}

function inspectWorkingPath(worktreeRoot: string, relPosixPath: string): WorkingPathObservation {
  const parts = relPosixPath.split('/');
  if (!relPosixPath || relPosixPath.includes('\\') || relPosixPath.includes('\0') || path.isAbsolute(relPosixPath) || /^[A-Za-z]:/.test(relPosixPath) || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Invalid worktree-relative snapshot path: ${relPosixPath}`);
  }
  let parent = fs.realpathSync.native(worktreeRoot);
  for (const segment of parts.slice(0, -1)) {
    parent = path.join(parent, segment);
    let parentStat: fs.Stats;
    try {
      parentStat = fs.lstatSync(parent);
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'absent' };
      throw err;
    }
    if (parentStat.isSymbolicLink()) return { kind: 'absent' };
    if (!parentStat.isDirectory()) return { kind: 'absent' };
  }
  const absPath = path.join(parent, parts[parts.length - 1]!);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absPath);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { kind: 'absent' };
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(absPath, 'utf8');
    return {
      kind: 'symlink',
      mode: '120000',
      sha256: sha256Hex(Buffer.from(target, 'utf8')),
    };
  }

  if (stat.isFile()) {
    const mode = (stat.mode & 0o111) !== 0 ? '100755' : '100644';
    const savedCwd = process.cwd();
    const dirFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
    const dirFd = fs.openSync(parent, dirFlags);
    let fileFd: number | null = null;
    try {
      const parentStat = fs.fstatSync(dirFd);
      if (!parentStat.isDirectory()) throw new Error('Snapshot parent changed during inspection.');
      process.chdir(parent);
      const current = fs.lstatSync('.');
      if (current.dev !== parentStat.dev || current.ino !== parentStat.ino) {
        throw new Error('Snapshot parent identity changed during inspection.');
      }
      const leaf = parts[parts.length - 1]!;
      const leafStat = fs.lstatSync(leaf);
      if (leafStat.isSymbolicLink() || !leafStat.isFile() || leafStat.dev !== stat.dev || leafStat.ino !== stat.ino) {
        throw new Error('Snapshot leaf identity changed during inspection.');
      }
      fileFd = fs.openSync(leaf, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      const fileStat = fs.fstatSync(fileFd);
      if (fileStat.dev !== leafStat.dev || fileStat.ino !== leafStat.ino) {
        throw new Error('Snapshot file identity changed during inspection.');
      }
      const bytes = fs.readFileSync(fileFd);
      const post = fs.lstatSync(leaf);
      if (post.isSymbolicLink() || post.dev !== fileStat.dev || post.ino !== fileStat.ino) {
        throw new Error('Snapshot file was replaced while reading.');
      }
      return { kind: 'regular', mode, sha256: sha256Hex(bytes) };
    } finally {
      if (fileFd !== null) fs.closeSync(fileFd);
      process.chdir(savedCwd);
      fs.closeSync(dirFd);
    }
  }

  return { kind: 'absent' };
}

/**
 * Captures the two-layer Git state (`headSha`, `sourceCheckout`, `indexLayer`, `workingLayer`,
 * and `dirtyPaths`) using NUL-delimited `git ls-files -z --stage` and
 * `git status -z --porcelain=v2 --untracked-files=all`.
 * Excludes `.missionspec/**` metadata and unmodified untracked managed skill files.
 */
export async function captureGitTwoLayerSnapshot(
  worktreeRoot: string,
  inheritedDisallowedRoots: readonly string[] = [],
): Promise<GitTwoLayerSnapshot> {
  const dirs = await resolveGitWorktreeDirs(worktreeRoot);
  const disallowedRoots = Array.from(
    new Set([...inheritedDisallowedRoots, dirs.worktreeRoot, dirs.gitAdminDir]),
  );
  const [headSha, sourceCheckout, lsFilesRes, statusRes, submoduleDriftPaths] = await Promise.all([
    resolveHeadSha(worktreeRoot, disallowedRoots),
    resolveSourceCheckout(worktreeRoot, disallowedRoots),
    runGit(worktreeRoot, ['ls-files', '-z', '--stage'], { disallowedRoots }),
    runGit(
      worktreeRoot,
      ['status', '-z', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=all'],
      { disallowedRoots },
    ),
    detectSubmoduleGitlinkDriftPaths(worktreeRoot, disallowedRoots),
  ]);

  const managedSkillHashes = loadManagedSkillHashes(worktreeRoot);

  // Parse `git ls-files -z --stage`
  const stageEntriesByPath = new Map<string, IndexStageEntry[]>();
  const lsRecords = lsFilesRes.stdout.split('\0').filter(Boolean);
  for (const rec of lsRecords) {
    const tabIdx = rec.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = rec.slice(0, tabIdx);
    const entryPath = rec.slice(tabIdx + 1);
    if (!entryPath || isExcludedMissionSpecPath(entryPath)) continue;

    const parts = meta.trim().split(/\s+/);
    const mode = parts[0] ?? '100644';
    const oid = (parts[1] ?? '').toLowerCase();
    const stage = Number.parseInt(parts[2] ?? '0', 10);

    const existing = stageEntriesByPath.get(entryPath) ?? [];
    existing.push({ stage, mode, oid });
    stageEntriesByPath.set(entryPath, existing);
  }

  // Parse `git status -z --porcelain=v2 --untracked-files=all`
  const intentToAddPaths = new Set<string>();
  const unmergedPaths = new Set<string>();
  const untrackedCandidatePaths = new Set<string>();
  const statusTouchedPaths = new Set<string>();

  const tokens = statusRes.stdout.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    i++;
    if (!token) continue;

    if (token.startsWith('? ')) {
      const p = token.slice(2);
      if (p && !isExcludedMissionSpecPath(p)) {
        untrackedCandidatePaths.add(p);
      }
      continue;
    }

    if (token.startsWith('1 ')) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const fields = token.split(' ');
      const xy = fields[1] ?? '..';
      const p = fields.slice(8).join(' ');
      if (p && !isExcludedMissionSpecPath(p)) {
        statusTouchedPaths.add(p);
        if (xy[1] === 'A') {
          intentToAddPaths.add(p);
        }
      }
      continue;
    }

    if (token.startsWith('2 ')) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
      const fields = token.split(' ');
      const xy = fields[1] ?? '..';
      const p = fields.slice(9).join(' ');
      const origPath = tokens[i] ?? '';
      i++;
      if (p && !isExcludedMissionSpecPath(p)) {
        statusTouchedPaths.add(p);
        if (xy[1] === 'A') {
          intentToAddPaths.add(p);
        }
      }
      if (origPath && !isExcludedMissionSpecPath(origPath)) {
        statusTouchedPaths.add(origPath);
      }
      continue;
    }

    if (token.startsWith('u ')) {
      // u <xy> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const fields = token.split(' ');
      const p = fields.slice(10).join(' ');
      if (p && !isExcludedMissionSpecPath(p)) {
        statusTouchedPaths.add(p);
        unmergedPaths.add(p);
      }
      continue;
    }
  }

  // Filter untracked candidates: ignore unmodified managed skill files if uncommitted
  const untrackedPaths = new Set<string>();
  for (const p of untrackedCandidatePaths) {
    if (!stageEntriesByPath.has(p) && managedSkillHashes.has(p)) {
      const obs = inspectWorkingPath(worktreeRoot, p);
      if (obs.kind === 'regular' && obs.sha256 === managedSkillHashes.get(p)) {
        continue;
      }
    }
    untrackedPaths.add(p);
    statusTouchedPaths.add(p);
  }

  for (const subPath of submoduleDriftPaths) {
    if (!isExcludedMissionSpecPath(subPath)) {
      statusTouchedPaths.add(subPath);
    }
  }

  // All relevant paths = union of tracked files and dirty/untracked paths
  const allPaths = Array.from(
    new Set<string>([...stageEntriesByPath.keys(), ...statusTouchedPaths]),
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const indexLayer: Record<string, IndexPathObservation> = {};
  const workingLayer: Record<string, WorkingPathObservation> = {};

  for (const p of allPaths) {
    const entries = stageEntriesByPath.get(p);
    if (entries && entries.length > 0) {
      const sortedEntries = [...entries].sort((a, b) =>
        a.stage !== b.stage ? a.stage - b.stage : a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0,
      );
      const obs: IndexPathObservation = {
        present: true,
        entries: sortedEntries,
      };
      if (intentToAddPaths.has(p)) {
        obs.intentToAdd = true;
      }
      if (unmergedPaths.has(p) || sortedEntries.some((e) => e.stage > 0)) {
        obs.unmerged = true;
      }
      indexLayer[p] = obs;
    } else {
      indexLayer[p] = {
        present: false,
        entries: [],
      };
    }

    if (entries?.some((e) => e.mode === '160000')) {
      const subDir = resolveSafeWorktreePath(worktreeRoot, p);
      let subPathStat: fs.Stats | null = null;
      try {
        subPathStat = fs.lstatSync(subDir);
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code !== 'ENOENT') throw err;
      }
      if (!subPathStat) {
        workingLayer[p] = { kind: 'absent' };
      } else if (subPathStat.isSymbolicLink() || subPathStat.isFile()) {
        workingLayer[p] = inspectWorkingPath(worktreeRoot, p);
      } else if (subPathStat.isDirectory()) {
        let dotGitStat: fs.Stats | null = null;
        try {
          dotGitStat = fs.lstatSync(path.join(subDir, '.git'));
        } catch (err: unknown) {
          const code = (err as { code?: string }).code;
          if (code !== 'ENOENT') throw err;
        }
        if (dotGitStat) {
          const subSnap = await captureGitTwoLayerSnapshot(subDir, disallowedRoots);
          workingLayer[p] = {
            kind: 'regular',
            mode: '160000',
            sha256: sha256Hex(
              Buffer.from(
                JSON.stringify({
                  headSha: subSnap.headSha,
                  sourceCheckout: subSnap.sourceCheckout,
                  indexLayer: subSnap.indexLayer,
                  workingLayer: subSnap.workingLayer,
                }),
                'utf8',
              ),
            ),
          };
        } else {
          const hashedTree: Array<{ rel: string; obs: WorkingPathObservation | { kind: 'dir' } }> = [];
          const walkNonGitSubdir = (relDir: string): void => {
            const absDir = relDir ? resolveSafeWorktreePath(subDir, relDir) : subDir;
            const entriesInDir = fs
              .readdirSync(absDir, { withFileTypes: true })
              .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            for (const ent of entriesInDir) {
              const childRel = relDir ? `${relDir}/${ent.name}` : ent.name;
              resolveSafeWorktreePath(subDir, childRel);
              if (ent.isDirectory() && !ent.isSymbolicLink()) {
                hashedTree.push({ rel: childRel, obs: { kind: 'dir' } });
                walkNonGitSubdir(childRel);
              } else {
                hashedTree.push({ rel: childRel, obs: inspectWorkingPath(subDir, childRel) });
              }
            }
          };
          walkNonGitSubdir('');
          workingLayer[p] = {
            kind: 'regular',
            mode: '160000',
            sha256: sha256Hex(
              Buffer.from(
                hashedTree.length === 0
                  ? 'uninitialized-submodule'
                  : `non-git-submodule-tree:${JSON.stringify(hashedTree)}`,
                'utf8',
              ),
            ),
          };
        }
      } else {
        workingLayer[p] = { kind: 'absent' };
      }
    } else {
      workingLayer[p] = inspectWorkingPath(worktreeRoot, p);
    }
  }

  const dirtyPaths = Array.from(statusTouchedPaths).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return {
    headSha,
    sourceCheckout,
    indexLayer,
    workingLayer,
    dirtyPaths,
  };
}

function normalizeIndexObservation(obs: IndexPathObservation | undefined): IndexPathObservation {
  if (!obs || !obs.present || obs.entries.length === 0) {
    return { present: false, entries: [] };
  }
  const sortedEntries = [...obs.entries].sort((a, b) =>
    a.stage !== b.stage ? a.stage - b.stage : a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0,
  );
  return {
    present: true,
    entries: sortedEntries,
    ...(obs.intentToAdd ? { intentToAdd: true } : {}),
    ...(obs.unmerged ? { unmerged: true } : {}),
  };
}

function indexObservationEquals(
  a: IndexPathObservation | undefined,
  b: IndexPathObservation | undefined,
): boolean {
  const normA = normalizeIndexObservation(a);
  const normB = normalizeIndexObservation(b);
  if (normA.present !== normB.present) return false;
  if (Boolean(normA.intentToAdd) !== Boolean(normB.intentToAdd)) return false;
  if (Boolean(normA.unmerged) !== Boolean(normB.unmerged)) return false;
  if (normA.entries.length !== normB.entries.length) return false;
  for (let i = 0; i < normA.entries.length; i++) {
    const ea = normA.entries[i]!;
    const eb = normB.entries[i]!;
    if (ea.stage !== eb.stage || ea.mode !== eb.mode || ea.oid !== eb.oid) {
      return false;
    }
  }
  return true;
}

function normalizeWorkingObservation(
  obs: WorkingPathObservation | undefined,
): WorkingPathObservation {
  if (!obs || obs.kind === 'absent') {
    return { kind: 'absent' };
  }
  return {
    kind: obs.kind,
    ...(obs.mode ? { mode: obs.mode } : {}),
    ...(obs.sha256 ? { sha256: obs.sha256 } : {}),
  };
}

function workingObservationEquals(
  a: WorkingPathObservation | undefined,
  b: WorkingPathObservation | undefined,
): boolean {
  const normA = normalizeWorkingObservation(a);
  const normB = normalizeWorkingObservation(b);
  return (
    normA.kind === normB.kind &&
    (normA.mode ?? '') === (normB.mode ?? '') &&
    (normA.sha256 ?? '') === (normB.sha256 ?? '')
  );
}

/**
 * Compares a saved two-layer snapshot (`baseline`) against the live snapshot (`current`)
 * and classifies drift into `headMoved`, `indexDriftPaths`, `workingDriftPaths`, and `hasAnyDrift`.
 */
export function compareGitTwoLayerSnapshot(
  baseline: Pick<GitTwoLayerSnapshot, 'headSha' | 'indexLayer' | 'workingLayer'>,
  current: Pick<GitTwoLayerSnapshot, 'headSha' | 'indexLayer' | 'workingLayer'>,
): GitTwoLayerDriftComparison {
  const headMoved = (baseline.headSha ?? null) !== (current.headSha ?? null);

  const indexPaths = Array.from(
    new Set<string>([
      ...Object.keys(baseline.indexLayer),
      ...Object.keys(current.indexLayer),
    ]),
  )
    .filter((p) => !isExcludedMissionSpecPath(p))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const indexDriftPaths: string[] = [];
  for (const p of indexPaths) {
    if (!indexObservationEquals(baseline.indexLayer[p], current.indexLayer[p])) {
      indexDriftPaths.push(p);
    }
  }

  const workingPaths = Array.from(
    new Set<string>([
      ...Object.keys(baseline.workingLayer),
      ...Object.keys(current.workingLayer),
    ]),
  )
    .filter((p) => !isExcludedMissionSpecPath(p))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const workingDriftPaths: string[] = [];
  for (const p of workingPaths) {
    if (!workingObservationEquals(baseline.workingLayer[p], current.workingLayer[p])) {
      workingDriftPaths.push(p);
    }
  }

  const hasAnyDrift =
    headMoved || indexDriftPaths.length > 0 || workingDriftPaths.length > 0;

  return {
    headMoved,
    indexDriftPaths,
    workingDriftPaths,
    hasAnyDrift,
  };
}
