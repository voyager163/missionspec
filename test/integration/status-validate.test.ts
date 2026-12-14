import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FakePromptAdapter,
  computeRequirementDigest,
  runCli,
  writeJsonAtomicSync,
} from '../../src/index.js';
import type { CanonicalRequirement } from '../../src/core/types.js';

const tempDirs: string[] = [];

function makeInitializedRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-status-validate-'));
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

describe('Pure Validation Engine (validate) & Read-Only status (P1-T6, A5, A6)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critA = 'AC-11111111-1111-4111-8111-111111111111';
  const critB = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
  const task1 = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

  it('validates a complete change, enforces A5 criterion removal rules, and keeps revision stable under CRLF/key reorder', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Seed canonical requirement with criteria A and B (A5 fixture)
    const canonicalReq: CanonicalRequirement = {
      id: reqId,
      title: 'Installer preservation',
      statement: 'Repeating init preserves edited skills.',
      criteria: [
        { id: critA, description: 'Criterion A', evidenceMode: 'runnable' },
        { id: critB, description: 'Criterion B to be removed', evidenceMode: 'none' },
      ],
    };
    const expectedDigest = computeRequirementDigest(canonicalReq);
    writeJsonAtomicSync('canonical-spec', path.join(repo, '.missionspec/specs/installer.json'), {
      schemaVersion: 1,
      capability: 'installer',
      requirements: [canonicalReq],
    });

    await runCli(
      [
        'node',
        'missionspec',
        'change',
        'new',
        'repeat-init',
        '--title',
        'Repeat init',
        '--json',
      ],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    // Replace canonical requirement with A alone WITHOUT declaring removedCriteria -> must fail with CRITERION_REMOVAL_UNDECLARED (exit 1)
    writeJsonAtomicSync(
      'requirements',
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      {
        schemaVersion: 1,
        edits: [
          {
            op: 'replace',
            capability: 'installer',
            requirementId: reqId,
            expectedDigest,
            requirement: {
              id: reqId,
              title: 'Installer preservation',
              statement: 'Repeating init preserves edited skills.',
              criteria: [
                {
                  id: critA,
                  description: 'Criterion A',
                  evidenceMode: 'runnable',
                  checkIds: ['repeat-init'],
                },
              ],
            },
          },
        ],
      },
    );
    writeJsonAtomicSync(
      'tasks',
      path.join(repo, '.missionspec/changes/repeat-init/tasks.json'),
      {
        schemaVersion: 1,
        tasks: [
          {
            id: task1,
            title: 'Verify criterion A',
            criteria: [critA],
            dependsOn: [],
          },
        ],
        checks: [
          {
            id: 'repeat-init',
            runner: 'local',
            argv: ['npm', 'test'],
            cwd: '.',
            timeoutSeconds: 60,
          },
        ],
      },
    );

    const ioFail = createBufferStreams();
    const codeFail = await runCli(
      ['node', 'missionspec', 'validate', 'repeat-init', '--json'],
      { cwd: repo, streams: ioFail.streams },
    );
    expect(codeFail).toBe(1);
    const failJson = JSON.parse(ioFail.getStdout());
    expect(failJson.ok).toBe(false);
    expect(failJson.errors[0]?.code).toBe('CRITERION_REMOVAL_UNDECLARED');
    expect(failJson.errors[0]?.relatedIds).toContain(critB);

    // Now declare removedCriteria for B with a reason -> validate passes (exit 0)!
    writeJsonAtomicSync(
      'requirements',
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      {
        schemaVersion: 1,
        edits: [
          {
            op: 'replace',
            capability: 'installer',
            requirementId: reqId,
            expectedDigest,
            removedCriteria: [
              {
                criterionId: critB,
                reason: 'The deprecated text-only warning is being retired.',
              },
            ],
            requirement: {
              id: reqId,
              title: 'Installer preservation',
              statement: 'Repeating init preserves edited skills.',
              criteria: [
                {
                  id: critA,
                  description: 'Criterion A',
                  evidenceMode: 'runnable',
                  checkIds: ['repeat-init'],
                },
              ],
            },
          },
        ],
      },
    );

    const ioPass = createBufferStreams();
    const codePass = await runCli(
      ['node', 'missionspec', 'validate', 'repeat-init', '--json'],
      { cwd: repo, streams: ioPass.streams },
    );
    expect(codePass).toBe(0);
    expect(JSON.parse(ioPass.getStdout()).data.valid).toBe(true);

    // Check status detail and verify revision digest stability when proposal.md uses CRLF
    const ioStatus1 = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatus1.streams,
    });
    const status1 = JSON.parse(ioStatus1.getStdout()).data;
    expect(status1.state).toBe('draft');
    expect(status1.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(status1.nextSteps[0]).toEqual({
      action: 'review_and_approve',
      actor: 'developer',
      changeId: 'repeat-init',
      revision: status1.revision,
      message: 'Review the repeat-init plan and approve this revision.',
    });

    const proposalPath = path.join(repo, '.missionspec/changes/repeat-init/proposal.md');
    const lfProposal = fs.readFileSync(proposalPath, 'utf8');
    fs.writeFileSync(proposalPath, lfProposal.replace(/\n/g, '\r\n'), 'utf8');

    const ioStatus2 = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatus2.streams,
    });
    const status2 = JSON.parse(ioStatus2.getStdout()).data;
    expect(status2.revision).toBe(status1.revision);
  });

  it('preserves two active changes on status read and produces diagnostics without crashing list mode on a malformed record', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Zero active changes -> start_discovery
    const ioZero = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioZero.streams,
    });
    expect(JSON.parse(ioZero.getStdout()).data.nextSteps[0]?.action).toBe('start_discovery');

    // Create two changes: alpha and beta
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'alpha', '--title', 'Alpha change', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'beta', '--title', 'Beta change', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    // Corrupt beta/requirements.json with invalid JSON
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/beta/requirements.json'),
      '{broken json',
      'utf8',
    );

    // List mode must still exit 0, list both changes, surface diagnostics on beta, and offer select_change
    const ioList = createBufferStreams();
    const listCode = await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioList.streams,
    });
    expect(listCode).toBe(0);
    const listData = JSON.parse(ioList.getStdout()).data;
    expect(listData.changes.map((c: { id: string }) => c.id)).toEqual(['alpha', 'beta']);
    const betaEntry = listData.changes.find((c: { id: string }) => c.id === 'beta');
    expect(betaEntry.diagnostics.length).toBeGreaterThan(0);
    expect(listData.nextSteps[0]?.action).toBe('select_change');
  });
});
