import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import {
  type TaskTransitionAction,
  type TaskTransitionOptions,
  type TaskTransitionResultData,
  executeTaskTransition,
} from '../../core/tasks.js';

export {
  type TaskTransitionAction,
  type TaskTransitionOptions,
  type TaskTransitionResultData,
  executeTaskTransition,
};

export function registerTaskCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'task')) {
    return;
  }
  program
    .command('task')
    .description('Transition a task state (start, done, block, unblock) under writer fencing')
    .argument('<id>', 'Change identifier')
    .argument('<task-id>', 'Stable task UUID (T-<uuid>)')
    .argument('<action>', 'Transition action: start | done | block | unblock')
    .requiredOption('--revision <digest>', 'Approved 64-character SHA-256 plan revision digest')
    .requiredOption('--session <uuid>', 'Active writer session UUID')
    .requiredOption('--generation <n>', 'Active writer generation integer')
    .option('--note <text>', 'Reason note (required for block and unblock)')
    .action(
      async (
        id: string,
        taskId: string,
        action: string,
        opts: { revision: string; session: string; generation: string; note?: string },
      ) => {
        const ctx = getContext();
        const genNum = Number(opts.generation);
        if (!Number.isInteger(genNum) || genNum < 1 || String(genNum) !== opts.generation.trim()) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            `Invalid --generation "${opts.generation}". Expected a positive integer.`,
          );
        }

        const result = await executeTaskTransition({
          cwd: ctx.cwd,
          id,
          taskId,
          action: action as TaskTransitionAction,
          revision: opts.revision,
          session: opts.session,
          generation: genNum,
          note: opts.note,
        });

        ctx.setResult({
          command: 'task',
          data: result,
          humanText: `Task ${result.taskId} in "${result.changeId}" transitioned to ${result.state} (cursor: ${result.taskCursor ?? 'none'}).`,
        });
      },
    );
}
