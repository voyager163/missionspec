import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import {
  executeAdapterChallenge,
  executeAdapterRecordStop,
  executeAdapterShutdownProof,
  executeAdapterVerifyWrite,
} from '../../hosts/adapter-runtime.js';

function parseGeneration(raw: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new MissionSpecError(
      'USAGE_ERROR',
      `Invalid --generation "${raw}". Expected a non-negative integer.`,
    );
  }
  return Number.parseInt(raw.trim(), 10);
}

export function registerAdapterCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'adapter')) {
    return;
  }
  const adapterCmd = program
    .command('adapter')
    .description('Desktop host adapter verification, write-admission gating, and shutdown proof');

  adapterCmd
    .command('challenge')
    .description('Run pre-grant desktop adapter challenge and return authenticated adapterInstanceId (A22)')
    .requiredOption('--host <host>', 'Host identifier (e.g. copilot, codex, claude)')
    .requiredOption('--session <uuid>', 'Host-issued session UUID')
    .option('--instance <uuid>', 'Explicit adapter instance UUID')
    .option('--sentinel <path>', 'Relative path for disposable denial sentinel check')
    .action(
      async (opts: {
        host: string;
        session: string;
        instance?: string;
        sentinel?: string;
      }) => {
        const ctx = getContext();
        const result = await executeAdapterChallenge({
          cwd: ctx.cwd,
          host: opts.host,
          sessionId: opts.session,
          instanceId: opts.instance,
          sentinelRelPath: opts.sentinel,
        });
        ctx.setResult({
          command: 'adapter challenge',
          data: result,
          humanText: `Adapter challenge passed for host "${result.host}" (instance ${result.adapterInstanceId}).`,
          exitCode: 0,
        });
      },
    );

  adapterCmd
    .command('verify-write')
    .description('Verify active writer grant, checkout binding, and adapter liveness before admitting a write')
    .requiredOption('--session <uuid>', 'Writer session UUID')
    .requiredOption('--generation <n>', 'Writer generation number')
    .option('--instance <uuid>', 'Desktop adapter instance UUID')
    .option('--path <rel-path>', 'Target worktree-relative POSIX path')
    .action(
      async (opts: {
        session: string;
        generation: string;
        instance?: string;
        path?: string;
      }) => {
        const ctx = getContext();
        const result = await executeAdapterVerifyWrite({
          cwd: ctx.cwd,
          sessionId: opts.session,
          generation: parseGeneration(opts.generation),
          instanceId: opts.instance,
          targetPath: opts.path,
        });
        ctx.setResult({
          command: 'adapter verify-write',
          data: result,
          humanText: `Write admitted for change "${result.changeId}" at generation ${result.generation}.`,
          exitCode: 0,
        });
      },
    );

  adapterCmd
    .command('record-stop')
    .description('Record checkout stop, adapter loss, or child drain/cancel in supervisor state')
    .option(
      '--reason <reason>',
      'Stop reason: checkout_switch, adapter_lost, drain, or cancel',
      'checkout_switch',
    )
    .option('--session <uuid>', 'Writer session UUID')
    .option('--generation <n>', 'Writer generation number')
    .action(
      async (opts: { reason?: string; session?: string; generation?: string }) => {
        const ctx = getContext();
        const reason = (opts.reason ?? 'checkout_switch').trim() as
          | 'checkout_switch'
          | 'adapter_lost'
          | 'drain'
          | 'cancel';
        if (
          !['checkout_switch', 'adapter_lost', 'drain', 'cancel'].includes(reason)
        ) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            `Invalid --reason "${reason}". Expected checkout_switch, adapter_lost, drain, or cancel.`,
          );
        }
        const result = await executeAdapterRecordStop({
          cwd: ctx.cwd,
          reason,
          sessionId: opts.session,
          generation: opts.generation ? parseGeneration(opts.generation) : undefined,
        });
        ctx.setResult({
          command: 'adapter record-stop',
          data: result,
          humanText: `Recorded adapter stop (${result.reason}) at generation ${result.generation}.`,
          exitCode: 0,
        });
      },
    );

  adapterCmd
    .command('shutdown-proof')
    .description('Verify all writer children have stopped and issue an independent shutdownProofId (A31/A38)')
    .option('--generation <n>', 'Expected writer generation')
    .option('--change <id>', 'Expected change ID')
    .option('--supervisor <id>', 'Supervisor identifier')
    .action(
      async (opts: { generation?: string; change?: string; supervisor?: string }) => {
        const ctx = getContext();
        const result = await executeAdapterShutdownProof({
          cwd: ctx.cwd,
          generation: opts.generation ? parseGeneration(opts.generation) : undefined,
          changeId: opts.change,
          supervisorId: opts.supervisor,
        });
        ctx.setResult({
          command: 'adapter shutdown-proof',
          data: result,
          humanText: `Issued independent shutdown proof ${result.shutdownProofId} for generation ${result.generation}.`,
          exitCode: 0,
        });
      },
    );
}
