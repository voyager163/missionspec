import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_VERSION } from '../cli/dispatcher.js';
import { type CliErrorItem, MissionSpecError } from '../cli/errors.js';
import type { HostFamily, InteractivePromptPort } from '../cli/terminal.js';
import { faultInjector } from '../core/fault-injection.js';
import { readInitJournal, retireInitJournal, writeInitJournal } from '../core/journal.js';
import { withOrderedLocks } from '../core/locks.js';
import {
  assertWriteCompatibility,
  readJsonSync,
  sha256File,
  sha256Hex,
  writeJsonAtomicSync,
  writeTextAtomicSync,
} from '../core/record-store.js';
import { readWorktreeIdFromGitDir, resolveWorkspace } from '../core/root-resolver.js';
import type {
  HandoffsFile,
  InitJournalEntry,
  InitJournalRecord,
  ManagedSkillFileEntry,
  ManagedSkillsManifest,
  MissionSpecConfig,
  WriterRecord,
} from '../core/types.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { copilotAdapter } from './copilot.js';
import { MISSIONSPEC_MAP_PATH, renderMissionSpecMap } from './missionspec-map.js';
import {
  ALL_HOST_FAMILIES,
  CANONICAL_SKILL_NAMES,
  type CanonicalSkillName,
  type HostAdapter,
} from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ADAPTER_BY_FAMILY: Record<HostFamily, HostAdapter> = {
  copilot: copilotAdapter,
  codex: codexAdapter,
  claude: claudeAdapter,
};

function resolveBundledSkillsDir(): string {
  const candidate = path.resolve(__dirname, '../../skills');
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  throw new Error(`Unable to locate bundled skills directory at ${candidate}`);
}

export function readCanonicalSkillContent(skillName: CanonicalSkillName): string {
  const skillPath = path.join(resolveBundledSkillsDir(), skillName, 'SKILL.md');
  return fs.readFileSync(skillPath, 'utf8').replace(/\r\n/g, '\n');
}

export interface DesiredManagedFile {
  path: string; // POSIX relative path
  content: string;
  targetHash: string;
}

export function buildDesiredManagedFiles(families: readonly HostFamily[]): DesiredManagedFile[] {
  const items: DesiredManagedFile[] = [];
  const mapContent = renderMissionSpecMap().replace(/\r\n/g, '\n');
  items.push({
    path: MISSIONSPEC_MAP_PATH,
    content: mapContent,
    targetHash: sha256Hex(Buffer.from(mapContent, 'utf8')),
  });

  const uniqueFamilies = Array.from(new Set(families));
  for (const fam of uniqueFamilies) {
    const adapter = ADAPTER_BY_FAMILY[fam];
    for (const skillName of CANONICAL_SKILL_NAMES) {
      const relPath = adapter.getSkillRelativePath(skillName);
      const content = readCanonicalSkillContent(skillName);
      items.push({
        path: relPath,
        content,
        targetHash: sha256Hex(Buffer.from(content, 'utf8')),
      });
    }
  }

  items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return items;
}

export function computeCandidateDigest(
  families: readonly HostFamily[],
  desiredFiles: readonly DesiredManagedFile[],
): string {
  const h = crypto.createHash('sha256');
  h.update(`version:${PACKAGE_VERSION}\n`, 'utf8');
  h.update(`families:${[...families].sort().join(',')}\n`, 'utf8');
  for (const f of desiredFiles) {
    h.update(`${f.path}:${f.targetHash}\n`, 'utf8');
  }
  return h.digest('hex');
}

