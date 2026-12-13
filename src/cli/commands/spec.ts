import * as fs from 'node:fs';
import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { observePendingTransactions } from '../../core/journal.js';
import { readJsonSync } from '../../core/record-store.js';
import { resolveWorkspace } from '../../core/root-resolver.js';
import type {
  CanonicalCriterion,
  CanonicalRequirement,
  CanonicalSpecFile,
} from '../../core/types.js';

export interface LoadedCanonicalSpec {
  capability: string;
  relPath: string;
  spec: CanonicalSpecFile;
}

export async function loadCanonicalSpecsSnapshot(cwd: string): Promise<LoadedCanonicalSpec[]> {
  const ws = await resolveWorkspace(cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  // Check for unresolved canonical write (Archive journal) per A41
  const txObs = await observePendingTransactions(ws.missionSpecGitDir);
  if ((txObs.kind === 'live' || txObs.kind === 'interrupted') && txObs.journal.operation === 'archive') {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Cannot read canonical specs while Archive transaction "${txObs.journal.transactionId}" for change "${txObs.journal.changeId}" is pending recovery.`,
      {
        path: `.missionspec/specs`,
        relatedIds: [txObs.journal.changeId, txObs.journal.transactionId],
      },
    );
  }

  const specsDir = ws.resolveSafeRelativePath('.missionspec/specs', '.missionspec');
  if (!fs.existsSync(specsDir)) {
    return [];
  }
  if (fs.lstatSync(specsDir).isSymbolicLink()) {
    throw new MissionSpecError(
      'INVALID_PATH',
      'Canonical specifications directory ".missionspec/specs" must not be a symbolic link.',
      { path: '.missionspec/specs' },
    );
  }

  const files = fs
    .readdirSync(specsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  const loaded: LoadedCanonicalSpec[] = [];
  const reqOriginById = new Map<string, string>();
  const critOriginById = new Map<string, string>();

  for (const file of files) {
    const expectedCap = file.slice(0, -'.json'.length);
    const relPath = `.missionspec/specs/${file}`;
    const absPath = ws.resolveSafeRelativePath(relPath, '.missionspec/specs');
    const spec = readJsonSync<CanonicalSpecFile>('canonical-spec', absPath, relPath);

    if (spec.capability !== expectedCap) {
      throw new MissionSpecError(
        'SCHEMA_VALIDATION_FAILED',
        `Canonical spec capability "${spec.capability}" does not match filename "${relPath}".`,
        { path: relPath },
      );
    }

    for (const req of spec.requirements) {
      const prevReqPath = reqOriginById.get(req.id);
      if (prevReqPath !== undefined) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Duplicate canonical requirement ID "${req.id}" found in "${prevReqPath}" and "${relPath}".`,
          { path: relPath, relatedIds: [req.id] },
        );
      }
      reqOriginById.set(req.id, relPath);

      for (const crit of req.criteria) {
        const prevCritPath = critOriginById.get(crit.id);
        if (prevCritPath !== undefined) {
          throw new MissionSpecError(
            'SCHEMA_VALIDATION_FAILED',
            `Duplicate canonical criterion ID "${crit.id}" found in "${prevCritPath}" and "${relPath}".`,
            { path: relPath, relatedIds: [crit.id] },
          );
        }
        critOriginById.set(crit.id, relPath);
      }
    }

    loaded.push({
      capability: spec.capability,
      relPath,
      spec,
    });
  }

  // Re-verify no Archive transaction started or remained pending during the snapshot scan (F-021)
  const txObsAfter = await observePendingTransactions(ws.missionSpecGitDir);
  if (
    (txObsAfter.kind === 'live' || txObsAfter.kind === 'interrupted') &&
    txObsAfter.journal.operation === 'archive'
  ) {
    throw new MissionSpecError(
      'RECOVERY_REQUIRED',
      `Cannot read canonical specs while Archive transaction "${txObsAfter.journal.transactionId}" for change "${txObsAfter.journal.changeId}" is pending recovery.`,
      {
        path: `.missionspec/specs`,
        relatedIds: [txObsAfter.journal.changeId, txObsAfter.journal.transactionId],
      },
    );
  }

  loaded.sort((a, b) => (a.capability < b.capability ? -1 : a.capability > b.capability ? 1 : 0));
  return loaded;
}

