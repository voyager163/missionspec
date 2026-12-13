import { Command, CommanderError } from 'commander';
import { registerAdapterCommand } from './commands/adapter.js';
import { registerApproveCommand } from './commands/approve.js';
import { registerArchiveCommand } from './commands/archive.js';
import { registerChangeCommand } from './commands/change.js';
import { registerCheckCommand } from './commands/check.js';
import { registerCheckpointCommand } from './commands/checkpoint.js';
import { registerDiagnoseCommand } from './commands/diagnose.js';
import { registerInitCommand } from './commands/init.js';
import { registerPauseCommand } from './commands/pause.js';
import { registerRecoverCommand } from './commands/recover.js';
import { registerResumeCommand } from './commands/resume.js';
import { registerSkillsCommand } from './commands/skills.js';
import { registerSpecCommand } from './commands/spec.js';
import { registerStatusCommand } from './commands/status.js';
import { registerTaskCommand } from './commands/task.js';
import { registerValidateCommand } from './commands/validate.js';
import {
  type CliOutputStreams,
  createErrorEnvelope,
  createSuccessEnvelope,
  defaultStreams,
  emitEnvelope,
} from './envelope.js';
import { type ExitCode, MissionSpecError } from './errors.js';
import { type InteractivePromptPort, NodeTtyPromptAdapter } from './terminal.js';

export const PACKAGE_VERSION = '0.1.0';

export interface CliCommandOutcome<T = unknown> {
  command: string;
  data: T;
  humanText?: string;
  exitCode?: ExitCode;
}

export interface CliContext {
  cwd: string;
  json: boolean;
  streams: CliOutputStreams;
  prompt: InteractivePromptPort;
  stdin?: string;
  setResult: <T>(outcome: CliCommandOutcome<T>) => void;
}

export interface RunCliOptions {
  cwd?: string;
  streams?: CliOutputStreams;
  prompt?: InteractivePromptPort;
  stdin?: string;
  registerCommands?: (program: Command, getContext: () => CliContext) => void;
}

function detectJsonFlag(argv: readonly string[]): boolean {
  return argv.includes('--json');
}

function detectCommandName(argv: readonly string[]): string {
  const args = argv.slice(2).filter((arg) => !arg.startsWith('-'));
  if (args.length === 0) {
    if (argv.includes('--version') || argv.includes('-V')) {
      return 'version';
    }
    if (argv.includes('--help') || argv.includes('-h')) {
      return 'help';
    }
    return 'missionspec';
  }
  if (
    (args[0] === 'skills' ||
      args[0] === 'change' ||
      args[0] === 'spec' ||
      args[0] === 'check' ||
      args[0] === 'checkpoint' ||
      args[0] === 'archive') &&
    args[1] &&
    !args[1].startsWith('-')
  ) {
    if (
      args[0] === 'archive' &&
      args[1] !== 'recover'
    ) {
      return 'archive';
    }
    return `${args[0]} ${args[1]}`;
  }
  return args[0] ?? 'missionspec';
}

