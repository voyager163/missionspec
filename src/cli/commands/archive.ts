import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { executeArchive, executeArchiveRecover } from '../../core/archive.js';

function parseOptionalGeneration(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --generation "${raw}". Expected a non-negative integer.`,
    );
  }
  return Number.parseInt(raw.trim(), 10);
}

export function registerArchiveCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'archive')) {
    return;
  }
  const archiveCmd = program
    .command('archive')
    .description(
      'Preview or apply canonical specification publication and archive a completed change',
    )
    .argument('[id]', 'Change identifier to archive')
    .argument('[extra]', 'Subcommand argument when invoking archive recover')
    .option('--dry-run', 'Preview canonical specification diff without writing files')
    .option('--revision <digest>', 'Approved 64-hex revision digest (required to apply)')
    .option('--session <uuid>', 'Active writer session UUID')
    .option('--generation <n>', 'Active writer generation number')
    .action(
      async (
        idOrSubcmd: string | undefined,
        extraArg: string | undefined,
        opts: {
          dryRun?: boolean;
          revision?: string;
          session?: string;
          generation?: string;
        },
      ) => {
        const ctx = getContext();

        if (idOrSubcmd === 'recover') {
          if (!extraArg) {
            throw new MissionSpecError(
              'USAGE_ERROR',
              'Missing recovery action for "missionspec archive recover <finish|rollback>".',
            );
          }
          const action = extraArg.trim() as 'finish' | 'rollback';
          const recResult = await executeArchiveRecover({
            cwd: ctx.cwd,
            action,
            prompt: ctx.prompt,
          });
          ctx.setResult({
            command: 'archive recover',
            data: recResult,
            humanText: `Archive recovery (${recResult.action}) completed for "${recResult.changeId}" (${recResult.phase}).`,
            exitCode: 0,
          });
          return;
        }

        if (!idOrSubcmd) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Missing required change <id> for "missionspec archive <id>".',
          );
        }

        const result = await executeArchive({
          cwd: ctx.cwd,
          changeId: idOrSubcmd,
          dryRun: Boolean(opts.dryRun),
          revision: opts.revision,
          sessionId: opts.session,
          generation: parseOptionalGeneration(opts.generation),
        });

        const summaryText = result.dryRun
          ? `Archive preview for "${result.changeId}" (revision ${result.revision}): ${result.diff.capabilitiesUpdated.length} capability file(s) affected.`
          : `Archived "${result.changeId}" to ${result.archivedPath} (updated ${result.diff.capabilitiesUpdated.length} capability file(s)).`;

        ctx.setResult({
          command: 'archive',
          data: result,
          humanText: summaryText,
          exitCode: 0,
        });
      },
    );

  void archiveCmd;
}
