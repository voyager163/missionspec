import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import {
  type ApproveOptions,
  type ApproveResultData,
  encodeHandoffRef,
  executeApprove,
} from '../../core/reapproval.js';

export { type ApproveOptions, type ApproveResultData, encodeHandoffRef, executeApprove };

export function registerApproveCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'approve')) {
    return;
  }
  program
    .command('approve')
    .description('Interactively approve a validated change revision and snapshot its plan')
    .argument('<id>', 'Change identifier to approve')
    .requiredOption('--revision <digest>', 'Exact 64-character SHA-256 plan revision digest')
    .option(
      '--from-checkpoint <checkpointId>',
      'Source checkpoint ID when reapproving a paused or restored handoff',
    )
    .option(
      '--accept-head-change',
      'Confirm intentional Git HEAD movement since the paused checkpoint',
    )
    .action(
      async (
        id: string,
        opts: { revision: string; fromCheckpoint?: string; acceptHeadChange?: boolean },
      ) => {
        const ctx = getContext();
        const result = await executeApprove({
          cwd: ctx.cwd,
          id,
          revision: opts.revision,
          fromCheckpoint: opts.fromCheckpoint,
          acceptHeadChange: Boolean(opts.acceptHeadChange),
          prompt: ctx.prompt,
        });

        const humanLines = [
          `Approved change "${result.changeId}" at revision ${result.revision}`,
          `  Snapshot: ${result.snapshotPath}`,
          ...(result.checkpointId ? [`  Successor checkpoint: ${result.checkpointId}`] : []),
        ];

        ctx.setResult({
          command: 'approve',
          data: result,
          humanText: humanLines.join('\n'),
        });
      },
    );
}