export interface SpecListItem {
  capability: string;
  path: string;
  requirementCount: number;
}

export async function executeSpecList(cwd: string): Promise<{ capabilities: SpecListItem[] }> {
  const loaded = await loadCanonicalSpecsSnapshot(cwd);
  return {
    capabilities: loaded.map((item) => ({
      capability: item.capability,
      path: item.relPath,
      requirementCount: item.spec.requirements.length,
    })),
  };
}

export type SpecShowResultData =
  | {
      kind: 'capability';
      capability: string;
      path: string;
      record: CanonicalSpecFile;
    }
  | {
      kind: 'requirement';
      capability: string;
      path: string;
      record: CanonicalRequirement;
    }
  | {
      kind: 'criterion';
      capability: string;
      requirementId: string;
      path: string;
      record: CanonicalCriterion;
    };

export async function executeSpecShow(cwd: string, queryId: string): Promise<SpecShowResultData> {
  const target = queryId.trim();
  if (!target) {
    throw new MissionSpecError('USAGE_ERROR', 'A capability slug, R-<uuid>, or AC-<uuid> is required.');
  }

  const loaded = await loadCanonicalSpecsSnapshot(cwd);

  if (target.startsWith('R-')) {
    for (const item of loaded) {
      const req = item.spec.requirements.find((r) => r.id === target);
      if (req) {
        return {
          kind: 'requirement',
          capability: item.capability,
          path: item.relPath,
          record: req,
        };
      }
    }
    throw new MissionSpecError(
      'SPEC_NOT_FOUND',
      `Canonical requirement "${target}" was not found in .missionspec/specs/.`,
      { relatedIds: [target] },
    );
  }

  if (target.startsWith('AC-')) {
    for (const item of loaded) {
      for (const req of item.spec.requirements) {
        const crit = req.criteria.find((c) => c.id === target);
        if (crit) {
          return {
            kind: 'criterion',
            capability: item.capability,
            requirementId: req.id,
            path: item.relPath,
            record: crit,
          };
        }
      }
    }
    throw new MissionSpecError(
      'SPEC_NOT_FOUND',
      `Canonical acceptance criterion "${target}" was not found in .missionspec/specs/.`,
      { relatedIds: [target] },
    );
  }

  const capMatch = loaded.find((item) => item.capability === target);
  if (capMatch) {
    return {
      kind: 'capability',
      capability: capMatch.capability,
      path: capMatch.relPath,
      record: capMatch.spec,
    };
  }

  throw new MissionSpecError(
    'SPEC_NOT_FOUND',
    `Canonical capability "${target}" was not found in .missionspec/specs/.`,
    { relatedIds: [target] },
  );
}

export function registerSpecCommand(program: Command, getContext: () => CliContext): void {
  const specCmd = program
    .command('spec')
    .description('Read-only lookup of canonical capabilities, requirements, and criteria (A41)');

  specCmd
    .command('list')
    .description('List canonical capabilities and requirement counts')
    .action(async () => {
      const ctx = getContext();
      const result = await executeSpecList(ctx.cwd);
      const humanText =
        result.capabilities.length === 0
          ? 'No canonical specifications found in .missionspec/specs/.'
          : result.capabilities
              .map((c) => `${c.capability} (${c.requirementCount} requirements) — ${c.path}`)
              .join('\n');

      ctx.setResult({
        command: 'spec list',
        data: result,
        humanText,
      });
    });

  specCmd
    .command('show')
    .description('Show a canonical capability, requirement (R-<uuid>), or criterion (AC-<uuid>)')
    .argument('<id>', 'Capability slug, R-<uuid>, or AC-<uuid>')
    .action(async (id: string) => {
      const ctx = getContext();
      const result = await executeSpecShow(ctx.cwd, id);
      ctx.setResult({
        command: 'spec show',
        data: result,
        humanText: `${result.kind}: ${result.capability} (${result.path})\n${JSON.stringify(result.record, null, 2)}`,
      });
    });
}
