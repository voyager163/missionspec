import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { executeRecover } from '../../core/recovery.js';

export function registerRecoverCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'recover')) {
    return;
  }
  program
    .command('recover')
    .description(
      'Complete an interrupted claim, Pause, reapproval, or checkpoint reconciliation transaction in the developer terminal',
    )
    .argument('<id>', 'Change identifier')
    .requiredOption('--transaction <uuid>', 'Interrupted transaction UUID')
    .option(
      '--accept-git-edits',
      'Review and confirm additional Git index or working-tree edits made during interruption (A50, A53, A56, A60)',
    )
    .action(
      async (
        id: string,
        opts: { transaction: string; acceptGitEdits?: boolean },
      ) => {
        const ctx = getContext();
        const result = await executeRecover({
          cwd: ctx.cwd,
          changeId: id,
          transactionId: opts.transaction,
          acceptGitEdits: Boolean(opts.acceptGitEdits),
          prompt: ctx.prompt,
        });

        ctx.setResult({
          command: 'recover',
          data: result,
          humanText: `Recovered ${result.operation} transaction ${result.transactionId} for "${result.changeId}" (generation ${result.generation}).`,
          exitCode: 0,
        });
      },
    );
}
