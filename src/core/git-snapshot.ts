import * as fs from 'node:fs';
import { MissionSpecError } from '../cli/errors.js';
import {
  captureGitAdminObservationsSync,
  decodeGitPathname,
  detectSubmoduleGitlinkDrift,
  directoryMembership,
  findCleanLfsWorkingPathObservations,
  gitIndexStampSync,
  gitMarkerPath,
  isCleanManagedSkillPath,
  isGitExecutableMode,
  isMissionSpecMetadata as isExcludedMissionSpecPath,
  listIgnoredGitDirectories,
  type ManagedPathObservation,
  type ManagedSkillState,
  observeManagedSkills,
  readPinnedRegularFileInRootSync,
  resolveGitWorktreeDirs,
  resolveHeadSha,
  resolveSourceCheckout,
  runGit,
  sameDirectoryMembership,
  sameGitWorktreeRoot,
  verifyManagedPaths,
  verifyManagedSkills,
  withGitObservationScope,
  workingPathStamp,
} from './git-observer.js';
import { sha256Hex } from './record-store.js';
import { resolveSafeWorktreePath, resolveWorktreeObservationPath } from './root-resolver.js';
import type {
  CheckoutIdentity,
  IndexPathObservation,
  IndexStageEntry,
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

interface DirectoryObservation { stamp: string | null; names: string[] }
interface SnapshotDirectoryEntry { name: string; directory: boolean; symlink: boolean }
interface SnapshotMembershipObservation {
  worktreeRoot: string;
  ignored: Set<string>;
  baseline: Map<string, string[]>;
  status: string;
  disallowed: readonly string[];
  admin: () => void;
  managed: ManagedSkillState;
  managedPaths: Map<string, ManagedPathObservation>;
}

function readSnapshotDirectory(abs: string): SnapshotDirectoryEntry[] {
  try {
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during snapshot.');
    return fs.readdirSync(abs, { withFileTypes: true, encoding: 'buffer' })
      .map((entry) => ({ name: decodeGitPathname(entry.name), directory: entry.isDirectory(), symlink: entry.isSymbolicLink() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during snapshot.');
    }
    throw err;
  }
}

export function relevantStatus(stdout: string): string {
  const tokens = stdout.split('\0'), kept: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!token) continue;
    const fields = token.split(' '), p = token.startsWith('? ') ? token.slice(2) : token.startsWith('1 ') ? fields.slice(8).join(' ') : token.startsWith('2 ') ? fields.slice(9).join(' ') : token.startsWith('u ') ? fields.slice(10).join(' ') : '';
    const original = token.startsWith('2 ') ? tokens[++i] ?? '' : '';
    if (!isExcludedMissionSpecPath(p) || !!original && !isExcludedMissionSpecPath(original)) { kept.push(token); if (original) kept.push(original); }
  }
  return kept.join('\0');
}

function inspectWorkingPath(worktreeRoot: string, relPosixPath: string, stamps?: Map<string, string | null>): WorkingPathObservation {
  const absPath = resolveWorktreeObservationPath(worktreeRoot, relPosixPath);
  if (!absPath) return { kind: 'absent' };
  if (stamps && !stamps.has(absPath)) stamps.set(absPath, workingPathStamp(absPath));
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
    const read = readPinnedRegularFileInRootSync(worktreeRoot, relPosixPath, {
      required: true,
      label: `snapshot:${relPosixPath}`,
      hashOnly: true,
    })!;
    if (read.stat.dev !== stat.dev || read.stat.ino !== stat.ino) {
      throw new Error('Snapshot leaf identity changed during inspection.');
    }
    if (!read.sha256) throw new Error('Snapshot file hash unavailable.');
    const mode = isGitExecutableMode(read.stat.mode) ? '100755' : '100644';
    return { kind: 'regular', mode, sha256: read.sha256 };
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
  return withGitObservationScope(() => captureGitTwoLayerSnapshotWithinScope(worktreeRoot, inheritedDisallowedRoots), worktreeRoot, true);
}

async function captureGitTwoLayerSnapshotWithinScope(
  worktreeRoot: string,
  inheritedDisallowedRoots: readonly string[],
  stamps = new Map<string, string | null>(),
  verify = true,
  verifications: Array<() => Promise<void>> = [],
  directories = new Map<string, DirectoryObservation>(),
  expectedWorktreeRoot?: string,
  memberships = new Map<string, SnapshotMembershipObservation>(),
): Promise<GitTwoLayerSnapshot> {
  const dirs = await resolveGitWorktreeDirs(worktreeRoot);
  if (expectedWorktreeRoot && !sameGitWorktreeRoot(dirs.worktreeRoot, expectedWorktreeRoot)) {
    throw new MissionSpecError('OPERATION_FAILED', `Incomplete Git worktree marker in submodule "${expectedWorktreeRoot}".`);
  }
  const disallowedRoots = Array.from(
    new Set([...inheritedDisallowedRoots, dirs.worktreeRoot, dirs.gitAdminDir]),
  );
  const managed = observeManagedSkills(worktreeRoot), managedObservations = new Map<string, ManagedPathObservation>();
  const observeMembership = !!expectedWorktreeRoot || verify;
  const admin = observeMembership ? captureGitAdminObservationsSync(dirs.worktreeRoot, dirs.gitAdminDir) : null;
  const ignored = observeMembership ? await listIgnoredGitDirectories(dirs.worktreeRoot, disallowedRoots) : new Set<string>();
  const membership = observeMembership ? directoryMembership(dirs.worktreeRoot, ignored) : null;
  // Ignored rule files can affect classification even when absent from both Git layers.
  if (membership) for (const dir of membership.keys()) {
    for (const name of ['.gitignore', '.gitattributes']) {
      const file = resolveWorktreeObservationPath(dirs.worktreeRoot, dir ? `${dir}/${name}` : name);
      if (file) stamps.set(file, workingPathStamp(file));
    }
  }
  const [headSha, sourceCheckout] = await Promise.all([
    resolveHeadSha(worktreeRoot, disallowedRoots),
    resolveSourceCheckout(worktreeRoot, disallowedRoots),
  ]);
  const indexStamp = () => gitIndexStampSync(dirs.gitAdminDir);
  const beforeIndex = indexStamp();
  const [lsFilesRes, statusRes, submoduleDrift] = await Promise.all([
    runGit(worktreeRoot, ['ls-files', '-z', '--stage'], { disallowedRoots }),
    runGit(
      worktreeRoot,
      ['status', '-z', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=all'],
      { disallowedRoots },
    ),
    detectSubmoduleGitlinkDrift(worktreeRoot, disallowedRoots, true),
  ]);

  if (membership && admin) memberships.set(dirs.worktreeRoot, {
    worktreeRoot: dirs.worktreeRoot,
    ignored,
    baseline: membership,
    status: statusRes.stdout,
    disallowed: disallowedRoots,
    admin,
    managed,
    managedPaths: managedObservations,
  });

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
  const embeddedGitPaths = new Set<string>();
  const statusTouchedPaths = new Set<string>();
  const workingModifiedPaths = new Set<string>();

  const tokens = statusRes.stdout.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    i++;
    if (!token) continue;

    if (token.startsWith('? ')) {
      const raw = token.slice(2);
      const p = raw.endsWith('/') ? raw.slice(0, -1) : raw;
      if (p && !isExcludedMissionSpecPath(p)) {
        untrackedCandidatePaths.add(p);
        if (raw.endsWith('/')) embeddedGitPaths.add(p);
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
        if (xy === '.M') workingModifiedPaths.add(p);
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
    if (!stageEntriesByPath.has(p) && isCleanManagedSkillPath(worktreeRoot, p, managed.hashes, managedObservations)) continue;
    untrackedPaths.add(p);
    statusTouchedPaths.add(p);
  }

  const cleanLfs = await findCleanLfsWorkingPathObservations(worktreeRoot, [...workingModifiedPaths]);
  for (const [p, observation] of cleanLfs) {
    statusTouchedPaths.delete(p);
    const abs = resolveWorktreeObservationPath(worktreeRoot, p);
    if (!abs || workingPathStamp(abs) !== observation.stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git LFS working tree changed during snapshot.');
    if (!stamps.has(abs)) stamps.set(abs, observation.stamp);
  }

  // All relevant paths = union of tracked files and dirty/untracked paths
  const allPaths = Array.from(
    new Set<string>([...stageEntriesByPath.keys(), ...statusTouchedPaths, ...submoduleDrift.dirtyPaths.filter((p) => !isExcludedMissionSpecPath(p))]),
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const indexLayer: Record<string, IndexPathObservation> = Object.create(null);
  const workingLayer: Record<string, WorkingPathObservation> = Object.create(null);
  const recursivelyObservedGitlinks = new Set<string>();
  const initiallyPopulatedGitlinks = new Set(submoduleDrift.gitPaths);
  const skipWorktreePaths = new Set(submoduleDrift.skipWorktreePaths);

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

    if (entries?.some((e) => e.mode === '160000') || embeddedGitPaths.has(p)) {
      const subDir = resolveWorktreeObservationPath(worktreeRoot, p);
      if (!subDir) { statusTouchedPaths.add(p); workingLayer[p] = { kind: 'absent' }; continue; }
      let subPathStat: fs.Stats | null = null;
      try {
        subPathStat = fs.lstatSync(subDir);
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code !== 'ENOENT') throw err;
      }
      if (!subPathStat) {
        directories.set(subDir, { stamp: null, names: [] });
        if (!skipWorktreePaths.has(p) || initiallyPopulatedGitlinks.has(p)) statusTouchedPaths.add(p);
        workingLayer[p] = { kind: 'absent' };
      } else if (subPathStat.isSymbolicLink() || subPathStat.isFile()) {
        statusTouchedPaths.add(p);
        workingLayer[p] = inspectWorkingPath(worktreeRoot, p, stamps);
      } else if (subPathStat.isDirectory()) {
        let dotGitStat: fs.Stats | null = null;
        try {
          dotGitStat = fs.lstatSync(gitMarkerPath(worktreeRoot, p));
        } catch (err: unknown) {
          const code = (err as { code?: string }).code;
          if (code !== 'ENOENT') throw err;
        }
        if (dotGitStat) {
          const subSnap = await captureGitTwoLayerSnapshotWithinScope(subDir, disallowedRoots, stamps, false, verifications, directories, subDir, memberships);
          recursivelyObservedGitlinks.add(p);
          const gitlink = entries?.find((entry) => entry.stage === 0 && entry.mode === '160000');
          if (subSnap.dirtyPaths.length > 0 || (gitlink && gitlink.oid !== subSnap.headSha)) statusTouchedPaths.add(p);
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
            const stamp = workingPathStamp(absDir);
            const entriesInDir = readSnapshotDirectory(absDir);
            if (!stamp || workingPathStamp(absDir) !== stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during snapshot.');
            directories.set(absDir, { stamp, names: entriesInDir.map((entry) => entry.name) });
            for (const ent of entriesInDir) {
              const childRel = relDir ? `${relDir}/${ent.name}` : ent.name;
              if (ent.directory && !ent.symlink) {
                resolveSafeWorktreePath(subDir, childRel);
                hashedTree.push({ rel: childRel, obs: { kind: 'dir' } });
                walkNonGitSubdir(childRel);
              } else {
                hashedTree.push({ rel: childRel, obs: inspectWorkingPath(subDir, childRel, stamps) });
              }
            }
          };
          walkNonGitSubdir('');
          if (hashedTree.length > 0 || initiallyPopulatedGitlinks.has(p)) statusTouchedPaths.add(p);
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
      const lfs = cleanLfs.get(p);
      if (lfs) {
        const abs = resolveWorktreeObservationPath(worktreeRoot, p);
        if (!abs || workingPathStamp(abs) !== lfs.stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git LFS working tree changed during snapshot.');
      }
      const observation = inspectWorkingPath(worktreeRoot, p, stamps);
      if (lfs && (observation.kind !== 'regular' || observation.mode !== lfs.mode || observation.sha256 !== lfs.sha256)) {
        throw new MissionSpecError('OPERATION_FAILED', 'Git LFS working tree changed during snapshot.');
      }
      workingLayer[p] = observation;
    }
  }

  for (const p of submoduleDrift.stagedPaths) {
    if (!isExcludedMissionSpecPath(p)) statusTouchedPaths.add(p);
  }
  for (const p of submoduleDrift.workingPaths) {
    if (!isExcludedMissionSpecPath(p) && !recursivelyObservedGitlinks.has(p)) statusTouchedPaths.add(p);
  }
  const dirtyPaths = Array.from(statusTouchedPaths).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const verifyRepository = async (): Promise<void> => {
    const finalStatus = await runGit(worktreeRoot, ['status', '-z', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=all'], { disallowedRoots });
    if (relevantStatus(statusRes.stdout) !== relevantStatus(finalStatus.stdout)) throw new MissionSpecError('OPERATION_FAILED', 'Git working tree changed during snapshot.');
    const [endHead, endCheckout] = await Promise.all([resolveHeadSha(worktreeRoot, disallowedRoots), resolveSourceCheckout(worktreeRoot, disallowedRoots)]);
    if (endHead !== headSha || JSON.stringify(endCheckout) !== JSON.stringify(sourceCheckout) || indexStamp() !== beforeIndex) {
      throw new MissionSpecError('OPERATION_FAILED', 'Git checkout or index changed during snapshot.');
    }
    verifyManagedSkills(worktreeRoot, managed);
    verifyManagedPaths(worktreeRoot, managedObservations);
  };
  if (!verify) await verifyRepository();
  verifications.push(verifyRepository);
  if (verify) {
    const verifyMembership = async (observation: SnapshotMembershipObservation): Promise<void> => {
      observation.ignored = await listIgnoredGitDirectories(observation.worktreeRoot, observation.disallowed);
      const current = directoryMembership(observation.worktreeRoot, observation.ignored);
      if (sameDirectoryMembership(observation.baseline, current)) return;
      const final = await runGit(observation.worktreeRoot, ['status', '-z', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=all'], { disallowedRoots: observation.disallowed });
      if (relevantStatus(observation.status) !== relevantStatus(final.stdout)) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule working tree changed during snapshot.');
      observation.baseline = current;
    };
    const verifyAdminAndManaged = (): void => {
      for (const observation of memberships.values()) {
        observation.admin();
        verifyManagedSkills(observation.worktreeRoot, observation.managed);
        verifyManagedPaths(observation.worktreeRoot, observation.managedPaths);
      }
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      for (const check of verifications) await check();
      for (const observation of memberships.values()) await verifyMembership(observation);
      await verifyRepository();
      verifyAdminAndManaged();
      for (const observation of memberships.values()) await verifyMembership(observation);
      await verifyRepository();
      verifyAdminAndManaged();
      // Membership drift during the final parent Git command needs another full pass to classify ignored entries.
      let membershipStable = true;
      for (const observation of memberships.values()) {
        if (!sameDirectoryMembership(observation.baseline, directoryMembership(observation.worktreeRoot, observation.ignored))) membershipStable = false;
      }
      if (!membershipStable) {
        if (attempt === 2) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule working tree changed during snapshot.');
        continue;
      }
      for (const [abs, observation] of directories) {
        if (workingPathStamp(abs) !== observation.stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during snapshot.');
        if (observation.stamp !== null) {
          const names = readSnapshotDirectory(abs).map((entry) => entry.name);
          if (names.length !== observation.names.length || names.some((name, index) => name !== observation.names[index])) {
            throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during snapshot.');
          }
          if (workingPathStamp(abs) !== observation.stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git submodule directory changed during snapshot.');
        }
      }
      for (const [abs, stamp] of stamps) if (workingPathStamp(abs) !== stamp) throw new MissionSpecError('OPERATION_FAILED', 'Git working tree changed during snapshot.');
      break;
    }
  }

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
    if (!indexObservationEquals(Object.hasOwn(baseline.indexLayer, p) ? baseline.indexLayer[p] : undefined, Object.hasOwn(current.indexLayer, p) ? current.indexLayer[p] : undefined)) {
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
    if (!workingObservationEquals(Object.hasOwn(baseline.workingLayer, p) ? baseline.workingLayer[p] : undefined, Object.hasOwn(current.workingLayer, p) ? current.workingLayer[p] : undefined)) {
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
