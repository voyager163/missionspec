import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakePromptAdapter, runCli, writeJsonAtomicSync, writeTransactionJournal } from '../../src/index.js';

const tempDirs: string[] = [];

function makeInitializedRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-change-spec-test-'));
  tempDirs.push(dir);
  const real = fs.realpathSync.native(dir);
  execFileSync('git', ['init', '-b', 'main'], { cwd: real });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: real });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: real });
  return real;
}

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

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('change new & Read-Only Canonical Lookup spec list / spec show (A41, P1-T5)', () => {
  it('scaffolds a change once under concurrent requests and rejects reused active or archived IDs', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Race two concurrent change new calls for the same ID
    const ioA = createBufferStreams();
    const ioB = createBufferStreams();
    const [codeA, codeB] = await Promise.all([
      runCli(
        ['node', 'missionspec', 'change', 'new', 'repeat-init', '--title', 'Repeat init A', '--json'],
        { cwd: repo, streams: ioA.streams },
      ),
      runCli(
        ['node', 'missionspec', 'change', 'new', 'repeat-init', '--title', 'Repeat init B', '--json'],
        { cwd: repo, streams: ioB.streams },
      ),
    ]);

    expect([codeA, codeB].sort()).toEqual([0, 4]);
    expect(fs.existsSync(path.join(repo, '.missionspec/changes/repeat-init/change.json'))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(repo, '.missionspec/changes/repeat-init/proposal.md'))).toBe(
      true,
    );
    expect(
      fs.existsSync(path.join(repo, '.missionspec/changes/repeat-init/requirements.json')),
    ).toBe(true);
    expect(fs.existsSync(path.join(repo, '.missionspec/changes/repeat-init/tasks.json'))).toBe(
      true,
    );

    // Move to archive and verify reusing the archived ID is also rejected (exit 4)
    fs.renameSync(
      path.join(repo, '.missionspec/changes/repeat-init'),
      path.join(repo, '.missionspec/archive/repeat-init'),
    );
    const ioArch = createBufferStreams();
    const codeArch = await runCli(
      ['node', 'missionspec', 'change', 'new', 'repeat-init', '--title', 'Reused ID', '--json'],
      { cwd: repo, streams: ioArch.streams },
    );
    expect(codeArch).toBe(4);
    expect(JSON.parse(ioArch.getStdout()).errors[0]?.code).toBe('CHANGE_ALREADY_EXISTS');
  });

  it('provides read-only canonical lookup by capability, R- ID, and AC- ID with zero writes (A41)', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Empty inventory returns empty capabilities list
    const ioEmpty = createBufferStreams();
    const codeEmpty = await runCli(['node', 'missionspec', 'spec', 'list', '--json'], {
      cwd: repo,
      streams: ioEmpty.streams,
    });
    expect(codeEmpty).toBe(0);
    expect(JSON.parse(ioEmpty.getStdout()).data.capabilities).toEqual([]);

    const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
    const critId = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
    writeJsonAtomicSync('canonical-spec', path.join(repo, '.missionspec/specs/installer.json'), {
      schemaVersion: 1,
      capability: 'installer',
      requirements: [
        {
          id: reqId,
          title: 'Repeat initialization preserves edited skills',
          statement: 'Repeating init preserves locally edited skills.',
          criteria: [
            {
              id: critId,
              description: 'Preserves edited skill and exits 4.',
              evidenceMode: 'runnable',
              journeyRefs: [{ producerId: 'liftoff', journeyId: 'repeat-init' }],
            },
          ],
        },
      ],
    });

    // List capabilities
    const ioList = createBufferStreams();
    const codeList = await runCli(['node', 'missionspec', 'spec', 'list', '--json'], {
      cwd: repo,
      streams: ioList.streams,
    });
    expect(codeList).toBe(0);
    expect(JSON.parse(ioList.getStdout()).data.capabilities).toEqual([
      {
        capability: 'installer',
        path: '.missionspec/specs/installer.json',
        requirementCount: 1,
      },
    ]);

    // Show by capability, R- ID, and AC- ID
    const ioCap = createBufferStreams();
    expect(
      await runCli(['node', 'missionspec', 'spec', 'show', 'installer', '--json'], {
        cwd: repo,
        streams: ioCap.streams,
      }),
    ).toBe(0);
    expect(JSON.parse(ioCap.getStdout()).data.kind).toBe('capability');

    const ioReq = createBufferStreams();
    expect(
      await runCli(['node', 'missionspec', 'spec', 'show', reqId, '--json'], {
        cwd: repo,
        streams: ioReq.streams,
      }),
    ).toBe(0);
    expect(JSON.parse(ioReq.getStdout()).data).toMatchObject({
      kind: 'requirement',
      capability: 'installer',
      path: '.missionspec/specs/installer.json',
    });

    const ioCrit = createBufferStreams();
    expect(
      await runCli(['node', 'missionspec', 'spec', 'show', critId, '--json'], {
        cwd: repo,
        streams: ioCrit.streams,
      }),
    ).toBe(0);
    expect(JSON.parse(ioCrit.getStdout()).data).toMatchObject({
      kind: 'criterion',
      capability: 'installer',
      requirementId: reqId,
      path: '.missionspec/specs/installer.json',
    });

    // Missing or retired ID returns SPEC_NOT_FOUND (exit 1)
    const ioMissing = createBufferStreams();
    expect(
      await runCli(
        [
          'node',
          'missionspec',
          'spec',
          'show',
          'AC-00000000-0000-4000-8000-000000000000',
          '--json',
        ],
        { cwd: repo, streams: ioMissing.streams },
      ),
    ).toBe(1);
    expect(JSON.parse(ioMissing.getStdout()).errors[0]?.code).toBe('SPEC_NOT_FOUND');
  });

  it('detects duplicate canonical IDs across files and blocks lookup when an Archive transaction is pending (A41 controls)', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
    const critId1 = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
    const critId2 = 'AC-22222222-2222-4222-8222-222222222222';

    writeJsonAtomicSync('canonical-spec', path.join(repo, '.missionspec/specs/alpha.json'), {
      schemaVersion: 1,
      capability: 'alpha',
      requirements: [
        {
          id: reqId,
          title: 'Alpha',
          statement: 'Alpha statement',
          criteria: [{ id: critId1, description: 'C1', evidenceMode: 'none' }],
        },
      ],
    });
    writeJsonAtomicSync('canonical-spec', path.join(repo, '.missionspec/specs/beta.json'), {
      schemaVersion: 1,
      capability: 'beta',
      requirements: [
        {
          id: reqId,
          title: 'Beta duplicate ID',
          statement: 'Beta statement',
          criteria: [{ id: critId2, description: 'C2', evidenceMode: 'none' }],
        },
      ],
    });

    const ioDup = createBufferStreams();
    const codeDup = await runCli(['node', 'missionspec', 'spec', 'list', '--json'], {
      cwd: repo,
      streams: ioDup.streams,
    });
    expect(codeDup).toBe(1);
    expect(JSON.parse(ioDup.getStdout()).errors[0]?.code).toBe('SCHEMA_VALIDATION_FAILED');

    // Remove duplicate and add a pending Archive transaction journal -> returns RECOVERY_REQUIRED (exit 4)
    fs.unlinkSync(path.join(repo, '.missionspec/specs/beta.json'));
    const gitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    writeTransactionJournal(
      path.join(fs.realpathSync.native(gitDir), 'missionspec'),
      path.join(repo, '.missionspec'),
      {
        schemaVersion: 1,
        transactionFormatVersion: 1,
        transactionId: '11111111-1111-4111-8111-111111111111',
        operation: 'archive',
        changeId: 'repeat-init',
        revision: 'a'.repeat(64),
        phase: 'committed',
        sourceWorktreeId: '22222222-2222-4222-8222-222222222222',
        sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
        expectedOwner: null,
        expectedGeneration: 1,
        entries: [],
      },
    );

    const ioPending = createBufferStreams();
    const codePending = await runCli(['node', 'missionspec', 'spec', 'list', '--json'], {
      cwd: repo,
      streams: ioPending.streams,
    });
    expect(codePending).toBe(4);
    expect(JSON.parse(ioPending.getStdout()).errors[0]?.code).toBe('RECOVERY_REQUIRED');
  });
});
