import * as fs from 'node:fs';
import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import {
  executeCheckAttest,
  executeCheckReceipt,
  executeCheckRun,
} from '../../core/evidence.js';

function parseGenerationFlag(raw: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --generation "${raw}". Expected a non-negative integer.`,
    );
  }
  return Number.parseInt(raw.trim(), 10);
}

function readStdinText(ctx: CliContext): string {
  if (ctx.stdin !== undefined) {
    return ctx.stdin;
  }
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

export function registerCheckCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'check')) {
    return;
  }
  const checkCmd = program
    .command('check')
    .description('Run reviewed project checks, record manual attestations, and ingest paired receipts');

  checkCmd
    .command('run')
    .description('Reserve an attempt and execute a reviewed check under the active writer grant')
    .argument('<id>', 'Change identifier')
    .argument('<check-id>', 'Check identifier from tasks.json')
    .requiredOption('--revision <digest>', 'Approved 64-hex revision digest')
    .requiredOption('--session <uuid>', 'Active writer session UUID')
    .requiredOption('--generation <n>', 'Active writer generation number')
    .option('--async', 'Reserve pending attempt without executing local runner immediately')
    .action(
      async (
        id: string,
        checkId: string,
        opts: { revision: string; session: string; generation: string; async?: boolean },
      ) => {
        const ctx = getContext();
        const generation = parseGenerationFlag(opts.generation);
        const result = await executeCheckRun({
          cwd: ctx.cwd,
          changeId: id,
          checkId,
          revision: opts.revision,
          sessionId: opts.session,
          generation,
          asyncPending: Boolean(opts.async),
        });

        if (result.state === 'failed') {
          throw new MissionSpecError(
            'CHECK_FAILED',
            result.reason ?? `Check "${checkId}" failed on attempt ${result.attemptNumber}.`,
            {
              exitCode: 5,
              data: result,
              relatedIds: [id, checkId, ...result.criterionIds],
            },
          );
        }

        if (result.state === 'unavailable') {
          throw new MissionSpecError(
            'CHECK_UNAVAILABLE',
            result.reason ?? `Check "${checkId}" is unavailable on attempt ${result.attemptNumber}.`,
            {
              exitCode: 5,
              data: result,
              relatedIds: [id, checkId, ...result.criterionIds],
            },
          );
        }

        ctx.setResult({
          command: 'check run',
          data: result,
          humanText: `Check "${checkId}" attempt #${result.attemptNumber} (${result.attemptId}): ${result.state}`,
          exitCode: 0,
        });
      },
    );

  checkCmd
    .command('attest')
    .description('Interactively record a manual criterion attestation in the developer terminal')
    .argument('<id>', 'Change identifier')
    .argument('<criterion-id>', 'Manual criterion identifier (AC-<uuid>)')
    .requiredOption('--revision <digest>', 'Approved 64-hex revision digest')
    .requiredOption('--outcome <outcome>', 'Attestation outcome (passed or failed)')
    .requiredOption('--reason <text>', 'Non-blank justification for the manual attestation')
    .action(
      async (
        id: string,
        criterionId: string,
        opts: { revision: string; outcome: string; reason: string },
      ) => {
        const ctx = getContext();
        const outcome = opts.outcome.trim() as 'passed' | 'failed';
        const record = await executeCheckAttest({
          cwd: ctx.cwd,
          changeId: id,
          criterionId,
          revision: opts.revision,
          outcome,
          reason: opts.reason,
          prompt: ctx.prompt,
        });

        if (record.outcome === 'failed') {
          throw new MissionSpecError(
            'CHECK_FAILED',
            `Manual attestation recorded failed outcome for ${criterionId}: ${record.reason}`,
            {
              exitCode: 5,
              data: record,
              relatedIds: [id, criterionId],
            },
          );
        }

        ctx.setResult({
          command: 'check attest',
          data: record,
          humanText: `Recorded manual attestation #${record.sequence} (${record.outcome}) for ${criterionId}`,
          exitCode: 0,
        });
      },
    );

  checkCmd
    .command('receipt')
    .description('Validate and record a paired check completion receipt from stdin')
    .argument('<id>', 'Change identifier')
    .argument('<check-id>', 'Check identifier')
    .requiredOption('--attempt <attempt-id>', 'Reserved attempt UUID')
    .action(async (id: string, checkId: string, opts: { attempt: string }) => {
      const ctx = getContext();
      const rawStdin = readStdinText(ctx);
      const result = await executeCheckReceipt({
        cwd: ctx.cwd,
        changeId: id,
        checkId,
        attemptId: opts.attempt,
        rawStdin,
      });

      if (result.state === 'failed') {
        throw new MissionSpecError(
          'CHECK_FAILED',
          result.reason ?? `Paired receipt reported failed outcome for check "${checkId}".`,
          {
            exitCode: 5,
            data: result,
            relatedIds: [id, checkId, result.attemptId],
          },
        );
      }

      if (result.state === 'unavailable') {
        throw new MissionSpecError(
          'CHECK_UNAVAILABLE',
          result.reason ?? `Paired receipt reported unavailable outcome for check "${checkId}".`,
          {
            exitCode: 5,
            data: result,
            relatedIds: [id, checkId, result.attemptId],
          },
        );
      }

      ctx.setResult({
        command: 'check receipt',
        data: result,
        humanText: `Recorded receipt for check "${checkId}" attempt #${result.attemptNumber}: ${result.state}`,
        exitCode: 0,
      });
    });
}
