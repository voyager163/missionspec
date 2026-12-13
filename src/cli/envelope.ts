import type { CliErrorItem, ExitCode } from './errors.js';

export interface CliEnvelope<T = unknown> {
  schemaVersion: 1;
  command: string;
  ok: boolean;
  data: T | null;
  errors: CliErrorItem[];
}

export interface CliOutputStreams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export const defaultStreams: CliOutputStreams = {
  stdout: (text: string) => {
    process.stdout.write(text);
  },
  stderr: (text: string) => {
    process.stderr.write(text);
  },
};

export function createSuccessEnvelope<T>(command: string, data: T): CliEnvelope<T> {
  return {
    schemaVersion: 1,
    command,
    ok: true,
    data,
    errors: [],
  };
}

export function createErrorEnvelope<T = unknown>(
  command: string,
  errors: CliErrorItem[],
  data: T | null = null,
): CliEnvelope<T> {
  return {
    schemaVersion: 1,
    command,
    ok: false,
    data,
    errors,
  };
}

export function emitEnvelope<T>(
  streams: CliOutputStreams,
  envelope: CliEnvelope<T>,
  exitCode: ExitCode,
): ExitCode {
  streams.stdout(`${JSON.stringify(envelope)}\n`);
  return exitCode;
}
