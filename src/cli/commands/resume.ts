import type { Command } from 'commander';
import type { CliContext } from '../dispatcher.js';
import { MissionSpecError } from '../errors.js';
import { executeResumePlanning, executeResumeTopic } from '../../core/pause-resume.js';
import { claimWriter, previewResume, takeoverWriter } from '../../core/writer.js';

interface ResumeCommandFlags {
  planning?: boolean;
  topic?: string;
  claim?: boolean;
  takeover?: boolean;
  expectedGeneration?: string;
  session?: string;
  revision?: string;
  handoffRef?: string;
  host?: string;
  adapterInstance?: string;
  shutdownProof?: string;
}

export function registerResumeCommand(program: Command, getContext: () => CliContext): void {
  if (program.commands.some((c) => c.name() === 'resume')) {
    return;
  }
  program
    .command('resume')
    .description('Preview or claim an implementation handoff, planning checkpoint, or Discovery topic')
    .argument('[id]', 'Named change identifier')
    .option('--planning', 'Resume a Draft or Review planning checkpoint')
    .option('--topic <topic-id>', 'Resume an unnamed Discovery topic checkpoint')
    .option('--claim', 'Claim the worktree implementation writer')
    .option('--takeover', 'Take over the worktree writer from an interrupted session')
    .option('--expected-generation <n>', 'Expected writer generation for --takeover')
    .option('--session <uuid>', 'Receiving session UUID for --claim or --takeover')
    .option('--revision <digest>', 'Approved plan SHA-256 revision digest')
    .option('--handoff-ref <ref>', 'Opaque 5-field handoff reference')
    .option('--host <host>', 'Receiving host identifier (default: cli)')
    .option('--adapter-instance <uuid>', 'Authenticated desktop adapter instance UUID')
    .option('--shutdown-proof <id>', 'Independent shutdown proof identifier for --takeover')
    .action(async (idArg: string | undefined, opts: ResumeCommandFlags) => {
      const ctx = getContext();

      // 1. --topic <topic-id>
      if (opts.topic) {
        if (idArg || opts.planning || opts.claim || opts.takeover) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Cannot combine --topic with a change ID or --planning/--claim/--takeover.',
          );
        }
        const res = await executeResumeTopic({
          cwd: ctx.cwd,
          topicId: opts.topic,
        });
        ctx.setResult({
          command: 'resume',
          data: res,
          humanText: `Resumed Discovery topic "${res.title}" (${res.topicId})`,
        });
        return;
      }

      if (!idArg) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'Missing change <id> (or --topic <topic-id>) for "missionspec resume".',
        );
      }

      // 2. --planning
      if (opts.planning) {
        if (
          opts.claim ||
          opts.takeover ||
          opts.session ||
          opts.revision ||
          opts.handoffRef ||
          opts.expectedGeneration
        ) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            'Cannot combine --planning with writer claim or takeover flags.',
          );
        }
        const res = await executeResumePlanning({
          cwd: ctx.cwd,
          changeId: idArg,
        });
        ctx.setResult({
          command: 'resume',
          data: res,
          humanText: `Resumed ${res.step} planning checkpoint ${res.checkpointId} for "${res.changeId}"`,
        });
        return;
      }

      // 3. --takeover
      if (opts.takeover) {
        if (opts.claim || opts.handoffRef || !opts.expectedGeneration || !opts.session || !opts.revision) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            '"missionspec resume <id> --takeover" requires --expected-generation <n>, --session <uuid>, and --revision <digest>.',
          );
        }
        const expectedGen = Number.parseInt(opts.expectedGeneration, 10);
        if (!Number.isInteger(expectedGen) || expectedGen < 1) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            `Invalid --expected-generation "${opts.expectedGeneration}".`,
          );
        }
        const res = await takeoverWriter({
          cwd: ctx.cwd,
          changeId: idArg,
          sessionId: opts.session,
          revision: opts.revision,
          expectedGeneration: expectedGen,
          host: opts.host,
          adapterInstanceId: opts.adapterInstance,
          shutdownProofId: opts.shutdownProof,
          prompt: ctx.prompt,
        });
        ctx.setResult({
          command: 'resume',
          data: res,
          humanText: `Took over writer for "${res.changeId}" at generation ${res.generation} (grantId: ${res.grantId})`,
        });
        return;
      }

      // 4. --claim
      if (opts.claim) {
        if (!opts.session || !opts.revision || opts.expectedGeneration) {
          throw new MissionSpecError(
            'USAGE_ERROR',
            '"missionspec resume <id> --claim" requires --session <uuid> and --revision <digest>.',
          );
        }
        const res = await claimWriter({
          cwd: ctx.cwd,
          changeId: idArg,
          sessionId: opts.session,
          revision: opts.revision,
          handoffRef: opts.handoffRef,
          host: opts.host,
          adapterInstanceId: opts.adapterInstance,
        });
        ctx.setResult({
          command: 'resume',
          data: res,
          humanText: `Claimed writer for "${res.changeId}" at generation ${res.generation} (grantId: ${res.grantId})`,
        });
        return;
      }

      // 5. Read-only preview mode: resume <id> [--handoff-ref <ref>]
      if (opts.session || opts.revision || opts.expectedGeneration) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          'Pass --claim or --takeover when supplying --session or --revision.',
        );
      }

      const res = await previewResume({
        cwd: ctx.cwd,
        changeId: idArg,
        handoffRef: opts.handoffRef,
      });
      ctx.setResult({
        command: 'resume',
        data: res,
        humanText: `Previewed handoff checkpoint ${res.checkpointId} for "${res.changeId}" (drift: ${res.drift.hasAnyDrift ? 'detected' : 'none'})`,
      });
    });
}
