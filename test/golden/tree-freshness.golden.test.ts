import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerArchiveCommand } from '../../src/cli/commands/archive.js';
import { registerCheckCommand } from '../../src/cli/commands/check.js';
import {
  FakePromptAdapter,
  computeApplicationTreeDigest,
  computeChangeDigests,
  runCli,
  writeJsonAtomicSync,
} from '../../src/index.js';
import type { ApprovalRecord, ProgressRecord, WriterRecord } from '../../src/core/types.js';

const tempDirs: string[] = [];

function createTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-gf4-tree-'));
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

function getGitAdminDir(repo: string): string {
  const out = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir'], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();
  return fs.realpathSync.native(out);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('GF4 Golden Fixture: Application Tree Digest & Evidence Freshness', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critRunnable = 'AC-11111111-1111-4111-8111-111111111111';
  const critManual = 'AC-22222222-2222-4222-8222-222222222222';
  const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
  const sessionId = '44444444-4444-4444-8444-444444444444';

  it('keeps runnable and manual evidence fresh across .missionspec/ metadata commits and marks evidence stale on application tree commits', async () => {
    const repo = createTempGitRepo();

    // Create initial application file and commit
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'app.js'), 'export const value = 1;\n', 'utf8');
    execFileSync('git', ['add', 'src/app.js'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'Initial application commit'], { cwd: repo });

    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    await runCli(
      [
        'node',
        'missionspec',
        'change',
        'new',
        'tree-freshness',
        '--title',
        'Tree freshness golden fixture',
        '--json',
      ],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    const changeDir = path.join(repo, '.missionspec', 'changes', 'tree-freshness');
    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'add',
          capability: 'freshness',
          requirementId: reqId,
          requirement: {
            id: reqId,
            title: 'Tree freshness requirement',
            statement: 'Evidence stays fresh across metadata commits and becomes stale on app edits.',
            criteria: [
              {
                id: critRunnable,
                description: 'Runnable check passes.',
                evidenceMode: 'runnable',
                checkIds: ['unit-test'],
              },
              {
                id: critManual,
                description: 'Manual visual attestation passes.',
                evidenceMode: 'manual',
              },
            ],
          },
        },
      ],
    });

    writeJsonAtomicSync('tasks', path.join(changeDir, 'tasks.json'), {
      schemaVersion: 1,
      tasks: [
        {
          id: taskId,
          title: 'Implement and verify feature',
          criteria: [critRunnable, critManual],
          dependsOn: [],
        },
      ],
      checks: [
        {
          id: 'unit-test',
          runner: 'local',
          argv: [process.execPath, '-e', 'process.exit(0)'],
          cwd: '.',
          timeoutSeconds: 30,
        },
      ],
    });

    const digests = computeChangeDigests(changeDir);
    expect(digests.revision).toMatch(/^[0-9a-f]{64}$/);
    const revision = digests.revision!;

    // Write approval.json and progress.json + active writer at generation 1
    const gitAdminDir = getGitAdminDir(repo);
    const msGitDir = path.join(gitAdminDir, 'missionspec');
    const worktreeIdObj = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'worktree-id.json'), 'utf8'),
    ) as { sourceWorktreeId: string };

    const approval: ApprovalRecord = {
      schemaVersion: 1,
      changeId: 'tree-freshness',
      revision,
      approvedAt: new Date().toISOString(),
      actorLabel: 'Tester',
    };
    writeJsonAtomicSync('approval', path.join(changeDir, 'approval.json'), approval);

    const progress: ProgressRecord = {
      schemaVersion: 1,
      changeId: 'tree-freshness',
      revision,
      implementationStarted: {
        firstGrantId: '55555555-5555-4555-8555-555555555555',
        sourceWorktreeId: worktreeIdObj.sourceWorktreeId,
        firstRevision: revision,
        firstGeneration: 1,
        startedAt: new Date().toISOString(),
      },
      tasks: {
        [taskId]: {
          state: 'done',
          updatedAt: new Date().toISOString(),
        },
      },
    };
    writeJsonAtomicSync('progress', path.join(changeDir, 'progress.json'), progress);

    const writer: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId: worktreeIdObj.sourceWorktreeId,
      generation: 1,
      owner: {
        changeId: 'tree-freshness',
        sessionId,
        host: 'copilot',
        revision,
        sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
        editState: 'active',
        acquiredAt: new Date().toISOString(),
      },
    };
    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), writer);
    writeJsonAtomicSync(
      'writer',
      path.join(repo, '.missionspec', '.runtime', 'writer.json'),
      writer,
    );

    const registerExtra = (prog: Parameters<typeof registerCheckCommand>[0], getCtx: Parameters<typeof registerCheckCommand>[1]) => {
      registerCheckCommand(prog, getCtx);
      registerArchiveCommand(prog, getCtx);
    };

    // 1. Dirty application tree must reject check run with EVIDENCE_REQUIRED (exit 3)
    fs.writeFileSync(path.join(repo, 'src', 'untracked.tmp'), 'dirty\n', 'utf8');
    const ioDirty = createBufferStreams();
    const dirtyCode = await runCli(
      [
        'node',
        'missionspec',
        'check',
        'run',
        'tree-freshness',
        'unit-test',
        '--revision',
        revision,
        '--session',
        sessionId,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioDirty.streams, registerCommands: registerExtra },
    );
    expect(dirtyCode).toBe(3);
    expect(JSON.parse(ioDirty.getStdout()).errors[0]?.code).toBe('EVIDENCE_REQUIRED');
    fs.unlinkSync(path.join(repo, 'src', 'untracked.tmp'));

    // 2. Clean application tree: run runnable check and record manual attestation
    const treeDigestBefore = await computeApplicationTreeDigest(repo);
    const ioRun = createBufferStreams();
    const runCode = await runCli(
      [
        'node',
        'missionspec',
        'check',
        'run',
        'tree-freshness',
        'unit-test',
        '--revision',
        revision,
        '--session',
        sessionId,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioRun.streams, registerCommands: registerExtra },
    );
    expect(runCode).toBe(0);
    const runData = JSON.parse(ioRun.getStdout()).data;
    expect(runData.state).toBe('passed');
    expect(runData.treeDigest).toBe(treeDigestBefore);

    const ioAttest = createBufferStreams();
    const attestCode = await runCli(
      [
        'node',
        'missionspec',
        'check',
        'attest',
        'tree-freshness',
        critManual,
        '--revision',
        revision,
        '--outcome',
        'passed',
        '--reason',
        'Verified layout manually in terminal.',
        '--json',
      ],
      {
        cwd: repo,
        streams: ioAttest.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerExtra,
      },
    );
    expect(attestCode).toBe(0);

    // 3. Commit ONLY .missionspec/ metadata -> HEAD SHA changes, but treeDigest and evidence stay fresh!
    const headBeforeMetaCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    fs.writeFileSync(
      path.join(changeDir, 'discovery.md'),
      '# Discovery notes\n\nMetadata-only commit inside .missionspec/.\n',
      'utf8',
    );
    execFileSync('git', ['add', '.missionspec'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'chore: commit .missionspec metadata only'], {
      cwd: repo,
    });
    const headAfterMetaCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    expect(headAfterMetaCommit).not.toBe(headBeforeMetaCommit);

    const treeDigestAfterMeta = await computeApplicationTreeDigest(repo);
    expect(treeDigestAfterMeta).toBe(treeDigestBefore);

    const ioStatusFresh = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'tree-freshness', '--json'], {
      cwd: repo,
      streams: ioStatusFresh.streams,
    });
    const statusFresh = JSON.parse(ioStatusFresh.getStdout()).data;
    expect(statusFresh.state).toBe('ready_to_archive');
    expect(statusFresh.readiness.canArchive).toBe(true);
    expect(statusFresh.criteria.map((c: { state: string }) => c.state)).toEqual([
      'passed',
      'passed',
    ]);

    const ioPreviewPass = createBufferStreams();
    const previewCode = await runCli(
      ['node', 'missionspec', 'archive', 'tree-freshness', '--dry-run', '--json'],
      { cwd: repo, streams: ioPreviewPass.streams, registerCommands: registerExtra },
    );
    expect(previewCode).toBe(0);

    // 4. Modify and commit an application file outside .missionspec/ -> evidence becomes STALE!
    fs.writeFileSync(path.join(repo, 'src', 'app.js'), 'export const value = 2;\n', 'utf8');
    execFileSync('git', ['add', 'src/app.js'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'feat: update application code'], { cwd: repo });

    const treeDigestAfterAppEdit = await computeApplicationTreeDigest(repo);
    expect(treeDigestAfterAppEdit).not.toBe(treeDigestBefore);

    const ioStatusStale = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'tree-freshness', '--json'], {
      cwd: repo,
      streams: ioStatusStale.streams,
    });
    const statusStale = JSON.parse(ioStatusStale.getStdout()).data;
    expect(statusStale.state).toBe('implementing');
    expect(statusStale.readiness.canArchive).toBe(false);
    expect(statusStale.criteria.map((c: { state: string }) => c.state)).toEqual([
      'stale',
      'stale',
    ]);

    const ioArchiveStale = createBufferStreams();
    const archiveStaleCode = await runCli(
      [
        'node',
        'missionspec',
        'archive',
        'tree-freshness',
        '--revision',
        revision,
        '--session',
        sessionId,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioArchiveStale.streams, registerCommands: registerExtra },
    );
    expect(archiveStaleCode).toBe(3);
    expect(JSON.parse(ioArchiveStale.getStdout()).errors[0]?.code).toBe('EVIDENCE_REQUIRED');
  });
});
