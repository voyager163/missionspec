import * as fs from 'node:fs';
import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { executeDiagnose } from '../../core/evidence.js';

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

export function registerDiagnoseCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'diagnose')) {
    return;
  }
  program
    .command('diagnose')
    .description('Run a read-only diagnostic request from stdin without modifying the worktree')
    .action(async () => {
      const ctx = getContext();
      const rawStdin = readStdinText(ctx);
      const result = await executeDiagnose(ctx.cwd, rawStdin);

      if (result.outcome === 'unavailable') {
        throw new MissionSpecError(
          'DIAGNOSE_UNAVAILABLE',
          result.unknowns[0] ?? 'No diagnostic adapter configured in standalone v1',
          {
            exitCode: 5,
            data: result,
          },
        );
      }

      ctx.setResult({
        command: 'diagnose',
        data: result,
        humanText: `Diagnostic outcome: ${result.outcome}`,
        exitCode: 0,
      });
    });
}