export async function runCli(
  argv: readonly string[] = process.argv,
  options: RunCliOptions = {},
): Promise<ExitCode> {
  const streams = options.streams ?? defaultStreams;
  const prompt = options.prompt ?? new NodeTtyPromptAdapter();
  const cwd = options.cwd ?? process.cwd();
  const isJson = detectJsonFlag(argv);
  let activeCommandName = detectCommandName(argv);
  let commandResult: CliCommandOutcome | null = null;
  let capturedHelpOrVersion = '';

  const program = new Command();
  program
    .name('missionspec')
    .description(
      'Spec-driven development CLI and eight first-party agent skills for Git repositories.',
    )
    .version(PACKAGE_VERSION, '-V, --version', 'Output the MissionSpec CLI version')
    .option('--json', 'Emit machine-readable JSON envelope on stdout');

  program.exitOverride();
  program.configureOutput({
    writeOut: (str) => {
      capturedHelpOrVersion += str;
    },
    writeErr: (str) => {
      if (!isJson) {
        streams.stderr(str);
      }
    },
  });

  const getContext = (): CliContext => ({
    cwd,
    json: Boolean(program.opts().json) || isJson,
    streams,
    prompt,
    stdin: options.stdin,
    setResult: (outcome) => {
      activeCommandName = outcome.command;
      commandResult = outcome;
    },
  });

  registerInitCommand(program, getContext);
  registerSkillsCommand(program, getContext);
  registerChangeCommand(program, getContext);
  registerSpecCommand(program, getContext);
  registerStatusCommand(program, getContext);
  registerValidateCommand(program, getContext);
  registerApproveCommand(program, getContext);
  registerTaskCommand(program, getContext);
  registerPauseCommand(program, getContext);
  registerResumeCommand(program, getContext);
  registerCheckpointCommand(program, getContext);
  registerCheckCommand(program, getContext);
  registerDiagnoseCommand(program, getContext);
  registerArchiveCommand(program, getContext);
  registerRecoverCommand(program, getContext);
  registerAdapterCommand(program, getContext);

  if (options.registerCommands) {
    options.registerCommands(program, getContext);
  }

  try {
    await program.parseAsync([...argv]);

    if (commandResult !== null) {
      const res = commandResult as {
        command: string;
        data: unknown;
        humanText?: string;
        exitCode?: ExitCode;
      };
      const code = res.exitCode ?? 0;
      if (isJson) {
        return emitEnvelope(streams, createSuccessEnvelope(res.command, res.data), code);
      }
      if (res.humanText) {
        streams.stdout(`${res.humanText.trimEnd()}\n`);
      }
      return code;
    }

    if (isJson) {
      return emitEnvelope(
        streams,
        createSuccessEnvelope(activeCommandName, {
          name: '@msn-control/missionspec',
          version: PACKAGE_VERSION,
        }),
        0,
      );
    }
    if (capturedHelpOrVersion) {
      streams.stdout(capturedHelpOrVersion);
    } else {
      streams.stdout(`${ program.helpInformation() }`);
    }
    return 0;
  } catch (err: unknown) {
    if (err instanceof CommanderError) {
      if (err.code === 'commander.helpDisplayed' || err.code === 'commander.help') {
        if (isJson) {
          return emitEnvelope(
            streams,
            createSuccessEnvelope('help', {
              name: '@msn-control/missionspec',
              version: PACKAGE_VERSION,
              help: capturedHelpOrVersion.trim(),
            }),
            0,
          );
        }
        streams.stdout(capturedHelpOrVersion);
        return 0;
      }
      if (err.code === 'commander.version') {
        if (isJson) {
          return emitEnvelope(
            streams,
            createSuccessEnvelope('version', {
              name: '@msn-control/missionspec',
              version: PACKAGE_VERSION,
            }),
            0,
          );
        }
        streams.stdout(`${PACKAGE_VERSION}\n`);
        return 0;
      }
      const cleanMessage = err.message.replace(/^error:\s*/i, '').trim();
      if (isJson) {
        return emitEnvelope(
          streams,
          createErrorEnvelope(activeCommandName, [
            {
              code: 'USAGE_ERROR',
              message: cleanMessage,
            },
          ]),
          2,
        );
      }
      return 2;
    }

    if (err instanceof MissionSpecError) {
      if (isJson) {
        return emitEnvelope(
          streams,
          createErrorEnvelope(
            activeCommandName,
            err.toErrorItems(),
            err.data !== undefined ? err.data : null,
          ),
          err.exitCode,
        );
      }
      for (const item of err.toErrorItems()) {
        const loc = item.path ? ` (${item.path})` : '';
        streams.stderr(`[${item.code}]${loc}: ${item.message}\n`);
      }
      return err.exitCode;
    }

    const message = err instanceof Error ? err.message : String(err);
    if (isJson) {
      return emitEnvelope(
        streams,
        createErrorEnvelope(activeCommandName, [
          {
            code: 'OPERATION_FAILED',
            message,
          },
        ]),
        1,
      );
    }
    streams.stderr(`[OPERATION_FAILED]: ${message}\n`);
    return 1;
  }
}
