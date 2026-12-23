import * as fs from 'node:fs';
import { MissionSpecError } from '../cli/errors.js';
import { readPinnedRegularFileInRootSync, workingPathStamp } from './git-observer.js';
import { sha256Hex } from './record-store.js';
import { resolveSafeWorktreePath, resolveWorktreeObservationPath } from './root-resolver.js';
import { parseAndValidateJson } from './schemas.js';
import type { ManagedSkillsManifest } from './types.js';

export interface ManagedPathObservation { stamp: string; sha256: string }
export interface ManagedSkillState { hashes: Map<string, string>; stamp: string | null; sha256: string | null }

function regularFile(abs: string): boolean {
  try { return fs.lstatSync(abs).isFile(); }
  catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
    throw err;
  }
}

export function observeManagedSkills(worktreeRoot: string): ManagedSkillState {
  const hashes = new Map<string, string>();
  const rel = '.missionspec/managed-skills.json', abs = resolveSafeWorktreePath(worktreeRoot, rel);
  const before = workingPathStamp(abs);
  if (!before) return { hashes, stamp: null, sha256: null };
  if (!regularFile(abs)) {
    if (workingPathStamp(abs) !== before) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during Git observation.');
    return { hashes, stamp: before, sha256: null };
  }
  const read = readPinnedRegularFileInRootSync(worktreeRoot, rel, { required: false, label: rel });
  const stamp = workingPathStamp(abs);
  if (stamp !== before || !read) throw new MissionSpecError('OPERATION_FAILED', 'Managed skill manifest changed during Git observation.');
  const sha256 = sha256Hex(read.bytes);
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
  if (!regularFile(abs)) {
    if (workingPathStamp(abs) !== before) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during Git observation.');
    return null;
  }
  const read = readPinnedRegularFileInRootSync(worktreeRoot, relPath, { required: false, label: `managed:${relPath}`, hashOnly: true });
  const stamp = workingPathStamp(abs);
  if (stamp !== before || !read?.sha256) throw new MissionSpecError('OPERATION_FAILED', 'Managed working path changed during Git observation.');
  return { stamp, sha256: read.sha256 };
}
