import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import {
  executeDiscoveryPause,
  executePauseAck,
  executePauseCaptureRelease,
  executePauseDismiss,
  executePauseImplement,
  executePauseRetry,
  executePlanningPause,
} from '../../core/pause-resume.js';

interface PauseCommandFlags {
  revision?: string;
  session?: string;
  generation?: string;
  captureRelease?: boolean;
  expectedGeneration?: string;
  shutdownReceipt?: string;
  shutdownProof?: string;
  nextAction?: string;
  step?: string;
  discovery?: boolean;
  title?: string;
  topic?: string;
  retry?: string;
  ack?: string;
  checkpoint?: string;
  dismiss?: string;
}

export function registerPauseCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'pause')) {
    return;
  }
  program
    .command('pause')
    .description('Pause an active implementation, planning step, or Discovery topic')
    .argument('[id]', 'Named change identifier')
    .option('--revision <digest>', 'Approved plan SHA-256 revision digest')
    .option('--session <uuid>', 'Active writer session UUID')
    .option('--generation <n>', 'Active writer generation number')
    .option('--capture-release', 'Capture and release a drifted plan after adapter loss')
    .option('--expected-generation <n>', 'Expected writer generation for --capture-release')
    .option('--shutdown-receipt <id>', 'Shutdown receipt identifier')
    .option('--shutdown-proof <id>', 'Independent shutdown proof identifier')
    .option('--next-action <text>', 'Next action note for the checkpoint')
    .option('--step <step>', 'Planning step to checkpoint (draft or review)')
    .option('--discovery', 'Create a new unnamed Discovery topic checkpoint')
    .option('--title <text>', 'Title for a new unnamed Discovery topic')
    .option('--topic <topic-id>', 'Update an existing unnamed Discovery topic')
    .option('--retry <request-id>', 'Retry a pending planning or Discovery Pause request')
    .option('--ack <request-id>', 'Acknowledge a published planning or Discovery Pause request')
    .option('--checkpoint <checkpoint-id>', 'Published checkpoint UUID for --ack')
    .option('--dismiss <request-id>', 'Dismiss a stale unpublished planning Pause request')
    .action(async (idArg: string | undefined, opts: PauseCommandFlags) => {
      const ctx = getContext();

      // 1. --retry <request-id>
      if (opts.retry) {
        if (idArg || opts.ack || opts.dismiss || opts.step || opts.discovery || opts.topic) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Cannot combine --retry with other pause mode flags.',
          );
        }
        const res = await executePauseRetry({
          cwd: ctx.cwd,
          requestId: opts.retry,
        });
        ctx.setResult({
          command: 'pause',
          data: res,
          humanText: `Retried planning pause request ${res.requestId} (checkpoint: ${res.checkpointId})`,
        });
        return;
      }

      // 2. --ack <request-id> --checkpoint <checkpoint-id>
      if (opts.ack) {
        if (!opts.checkpoint || idArg || opts.dismiss || opts.step || opts.discovery || opts.topic) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            '"missionspec pause --ack <request-id>" requires --checkpoint <checkpoint-id> and no conflicting mode flags.',
          );
        }
        const res = await executePauseAck({
          cwd: ctx.cwd,
          requestId: opts.ack,
          checkpointId: opts.checkpoint,
        });
        ctx.setResult({
          command: 'pause',
          data: res,
          humanText: `Acknowledged planning pause request ${res.requestId} (checkpoint: ${res.checkpointId})`,
        });
        return;
      }

      // 3. --dismiss <request-id>
      if (opts.dismiss) {
        if (idArg || opts.step || opts.discovery || opts.topic) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Cannot combine --dismiss with other pause mode flags.',
          );
        }
        const res = await executePauseDismiss({
          cwd: ctx.cwd,
          requestId: opts.dismiss,
        });
        ctx.setResult({
          command: 'pause',
          data: res,
          humanText: `Dismissed stale planning pause request ${res.requestId}`,
        });
        return;
      }

      // 4. --discovery --title <text> or --topic <topic-id>
      if (opts.discovery || opts.topic) {
        if (
          idArg ||
          opts.step ||
          opts.revision ||
          opts.session ||
          opts.generation ||
          opts.captureRelease ||
          opts.expectedGeneration ||
          (opts.discovery && opts.topic)
        ) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Discovery Pause cannot be combined with change ID, --step, or writer flags.',
          );
        }
        const res = await executeDiscoveryPause({
          cwd: ctx.cwd,
          mode: opts.discovery ? 'create' : 'update',
          title: opts.title,
          topicId: opts.topic,
          stdin: ctx.stdin,
        });
        ctx.setResult({
          command: 'pause',
          data: res,
          humanText: `Saved Discovery topic ${res.topicId} (checkpoint: ${res.checkpointId})`,
        });
        return;
      }

      // 5. Named change required for remaining modes
      if (!idArg) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'Missing change <id> or Discovery/pending-planning mode flags for "missionspec pause".',
        );
      }

      // 6. Planning Pause: pause <id> --step <draft|review> (A36: writer flags cause usage error 2)
      if (opts.step) {
        if (
          opts.revision ||
          opts.session ||
          opts.generation ||
          opts.captureRelease ||
          opts.expectedGeneration ||
          opts.shutdownReceipt ||
          opts.shutdownProof
        ) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Planning Pause (--step draft|review) cannot be combined with writer flags.',
          );
        }
        if (opts.step !== 'draft' && opts.step !== 'review') {
          throw new MissionSpecError(
            'USAGE_ERROR',
            `Invalid --step "${opts.step}". Must be "draft" or "review".`,
          );
        }
        const res = await executePlanningPause({
          cwd: ctx.cwd,
          changeId: idArg,
          step: opts.step,
          stdin: ctx.stdin,
        });
        ctx.setResult({
          command: 'pause',
          data: res,
          humanText: `Saved ${res.step} planning checkpoint ${res.checkpointId} for "${res.changeId}"`,
        });
        return;
      }

      // 7. Capture-Release: pause <id> --capture-release --revision <R1> --expected-generation <g>
      if (opts.captureRelease) {
        if (!opts.revision || !opts.expectedGeneration || opts.session || opts.generation) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            '"missionspec pause <id> --capture-release" requires --revision <digest> and --expected-generation <n> (without --session or --generation).',
          );
        }
        const expectedGen = Number.parseInt(opts.expectedGeneration, 10);
        if (!Number.isInteger(expectedGen) || expectedGen < 1) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            `Invalid --expected-generation "${opts.expectedGeneration}".`,
          );
        }
        const res = await executePauseCaptureRelease({
          cwd: ctx.cwd,
          changeId: idArg,
          revision: opts.revision,
          expectedGeneration: expectedGen,
          stdin: ctx.stdin,
          shutdownProofId: opts.shutdownProof,
          nextAction: opts.nextAction,
          prompt: ctx.prompt,
        });
        ctx.setResult({
          command: 'pause',
          data: res,
          humanText: `Captured and released "${res.changeId}" at generation ${res.releasedGeneration} (checkpoint: ${res.checkpointId})`,
        });
        return;
      }

      // 8. Implement Pause: pause <id> --revision <digest> --session <sender> --generation <n>
      if (!opts.revision || !opts.session || !opts.generation) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          '"missionspec pause <id>" requires --revision <digest>, --session <uuid>, and --generation <n>.',
        );
      }
      const gen = Number.parseInt(opts.generation, 10);
      if (!Number.isInteger(gen) || gen < 1) {
        throw new MissionSpecError('USAGE_ERROR', `Invalid --generation "${opts.generation}".`);
      }

      const res = await executePauseImplement({
        cwd: ctx.cwd,
        changeId: idArg,
        revision: opts.revision,
        sessionId: opts.session,
        generation: gen,
        stdin: ctx.stdin,
        shutdownReceiptId: opts.shutdownReceipt,
        nextAction: opts.nextAction,
      });

      ctx.setResult({
        command: 'pause',
        data: res,
        humanText: `Paused "${res.changeId}" at generation ${res.releasedGeneration} (handoffRef: ${res.handoffRef})`,
      });
    });
}
