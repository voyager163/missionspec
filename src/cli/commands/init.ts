import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { executeInit, parseHostFamiliesOption } from '../../hosts/installer.js';

export function registerInitCommand(program: Command, getContext: () => CliContext): void {
  program
    .command('init')
    .description('Initialize MissionSpec in the current Git worktree')
    .option('--agents <families>', 'Comma-separated host families (copilot,codex,claude)')
    .option('--dry-run', 'Preview changes without writing files')
    .option('--yes', 'Confirm non-interactive installation')
    .action(async (opts: { agents?: string; dryRun?: boolean; yes?: boolean }) => {
      const ctx = getContext();
      if (opts.dryRun && opts.yes) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'Cannot combine --dry-run and --yes on "missionspec init".',
        );
      }

      const agents = opts.agents ? parseHostFamiliesOption(opts.agents) : undefined;
      if (!opts.dryRun && !ctx.prompt.isInteractiveTTY() && (!agents || !opts.yes)) {
        throw new MissionSpecError(
          'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
          'Non-interactive "missionspec init" requires both --agents <families> and --yes.',
        );
      }

      const result = await executeInit({
        cwd: ctx.cwd,
        agents,
        dryRun: Boolean(opts.dryRun),
        yes: Boolean(opts.yes),
        prompt: ctx.prompt,
      });

      const humanLines = [
        result.dryRun
          ? `MissionSpec init preview (hosts: ${result.hosts.join(', ')})`
          : `Initialized MissionSpec in worktree ${result.sourceWorktreeId} (hosts: ${result.hosts.join(', ')})`,
        `  Created: ${result.created.length}, Updated: ${result.updated.length}, Kept: ${result.kept.length}, Conflicted: ${result.conflicted.length}`,
        `  Desktop map: ${result.mapPath} (open this worktree folder in your desktop client to inspect specs)`,
      ];

      ctx.setResult({
        command: 'init',
        data: result,
        humanText: humanLines.join('\n'),
      });
    });
}
