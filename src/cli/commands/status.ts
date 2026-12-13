import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import {
  type StatusDetailData,
  type StatusListData,
  executeStatus,
  executeStatusTopics,
} from '../../core/status-engine.js';

export function registerStatusCommand(program: Command, getContext: () => CliContext): void {
  program
    .command('status')
    .description('Show read-only MissionSpec change status, readiness, evidence, and nextSteps')
    .argument('[id]', 'Optional change ID for detailed status')
    .option('--topics', 'List saved unnamed Discovery topics')
    .action(async (id: string | undefined, opts: { topics?: boolean }) => {
      const ctx = getContext();
      if (opts.topics && id) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'Cannot combine a change <id> with --topics on "missionspec status".',
        );
      }

      if (opts.topics) {
        const topicsResult = await executeStatusTopics(ctx.cwd);
        const humanText =
          topicsResult.topics.length === 0
            ? 'No saved Discovery topics.'
            : topicsResult.topics
                .map((t) => `${t.topicId}: ${t.title} — next: ${t.nextAction}`)
                .join('\n');
        ctx.setResult({
          command: 'status',
          data: topicsResult,
          humanText,
        });
        return;
      }

      const result = await executeStatus(ctx.cwd, id);
      if ('changes' in result) {
        const list = result as StatusListData;
        const lines: string[] = [];
        if (list.changes.length === 0) {
          lines.push('No active MissionSpec changes.');
        } else {
          for (const c of list.changes) {
            lines.push(`${c.id} [${c.state}] — ${c.title}`);
          }
        }
        if (list.nextSteps[0]) {
          lines.push(`Next step (${list.nextSteps[0].actor}): ${list.nextSteps[0].message}`);
        }
        ctx.setResult({
          command: 'status',
          data: list,
          humanText: lines.join('\n'),
        });
      } else {
        const detail = result as StatusDetailData;
        const lines = [
          `Change: ${detail.id} (${detail.title})`,
          `State: ${detail.state}`,
          `Revision: ${detail.revision ?? 'incomplete'}`,
          `Approved Revision: ${detail.approvedRevision ?? 'none'}`,
          `Task Cursor: ${detail.taskCursor ?? 'none'}`,
        ];
        if (detail.nextSteps[0]) {
          lines.push(`Next step (${detail.nextSteps[0].actor}): ${detail.nextSteps[0].message}`);
        }
        ctx.setResult({
          command: 'status',
          data: detail,
          humanText: lines.join('\n'),
        });
      }
    });
}
