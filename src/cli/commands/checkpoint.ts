import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { executeCheckpointReconcile } from '../../core/checkpoint-reconcile.js';

interface CheckpointReconcileFlags {
  handoffRef: string;
  acceptHeadChange?: boolean;
  dryRun?: boolean;
}

export function registerCheckpointCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'checkpoint')) {
    return;
  }
  const checkpointCmd = program
    .command('checkpoint')
    .description('Inspect and reconcile implementation handoff checkpoints');

  checkpointCmd
    .command('reconcile')
    .description('Reconcile developer Git edits or HEAD changes against a paused checkpoint')
    .argument('<id>', 'Named change identifier')
    .requiredOption('--handoff-ref <ref>', 'Opaque 5-field handoff reference to reconcile')
    .option('--accept-head-change', 'Confirm and reconcile a moved Git HEAD')
    .option('--dry-run', 'Preview differences without writing a new checkpoint')
    .action(async (id: string, opts: CheckpointReconcileFlags) => {
      const ctx = getContext();
      const result = await executeCheckpointReconcile({
        cwd: ctx.cwd,
        changeId: id,
        handoffRef: opts.handoffRef,
        acceptHeadChange: Boolean(opts.acceptHeadChange),
        dryRun: Boolean(opts.dryRun),
        prompt: ctx.prompt,
      });

      const humanText = result.dryRun
        ? `Checkpoint reconcile preview for "${result.changeId}" (source: ${result.sourceCheckpointId})`
        : `Reconciled checkpoint for "${result.changeId}" (${result.sourceCheckpointId} -> ${result.targetCheckpointId})`;

      ctx.setResult({
        command: 'checkpoint reconcile',
        data: result,
        humanText,
      });
    });
}
