import { describe, expect, it } from 'vitest';
import {
  MISSION_SPEC_ERROR_CODES,
  MissionSpecError,
  PACKAGE_VERSION,
  exitCodeForErrorCode,
  runCli,
} from '../../src/index.js';

function createBufferStreams() {
  let stdout = '';
  let stderr = '';
  return {
    streams: {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe('CLI Envelope, Exit Codes & Dispatcher (P0-T2)', () => {
  it('outputs version in plain text and exits 0', async () => {
    const io = createBufferStreams();
    const code = await runCli(['node', 'missionspec', '--version'], { streams: io.streams });
    expect(code).toBe(0);
    expect(io.getStdout().trim()).toBe(PACKAGE_VERSION);
    expect(io.getStderr()).toBe('');
  });

  it('outputs single JSON envelope for --version --json and exits 0', async () => {
    const io = createBufferStreams();
    const code = await runCli(['node', 'missionspec', '--version', '--json'], {
      streams: io.streams,
    });
    expect(code).toBe(0);
    expect(io.getStderr()).toBe('');
    const parsed = JSON.parse(io.getStdout());
    expect(parsed).toEqual({
      schemaVersion: 1,
      command: 'version',
      ok: true,
      data: {
        name: '@msn-control/missionspec',
        version: PACKAGE_VERSION,
      },
      errors: [],
    });
  });

  it('outputs single JSON envelope for --help --json and exits 0', async () => {
    const io = createBufferStreams();
    const code = await runCli(['node', 'missionspec', '--help', '--json'], {
      streams: io.streams,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(io.getStdout());
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.command).toBe('help');
    expect(parsed.ok).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.data.version).toBe(PACKAGE_VERSION);
  });

  it('maps unknown flags to exit code 2 and USAGE_ERROR in --json mode', async () => {
    const io = createBufferStreams();
    const code = await runCli(['node', 'missionspec', '--no-such-flag', '--json'], {
      streams: io.streams,
    });
    expect(code).toBe(2);
    expect(io.getStderr()).toBe('');
    const parsed = JSON.parse(io.getStdout());
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.ok).toBe(false);
    expect(parsed.data).toBeNull();
    expect(parsed.errors[0]?.code).toBe('USAGE_ERROR');
  });

  it('maps all 33 design error codes deterministically to exit codes 1..5', () => {
    expect(MISSION_SPEC_ERROR_CODES.length).toBeGreaterThanOrEqual(33);
    expect(exitCodeForErrorCode('NOT_INITIALIZED')).toBe(1);
    expect(exitCodeForErrorCode('SCHEMA_UNSUPPORTED')).toBe(1);
    expect(exitCodeForErrorCode('CRITERION_REMOVAL_UNDECLARED')).toBe(1);
    expect(exitCodeForErrorCode('USAGE_ERROR')).toBe(2);
    expect(exitCodeForErrorCode('APPROVAL_REQUIRED')).toBe(3);
    expect(exitCodeForErrorCode('REVISION_MISMATCH')).toBe(3);
    expect(exitCodeForErrorCode('WRITER_STALE')).toBe(4);
    expect(exitCodeForErrorCode('WRITER_ACTIVE')).toBe(4);
    expect(exitCodeForErrorCode('RECOVERY_REQUIRED')).toBe(4);
    expect(exitCodeForErrorCode('STATUS_SNAPSHOT_BUSY')).toBe(4);
    expect(exitCodeForErrorCode('CHECK_FAILED')).toBe(5);
    expect(exitCodeForErrorCode('CHECK_UNAVAILABLE')).toBe(5);
  });

  it('serializes MissionSpecError with path and relatedIds into the JSON envelope', async () => {
    const io = createBufferStreams();
    const code = await runCli(['node', 'missionspec', 'fail-cmd', '--json'], {
      streams: io.streams,
      registerCommands: (program) => {
        program.command('fail-cmd').action(() => {
          throw new MissionSpecError('REVISION_MISMATCH', 'Approved revision does not match.', {
            path: '.missionspec/changes/repeat-init/approval.json',
            relatedIds: ['AC-11111111-1111-4111-8111-111111111111'],
          });
        });
      },
    });
    expect(code).toBe(3);
    const parsed = JSON.parse(io.getStdout());
    expect(parsed).toEqual({
      schemaVersion: 1,
      command: 'fail-cmd',
      ok: false,
      data: null,
      errors: [
        {
          code: 'REVISION_MISMATCH',
          message: 'Approved revision does not match.',
          path: '.missionspec/changes/repeat-init/approval.json',
          relatedIds: ['AC-11111111-1111-4111-8111-111111111111'],
        },
      ],
    });
  });
});