function ensureWorktreeRuntimeRecords(
  worktreeRoot: string,
  missionSpecGitDir: string,
  missionSpecRoot: string,
): string {
  fs.mkdirSync(missionSpecGitDir, { recursive: true });
  let sourceWorktreeId = readWorktreeIdFromGitDir(missionSpecGitDir);
  if (!sourceWorktreeId) {
    sourceWorktreeId = crypto.randomUUID().toLowerCase();
    writeTextAtomicSync(
      path.join(missionSpecGitDir, 'worktree-id.json'),
      `${JSON.stringify({ schemaVersion: 1, sourceWorktreeId }, null, 2)}\n`,
    );
  }

  // Initialize handoffs.json once per worktree; preserve existing on repeat-init (A14)
  const handoffsPath = path.join(missionSpecGitDir, 'handoffs.json');
  if (!fs.existsSync(handoffsPath)) {
    const handoffs: HandoffsFile = {
      schemaVersion: 1,
      sourceWorktreeId,
      entries: {},
    };
    writeJsonAtomicSync('handoffs', handoffsPath, handoffs);
  }

  // Initialize writer.json once per worktree; preserve existing generation/owner on repeat-init (A14)
  const gitWriterPath = path.join(missionSpecGitDir, 'writer.json');
  const runtimeWriterPath = path.join(missionSpecRoot, '.runtime', 'writer.json');
  if (!fs.existsSync(gitWriterPath) && !fs.existsSync(runtimeWriterPath)) {
    const initialWriter: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 0,
      owner: null,
    };
    writeJsonAtomicSync('writer', gitWriterPath, initialWriter);
    writeJsonAtomicSync('writer', runtimeWriterPath, initialWriter);
  } else if (fs.existsSync(gitWriterPath) && !fs.existsSync(runtimeWriterPath)) {
    const existing = readJsonSync<WriterRecord>('writer', gitWriterPath);
    writeJsonAtomicSync('writer', runtimeWriterPath, existing);
  }

  // Ensure .missionspec/.gitignore ignores .runtime/
  const gitignorePath = path.join(missionSpecRoot, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    writeTextAtomicSync(gitignorePath, '.runtime/\n');
  }

  // Ensure specs, changes, archive directories exist
  fs.mkdirSync(path.join(missionSpecRoot, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(missionSpecRoot, 'changes'), { recursive: true });
  fs.mkdirSync(path.join(missionSpecRoot, 'archive'), { recursive: true });

  return sourceWorktreeId;
}

export interface InitOrRefreshOptions {
  cwd: string;
  agents?: HostFamily[];
  dryRun?: boolean;
  yes?: boolean;
  prompt: InteractivePromptPort;
}

export interface InitResultData {
  sourceWorktreeId: string | null;
  hosts: HostFamily[];
  dryRun: boolean;
  created: string[];
  kept: string[];
  updated: string[];
  conflicted: string[];
  mapPath: string;
}

export interface RefreshResultData {
  packageVersion: string;
  hosts: HostFamily[];
  dryRun: boolean;
  created: string[];
  kept: string[];
  updated: string[];
  conflicted: string[];
}

export function parseHostFamiliesOption(raw: string): HostFamily[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'At least one host family must be specified for --agents (copilot, codex, claude).',
    );
  }
  const result: HostFamily[] = [];
  for (const p of parts) {
    if (!(ALL_HOST_FAMILIES as readonly string[]).includes(p)) {
      throw new MissionSpecError(
        'USAGE_ERROR',
        `Unknown host family "${p}". Valid options: copilot, codex, claude.`,
      );
    }
    const fam = p as HostFamily;
    if (!result.includes(fam)) {
      result.push(fam);
    }
  }
  return result;
}

