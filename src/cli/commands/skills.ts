import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { executeSkillsRefresh } from '../../hosts/installer.js';

export function registerSkillsCommand(program: Command, getContext: () => CliContext): void {
  const skillsCmd = program
    .command('skills')
    .description('Manage MissionSpec agent skills installed in this repository');

  skillsCmd
    .command('refresh')
    .description('Refresh unmodified managed skills for configured host families')
    .option('--dry-run', 'Preview skill updates without writing files')
    .option('--yes', 'Confirm non-interactive refresh')
    .action(async (opts: { dryRun?: boolean; yes?: boolean }) => {
      const ctx = getContext();
      if (opts.dryRun && opts.yes) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'Cannot combine --dry-run and --yes on "missionspec skills refresh".',
        );
      }

      if (!opts.dryRun && !ctx.prompt.isInteractiveTTY() && !opts.yes) {
        throw new MissionSpecError(
          'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
          'Non-interactive "missionspec skills refresh" requires --yes.',
        );
      }

      const result = await executeSkillsRefresh({
        cwd: ctx.cwd,
        dryRun: Boolean(opts.dryRun),
        yes: Boolean(opts.yes),
        prompt: ctx.prompt,
      });

      const humanLines = [
        result.dryRun
          ? `MissionSpec skills refresh preview (v${result.packageVersion})`
          : `Refreshed MissionSpec skills (v${result.packageVersion})`,
        `  Created: ${result.created.length}, Updated: ${result.updated.length}, Kept: ${result.kept.length}, Conflicted: ${result.conflicted.length}`,
      ];

      ctx.setResult({
        command: 'skills refresh',
        data: result,
        humanText: humanLines.join('\n'),
      });
    });
}
