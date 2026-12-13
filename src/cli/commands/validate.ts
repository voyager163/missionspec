import * as fs from 'node:fs';
import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import {
  loadCanonicalSpecsMap,
  sortValidationFindings,
  validateChangeDirectory,
} from '../../core/planner.js';
import { resolveWorkspace } from '../../core/root-resolver.js';
import type { ValidationFinding } from '../../core/types.js';

export interface ValidateResultData {
  valid: boolean;
  findings: ValidationFinding[];
}

export async function executeValidate(
  cwd: string,
  options: { id?: string; all?: boolean },
): Promise<ValidateResultData> {
  const ws = await resolveWorkspace(cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  if (options.id && options.all) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      'Cannot specify both a change <id> and --all on "missionspec validate".',
    );
  }

  const canonical = loadCanonicalSpecsMap(ws.missionSpecRoot);
  const findings: ValidationFinding[] = [...canonical.findings];

  const changesDir = ws.resolveSafeRelativePath('.missionspec/changes', '.missionspec');
  if (fs.existsSync(changesDir) && fs.lstatSync(changesDir).isSymbolicLink()) {
    throw new MissionSpecError(
      'INVALID_PATH',
      'Changes directory ".missionspec/changes" must not be a symbolic link.',
      { path: '.missionspec/changes' },
    );
  }
  const allChangeIds = fs.existsSync(changesDir)
    ? fs
        .readdirSync(changesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort()
    : [];

  let targetIds: string[];
  if (options.id) {
    targetIds = [options.id.trim()];
  } else if (options.all || allChangeIds.length <= 1) {
    targetIds = allChangeIds;
  } else {
    throw new MissionSpecError(
      'CHANGE_AMBIGUOUS',
      `Multiple active changes exist (${allChangeIds.join(', ')}). Specify a change <id> or pass --all.`,
      { relatedIds: allChangeIds },
    );
  }

  for (const cid of targetIds) {
    const res = validateChangeDirectory(ws.missionSpecRoot, cid, canonical);
    for (const f of res.findings) {
      // Avoid duplicating canonical findings already in `findings`
      if (
        !findings.some(
          (existing) =>
            existing.code === f.code &&
            existing.path === f.path &&
            existing.message === f.message,
        )
      ) {
        findings.push(f);
      }
    }
  }

  const sorted = sortValidationFindings(findings);
  const hasErrors = sorted.some((f) => f.severity === 'error');

  return {
    valid: !hasErrors,
    findings: sorted,
  };
}

export function registerValidateCommand(program: Command, getContext: () => CliContext): void {
  program
    .command('validate')
    .description('Validate schemas, stable ID references, criterion coverage, and task DAG')
    .argument('[id]', 'Optional change ID to validate')
    .option('--all', 'Validate all active changes and canonical specifications')
    .action(async (id: string | undefined, opts: { all?: boolean }) => {
      const ctx = getContext();
      const result = await executeValidate(ctx.cwd, { id, all: Boolean(opts.all) });

      if (!result.valid) {
        const errorItems = result.findings
          .filter((f) => f.severity === 'error')
          .map((f) => ({
            code: f.code,
            message: f.message,
            ...(f.path ? { path: f.path } : {}),
            ...(f.relatedIds ? { relatedIds: f.relatedIds } : {}),
          }));
        throw new MissionSpecError(
          errorItems[0]?.code ?? 'SCHEMA_VALIDATION_FAILED',
          errorItems[0]?.message ?? 'Validation failed.',
          {
            path: errorItems[0]?.path,
            relatedIds: errorItems[0]?.relatedIds,
            exitCode: 1,
            data: result,
            additionalErrors: errorItems.slice(1),
          },
        );
      }

      ctx.setResult({
        command: 'validate',
        data: result,
        humanText: 'Validation passed (0 errors).',
      });
    });
}