export async function executeInit(options: InitOrRefreshOptions): Promise<InitResultData> {
  const ws = await resolveWorkspace(options.cwd);
  assertWriteCompatibility(ws);

  const existingConfigPath = path.join(ws.worktreeRoot, '.missionspec/config.json');
  const existingConfig = fs.existsSync(existingConfigPath)
    ? readJsonSync<MissionSpecConfig>('config', existingConfigPath, '.missionspec/config.json')
    : null;

  let selectedFamilies: HostFamily[];
  if (options.agents && options.agents.length > 0) {
    selectedFamilies = [...options.agents];
  } else if (options.dryRun && existingConfig) {
    selectedFamilies = [...existingConfig.hosts];
  } else if (options.yes && existingConfig) {
    selectedFamilies = [...existingConfig.hosts];
  } else {
    selectedFamilies = await options.prompt.selectHosts(
      ALL_HOST_FAMILIES,
      existingConfig?.hosts ?? ['copilot', 'codex', 'claude'],
    );
  }

  const desiredFiles = buildDesiredManagedFiles(selectedFamilies);
  const candidateDigest = computeCandidateDigest(selectedFamilies, desiredFiles);
  const managedManifestPath = path.join(ws.worktreeRoot, '.missionspec/managed-skills.json');
  const existingManifest = fs.existsSync(managedManifestPath)
    ? readJsonSync<ManagedSkillsManifest>(
        'managed-skills',
        managedManifestPath,
        '.missionspec/managed-skills.json',
      )
    : null;
  const recordedHashByPath = new Map<string, string>();
  for (const entry of existingManifest?.files ?? []) {
    recordedHashByPath.set(entry.path, entry.sha256);
  }

  if (options.dryRun) {
    const created: string[] = [];
    const kept: string[] = [];
    const updated: string[] = [];
    const conflicted: string[] = [];

    for (const desired of desiredFiles) {
      const absPath = ws.resolveSafeRelativePath(desired.path);
      const recordedHash = recordedHashByPath.get(desired.path);
      if (!fs.existsSync(absPath)) {
        created.push(desired.path);
      } else {
        const currentHash = sha256File(absPath);
        if (recordedHash !== undefined) {
          if (currentHash === desired.targetHash && recordedHash === desired.targetHash) {
            kept.push(desired.path);
          } else if (currentHash === recordedHash) {
            updated.push(desired.path);
          } else {
            conflicted.push(desired.path);
          }
        } else {
          conflicted.push(desired.path);
        }
      }
    }

    return {
      sourceWorktreeId: ws.sourceWorktreeId,
      hosts: selectedFamilies,
      dryRun: true,
      created,
      kept,
      updated,
      conflicted,
      mapPath: MISSIONSPEC_MAP_PATH,
    };
  }

  if (!options.yes) {
    const confirmed = await options.prompt.confirm(
      `Initialize MissionSpec for hosts [${selectedFamilies.join(', ')}] in ${ws.worktreeRoot}?`,
    );
    if (!confirmed) {
      throw new MissionSpecError('OPERATION_FAILED', 'Initialization cancelled by developer.');
    }
  }

  return await withOrderedLocks(ws.missionSpecGitDir, [{ kind: 'bootstrap' }], async () => {
    assertWriteCompatibility(ws);

    const pendingJournal = readInitJournal(ws.missionSpecGitDir);
    if (pendingJournal) {
      const sameFamilies =
        pendingJournal.selectedFamilies.length === selectedFamilies.length &&
        [...pendingJournal.selectedFamilies].sort().join(',') ===
          [...selectedFamilies].sort().join(',');
      if (!sameFamilies || pendingJournal.candidateDigest !== candidateDigest) {
        throw new MissionSpecError(
          'RECOVERY_REQUIRED',
          `An interrupted init journal exists for families [${pendingJournal.selectedFamilies.join(', ')}]. Re-run with the original options to finish recovery.`,
          { path: path.join(ws.missionSpecGitDir, 'init.json') },
        );
      }
    }

    const worktreeRootMissionSpec = path.join(ws.worktreeRoot, '.missionspec');
    const sourceWorktreeId = ensureWorktreeRuntimeRecords(
      ws.worktreeRoot,
      ws.missionSpecGitDir,
      worktreeRootMissionSpec,
    );

    const journalEntriesByPath = new Map<string, InitJournalEntry>();
    if (pendingJournal) {
      for (const e of pendingJournal.entries) {
        journalEntriesByPath.set(e.path, { ...e });
      }
    } else {
      for (const desired of desiredFiles) {
        const absPath = ws.resolveSafeRelativePath(desired.path);
        const recordedHash = recordedHashByPath.get(desired.path);
        const exists = fs.existsSync(absPath);
        const currentHash = exists ? sha256File(absPath) : null;

        let priorOwnership: 'absent' | 'managed' | 'unmanaged';
        let operation: 'create' | 'update' | 'keep';

        if (recordedHash !== undefined) {
          priorOwnership = 'managed';
          if (currentHash === desired.targetHash && recordedHash === desired.targetHash) {
            operation = 'keep';
          } else if (currentHash === recordedHash) {
            operation = 'update';
          } else {
            operation = 'keep';
          }
        } else if (!exists) {
          priorOwnership = 'absent';
          operation = 'create';
        } else {
          priorOwnership = 'unmanaged';
          operation = 'keep';
        }

        journalEntriesByPath.set(desired.path, {
          path: desired.path,
          operation,
          priorOwnership,
          priorHash: recordedHash ?? currentHash,
          targetHash: desired.targetHash,
          state: 'planned',
        });
      }
    }

    const activeJournal: InitJournalRecord = {
      schemaVersion: 1,
      operation: 'init',
      transactionFormatVersion: 1,
      transactionId: pendingJournal?.transactionId ?? crypto.randomUUID(),
      sourceWorktreeId,
      candidateDigest,
      selectedFamilies,
      entries: desiredFiles.map((d) => journalEntriesByPath.get(d.path)!),
    };

    // Flush init.json before the first project file write (A14)
    writeInitJournal(ws.missionSpecGitDir, activeJournal);

    const created: string[] = [];
    const kept: string[] = [];
    const updated: string[] = [];
    const conflicted: string[] = [];
    const nextManagedEntries = new Map<string, string>(recordedHashByPath);

    let installedSkillCount = 0;

    for (const desired of desiredFiles) {
      const entry = journalEntriesByPath.get(desired.path)!;
      const absPath = ws.resolveSafeRelativePath(desired.path);
      const exists = fs.existsSync(absPath);
      const currentHash = exists ? sha256File(absPath) : null;

      if (entry.priorOwnership === 'absent') {
        if (!exists) {
          if (entry.state === 'verified') {
            // Reverted/disappeared during interruption: preserve absence and report conflict
            conflicted.push(desired.path);
            nextManagedEntries.delete(desired.path);
            continue;
          }
          entry.state = 'installing';
          writeInitJournal(ws.missionSpecGitDir, activeJournal);
          writeTextAtomicSync(absPath, desired.content);
          entry.state = 'verified';
          writeInitJournal(ws.missionSpecGitDir, activeJournal);
          created.push(desired.path);
          nextManagedEntries.set(desired.path, desired.targetHash);

          if (desired.path !== MISSIONSPEC_MAP_PATH) {
            installedSkillCount++;
            if (installedSkillCount === 1) {
              await faultInjector.hit('init_after_first_skill_install');
            }
          }
        } else if (currentHash === desired.targetHash) {
          // Previously installed in the interrupted run and unmodified
          entry.state = 'verified';
          writeInitJournal(ws.missionSpecGitDir, activeJournal);
          created.push(desired.path);
          nextManagedEntries.set(desired.path, desired.targetHash);
        } else {
          // Newly installed file edited during interruption (A14): preserve bytes and omit from managed ownership!
          conflicted.push(desired.path);
          nextManagedEntries.delete(desired.path);
        }
      } else if (entry.priorOwnership === 'unmanaged') {
        // Pre-existing unmanaged file: preserve untouched and report conflict
        conflicted.push(desired.path);
        nextManagedEntries.delete(desired.path);
      } else {
        // priorOwnership === 'managed'
        const baselineHash = entry.priorHash;
        if (!exists) {
          // User deleted a managed file: preserve deletion and report conflict
          conflicted.push(desired.path);
        } else if (currentHash === desired.targetHash && baselineHash === desired.targetHash) {
          entry.state = 'verified';
          kept.push(desired.path);
          nextManagedEntries.set(desired.path, desired.targetHash);
        } else if (currentHash === baselineHash) {
          entry.state = 'installing';
          writeInitJournal(ws.missionSpecGitDir, activeJournal);
          writeTextAtomicSync(absPath, desired.content);
          entry.state = 'verified';
          writeInitJournal(ws.missionSpecGitDir, activeJournal);
          updated.push(desired.path);
          nextManagedEntries.set(desired.path, desired.targetHash);
        } else if (entry.state === 'verified' && currentHash === desired.targetHash) {
          updated.push(desired.path);
          nextManagedEntries.set(desired.path, desired.targetHash);
        } else {
          // User edited a managed file: preserve file and retain prior ownership baseline!
          conflicted.push(desired.path);
          if (baselineHash) {
            nextManagedEntries.set(desired.path, baselineHash);
          }
        }
      }
    }

    // Publish .missionspec/config.json only if changed or absent (zero diff on repeat-init)
    const desiredConfig: MissionSpecConfig = {
      schemaVersion: 1,
      repositoryFormatVersion: 1,
      hosts: selectedFamilies,
      ...(existingConfig?.contextRefs ? { contextRefs: existingConfig.contextRefs } : {}),
    };
    const desiredConfigRaw = `${JSON.stringify(desiredConfig, null, 2)}\n`;
    if (
      !fs.existsSync(existingConfigPath) ||
      fs.readFileSync(existingConfigPath, 'utf8') !== desiredConfigRaw
    ) {
      writeJsonAtomicSync('config', existingConfigPath, desiredConfig);
    }

    // Publish .missionspec/managed-skills.json only if changed or absent
    const sortedManagedFiles: ManagedSkillFileEntry[] = Array.from(nextManagedEntries.entries())
      .map(([p, sha256]) => ({ path: p, sha256 }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const desiredManifest: ManagedSkillsManifest = {
      schemaVersion: 1,
      packageVersion: PACKAGE_VERSION,
      files: sortedManagedFiles,
    };
    const desiredManifestRaw = `${JSON.stringify(desiredManifest, null, 2)}\n`;
    if (
      !fs.existsSync(managedManifestPath) ||
      fs.readFileSync(managedManifestPath, 'utf8') !== desiredManifestRaw
    ) {
      writeJsonAtomicSync('managed-skills', managedManifestPath, desiredManifest);
    }

    await faultInjector.hit('init_after_manifest_publish');

    retireInitJournal(ws.missionSpecGitDir);

    const resultData: InitResultData = {
      sourceWorktreeId,
      hosts: selectedFamilies,
      dryRun: false,
      created,
      kept,
      updated,
      conflicted,
      mapPath: MISSIONSPEC_MAP_PATH,
    };

    if (conflicted.length > 0) {
      const errorItems: CliErrorItem[] = conflicted.map((cPath) => ({
        code: 'FILE_CONFLICT',
        message: `Preserved conflicting or locally modified file at "${cPath}".`,
        path: cPath,
      }));
      throw new MissionSpecError(
        'FILE_CONFLICT',
        errorItems[0]!.message,
        {
          path: errorItems[0]!.path,
          exitCode: 4,
          data: resultData,
          additionalErrors: errorItems.slice(1),
        },
      );
    }

    return resultData;
  });
}

export async function executeSkillsRefresh(
  options: InitOrRefreshOptions,
): Promise<RefreshResultData> {
  const ws = await resolveWorkspace(options.cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }
  assertWriteCompatibility(ws);

  const config = readJsonSync<MissionSpecConfig>('config', ws.configPath, '.missionspec/config.json');
  const managedManifestPath = path.join(ws.missionSpecRoot, 'managed-skills.json');
  if (!fs.existsSync(managedManifestPath)) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      'Missing .missionspec/managed-skills.json in initialized repository.',
      { path: '.missionspec/managed-skills.json' },
    );
  }
  const existingManifest = readJsonSync<ManagedSkillsManifest>(
    'managed-skills',
    managedManifestPath,
    '.missionspec/managed-skills.json',
  );
  const recordedHashByPath = new Map<string, string>();
  for (const entry of existingManifest.files) {
    recordedHashByPath.set(entry.path, entry.sha256);
  }

  const desiredFiles = buildDesiredManagedFiles(config.hosts);

  const created: string[] = [];
  const kept: string[] = [];
  const updated: string[] = [];
  const conflicted: string[] = [];

  if (options.dryRun) {
    for (const desired of desiredFiles) {
      const absPath = ws.resolveSafeRelativePath(desired.path);
      const recordedHash = recordedHashByPath.get(desired.path);
      if (!fs.existsSync(absPath)) {
        if (recordedHash === undefined) {
          created.push(desired.path);
        } else {
          conflicted.push(desired.path);
        }
      } else {
        const currentHash = sha256File(absPath);
        if (recordedHash !== undefined) {
          if (currentHash === desired.targetHash && recordedHash === desired.targetHash) {
            kept.push(desired.path);
          } else if (currentHash === recordedHash) {
            updated.push(desired.path);
          } else {
            conflicted.push(desired.path);
          }
        } else {
          conflicted.push(desired.path);
        }
      }
    }
    return {
      packageVersion: PACKAGE_VERSION,
      hosts: config.hosts,
      dryRun: true,
      created,
      kept,
      updated,
      conflicted,
    };
  }

  if (!options.yes) {
    const confirmed = await options.prompt.confirm(
      `Refresh MissionSpec managed skills for [${config.hosts.join(', ')}]?`,
    );
    if (!confirmed) {
      throw new MissionSpecError('OPERATION_FAILED', 'Skill refresh cancelled by developer.');
    }
  }

  return await withOrderedLocks(ws.missionSpecGitDir, [{ kind: 'bootstrap' }], async () => {
    assertWriteCompatibility(ws);

    const nextManagedEntries = new Map<string, string>(recordedHashByPath);

    for (const desired of desiredFiles) {
      const absPath = ws.resolveSafeRelativePath(desired.path);
      const recordedHash = recordedHashByPath.get(desired.path);
      const exists = fs.existsSync(absPath);
      const currentHash = exists ? sha256File(absPath) : null;

      if (!exists) {
        if (recordedHash === undefined) {
          writeTextAtomicSync(absPath, desired.content);
          created.push(desired.path);
          nextManagedEntries.set(desired.path, desired.targetHash);
        } else {
          // User removed a previously managed file
          conflicted.push(desired.path);
        }
      } else if (recordedHash === undefined) {
        // Unmanaged collision on disk
        conflicted.push(desired.path);
      } else if (currentHash === desired.targetHash && recordedHash === desired.targetHash) {
        kept.push(desired.path);
      } else if (currentHash === recordedHash) {
        // Unmodified managed file from previous version -> safe to update
        writeTextAtomicSync(absPath, desired.content);
        updated.push(desired.path);
        nextManagedEntries.set(desired.path, desired.targetHash);
      } else {
        // User edited a managed file -> preserve edits and report conflict
        conflicted.push(desired.path);
      }
    }

    const sortedManagedFiles: ManagedSkillFileEntry[] = Array.from(nextManagedEntries.entries())
      .map(([p, sha256]) => ({ path: p, sha256 }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const nextManifest: ManagedSkillsManifest = {
      schemaVersion: 1,
      packageVersion: PACKAGE_VERSION,
      files: sortedManagedFiles,
    };
    const nextManifestRaw = `${JSON.stringify(nextManifest, null, 2)}\n`;
    if (fs.readFileSync(managedManifestPath, 'utf8') !== nextManifestRaw) {
      writeJsonAtomicSync('managed-skills', managedManifestPath, nextManifest);
    }

    const resultData: RefreshResultData = {
      packageVersion: PACKAGE_VERSION,
      hosts: config.hosts,
      dryRun: false,
      created,
      kept,
      updated,
      conflicted,
    };

    if (conflicted.length > 0) {
      const errorItems: CliErrorItem[] = conflicted.map((cPath) => ({
        code: 'FILE_CONFLICT',
        message: `Preserved conflicting or locally modified file at "${cPath}".`,
        path: cPath,
      }));
      throw new MissionSpecError('FILE_CONFLICT', errorItems[0]!.message, {
        path: errorItems[0]!.path,
        exitCode: 4,
        data: resultData,
        additionalErrors: errorItems.slice(1),
      });
    }

    return resultData;
  });
}
