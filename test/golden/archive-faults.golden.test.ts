import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerArchiveCommand } from '../../src/cli/commands/archive.js';
import { registerCheckCommand } from '../../src/cli/commands/check.js';
import { executeArchive, executeArchiveRecover } from '../../src/core/archive.js';
import {
  FakePromptAdapter,
   SimulatedCrashError,
  computeChangeDigests,
  computeRequirementDigest,
  faultInjector,
  runCli,
  sha256File,
  writeJsonAtomicSync,
} from '../../src/index.js';
import type {
  ApprovalRecord,
  CanonicalRequirement,
  ProgressRecord,
  WriterRecord,
} from '../../src/core/types.js';

const tempDirs: string[] = [];

function createTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-gf5-archive-'));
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
  faultInjector.clearAll();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('GF5 Golden Fixture: Archive Fault Injection, Rollback, and Writer-Release Recovery (A11, A17)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critA = 'AC-11111111-1111-4111-8111-111111111111';
  const critB = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
  const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
  const sessionId = '44444444-4444-4444-8444-444444444444';

  async function setupArchiveReadyRepo() {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'index.js'), 'export const ok = true;\n', 'utf8');
    execFileSync('git', ['add', 'src/index.js'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: repo });

    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Seed baseline canonical spec with criteria A and B
    const baselineReq: CanonicalRequirement = {
      id: reqId,
      title: 'Installer preservation',
      statement: 'Baseline statement.',
      criteria: [
        {
          id: critA,
          description: 'Original criterion A',
          evidenceMode: 'runnable',
          journeyRefs: [{ producerId: 'liftoff', journeyId: 'repeat-init' }],
        },
        {
          id: critB,
          description: 'Deprecated criterion B',
          evidenceMode: 'none',
        },
      ],
    };
    const expectedDigest = computeRequirementDigest(baselineReq);
    const canonicalSpecPath = path.join(repo, '.missionspec', 'specs', 'installer.json');
    writeJsonAtomicSync('canonical-spec', canonicalSpecPath, {
      schemaVersion: 1,
      capability: 'installer',
      requirements: [baselineReq],
    });
    const baselineCanonicalHash = sha256File(canonicalSpecPath);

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

    const changeDir = path.join(repo, '.missionspec', 'changes', 'repeat-init');
    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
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
            statement: 'Updated statement preserving A and retiring B.',
            criteria: [
              {
                id: critA,
                description: 'Updated criterion A',
                evidenceMode: 'runnable',
                checkIds: ['repeat-init'],
                journeyRefs: [{ producerId: 'liftoff', journeyId: 'repeat-init' }],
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
          title: 'Update installer preservation',
          criteria: [critA],
          dependsOn: [],
        },
      ],
      checks: [
        {
          id: 'repeat-init',
          runner: 'local',
          argv: [process.execPath, '-e', 'process.exit(0)'],
          cwd: '.',
          timeoutSeconds: 30,
        },
      ],
    });

    const revision = computeChangeDigests(changeDir).revision!;
    const msGitDir = path.join(getGitAdminDir(repo), 'missionspec');
    const worktreeIdObj = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'worktree-id.json'), 'utf8'),
    ) as { sourceWorktreeId: string };

    const approval: ApprovalRecord = {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      approvedAt: new Date().toISOString(),
      actorLabel: 'Tester',
    };
    writeJsonAtomicSync('approval', path.join(changeDir, 'approval.json'), approval);

    const progress: ProgressRecord = {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      implementationStarted: {
        firstGrantId: '55555555-5555-4555-8555-555555555555',
        sourceWorktreeId: worktreeIdObj.sourceWorktreeId,
        firstRevision: revision,
        firstGeneration: 3,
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
      generation: 3,
      owner: {
        changeId: 'repeat-init',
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

    const ioCheck = createBufferStreams();
    const checkCode = await runCli(
      [
        'node',
        'missionspec',
        'check',
        'run',
        'repeat-init',
        'repeat-init',
        '--revision',
        revision,
        '--session',
        sessionId,
        '--generation',
        '3',
        '--json',
      ],
      { cwd: repo, streams: ioCheck.streams, registerCommands: registerExtra },
    );
    expect(checkCode).toBe(0);

    return {
      repo,
      msGitDir,
      canonicalSpecPath,
      baselineCanonicalHash,
      revision,
      registerExtra,
    };
  }

  it('supports rollback in phase=prepared (archive_after_prepared and archive_after_canonical_replace) and refuses rollback after third-party edit', async () => {
    const {
      repo,
      canonicalSpecPath,
      baselineCanonicalHash,
      revision,
    } = await setupArchiveReadyRepo();

    // 1. Crash at archive_after_canonical_replace (canonical file replaced on disk, journal still phase=prepared)
    faultInjector.armCrash('archive_after_canonical_replace');
    await expect(
      executeArchive({
        cwd: repo,
        changeId: 'repeat-init',
        revision,
        sessionId,
        generation: 3,
      }),
    ).rejects.toBeInstanceOf(SimulatedCrashError);

    // Canonical file was updated to nextHash on disk before committed phase was flushed
    expect(sha256File(canonicalSpecPath)).not.toBe(baselineCanonicalHash);

    // Rollback restores exact priorHash from journal backup and retires journal!
    const rollbackRes = await executeArchiveRecover({
      cwd: repo,
      action: 'rollback',
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(rollbackRes.phase).toBe('rolled_back');
    expect(sha256File(canonicalSpecPath)).toBe(baselineCanonicalHash);
    expect(fs.existsSync(path.join(repo, '.missionspec/changes/repeat-init'))).toBe(true);

    // 2. Crash at archive_after_prepared, then simulate third-party external edit to canonical file -> rollback MUST fail with ARCHIVE_CONFLICT (exit 4)
    faultInjector.armCrash('archive_after_prepared');
    await expect(
      executeArchive({
        cwd: repo,
        changeId: 'repeat-init',
        revision,
        sessionId,
        generation: 3,
      }),
    ).rejects.toBeInstanceOf(SimulatedCrashError);

    fs.writeFileSync(
      canonicalSpecPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          capability: 'installer',
          requirements: [],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    await expect(
      executeArchiveRecover({
        cwd: repo,
        action: 'rollback',
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toMatchObject({
      code: 'ARCHIVE_CONFLICT',
      exitCode: 4,
    });
  });

  it('recovers interrupted Archive after directory move (archive_after_move_before_release) and after writer release (A11, A17)', async () => {
    const {
      repo,
      msGitDir,
      canonicalSpecPath,
      revision,
      registerExtra,
    } = await setupArchiveReadyRepo();

    // Crash after directory move (.missionspec/changes/repeat-init -> .missionspec/archive/repeat-init) and before writer release
    faultInjector.armCrash('archive_after_move_before_release');
    await expect(
      executeArchive({
        cwd: repo,
        changeId: 'repeat-init',
        revision,
        sessionId,
        generation: 3,
      }),
    ).rejects.toBeInstanceOf(SimulatedCrashError);

    expect(fs.existsSync(path.join(repo, '.missionspec/changes/repeat-init'))).toBe(false);
    expect(fs.existsSync(path.join(repo, '.missionspec/archive/repeat-init'))).toBe(true);

    // Rollback must be refused because phase is 'committed'
    await expect(
      executeArchiveRecover({
        cwd: repo,
        action: 'rollback',
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toMatchObject({
      code: 'ARCHIVE_CONFLICT',
      exitCode: 4,
    });

    // A17: Both project status and change status show repeat-init once in recovery_required with archiveRecovery and finish_archive_recovery
    const ioList = createBufferStreams();
    expect(
      await runCli(['node', 'missionspec', 'status', '--json'], {
        cwd: repo,
        streams: ioList.streams,
      }),
    ).toBe(0);
    const listData = JSON.parse(ioList.getStdout()).data;
    expect(listData.changes).toEqual([
      { id: 'repeat-init', title: 'Repeat init', state: 'recovery_required' },
    ]);
    expect(listData.archiveRecovery).toMatchObject({
      operation: 'archive',
      disposition: 'interrupted',
      changeId: 'repeat-init',
      revision,
      phase: 'committed',
    });
    expect(listData.nextSteps[0]).toMatchObject({
      action: 'finish_archive_recovery',
      actor: 'developer',
      changeId: 'repeat-init',
      revision,
      argv: ['missionspec', 'archive', 'recover', 'finish'],
    });

    const ioDetail = createBufferStreams();
    expect(
      await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
        cwd: repo,
        streams: ioDetail.streams,
      }),
    ).toBe(0);
    const detailData = JSON.parse(ioDetail.getStdout()).data;
    expect(['recovery_required', 'archived']).toContain(detailData.state);
    expect(detailData.archiveRecovery).toMatchObject({
      operation: 'archive',
      disposition: 'interrupted',
      phase: 'committed',
    });
    expect(detailData.nextSteps[0]?.action).toBe('finish_archive_recovery');

    // Run `missionspec archive recover finish` TWICE (A11 idempotent replay)
    const ioFinish1 = createBufferStreams();
    const finishCode1 = await runCli(
      ['node', 'missionspec', 'archive', 'recover', 'finish', '--json'],
      {
        cwd: repo,
        streams: ioFinish1.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerExtra,
      },
    );
    expect(finishCode1).toBe(0);
    expect(JSON.parse(ioFinish1.getStdout()).data.phase).toBe('completed');

    const ioFinish2 = createBufferStreams();
    const finishCode2 = await runCli(
      ['node', 'missionspec', 'archive', 'recover', 'finish', '--json'],
      {
        cwd: repo,
        streams: ioFinish2.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerExtra,
      },
    );
    expect(finishCode2).toBe(0);
    expect(JSON.parse(ioFinish2.getStdout()).data.idempotentReplay).toBe(true);

    // Verify writer is free at generation 3
    const writerAfter = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'writer.json'), 'utf8'),
    ) as WriterRecord;
    expect(writerAfter.owner).toBeNull();
    expect(writerAfter.generation).toBe(3);

    // Verify canonical spec has A with journeyRefs, checkIds stripped, and B removed (A2, A5)
    const finalSpec = JSON.parse(fs.readFileSync(canonicalSpecPath, 'utf8'));
    expect(finalSpec.requirements).toHaveLength(1);
    expect(finalSpec.requirements[0].criteria).toEqual([
      {
        id: critA,
        description: 'Updated criterion A',
        evidenceMode: 'runnable',
        journeyRefs: [{ producerId: 'liftoff', journeyId: 'repeat-init' }],
      },
    ]);

    // Verify status after recovery: archiveRecovery=null, active list empty, archived detail has empty nextSteps
    const ioListAfter = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioListAfter.streams,
    });
    const listAfterData = JSON.parse(ioListAfter.getStdout()).data;
    expect(listAfterData.changes).toEqual([]);
    expect(listAfterData.archiveRecovery).toBeNull();

    const ioDetailAfter = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioDetailAfter.streams,
    });
    const detailAfterData = JSON.parse(ioDetailAfter.getStdout()).data;
    expect(detailAfterData.state).toBe('archived');
    expect(detailAfterData.nextSteps).toEqual([]);
  });

  it('recovers cleanly after archive_after_writer_released and rejects mismatched owner injection before finish (A11 fault controls)', async () => {
    const { repo, msGitDir, revision } = await setupArchiveReadyRepo();

    faultInjector.armCrash('archive_after_writer_released');
    await expect(
      executeArchive({
        cwd: repo,
        changeId: 'repeat-init',
        revision,
        sessionId,
        generation: 3,
      }),
    ).rejects.toBeInstanceOf(SimulatedCrashError);

    // Negative control: inject an unexpected foreign owner before finish -> must fail with RECOVERY_REQUIRED (exit 4) and preserve that owner
    const foreignWriter: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId: JSON.parse(
        fs.readFileSync(path.join(msGitDir, 'worktree-id.json'), 'utf8'),
      ).sourceWorktreeId,
      generation: 3,
      owner: {
        changeId: 'foreign-change',
        sessionId: '99999999-9999-4999-8999-999999999999',
        host: 'codex',
        revision,
        sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
        editState: 'active',
        acquiredAt: new Date().toISOString(),
      },
    };
    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), foreignWriter);
    writeJsonAtomicSync(
      'writer',
      path.join(repo, '.missionspec', '.runtime', 'writer.json'),
      foreignWriter,
    );

    await expect(
      executeArchiveRecover({
        cwd: repo,
        action: 'finish',
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
      exitCode: 4,
    });

    // Foreign owner is preserved untouched
    const preserved = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'writer.json'), 'utf8'),
    ) as WriterRecord;
    expect(preserved.owner?.changeId).toBe('foreign-change');

    // Restore free writer at generation 3 and finish recovery
    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), {
      ...foreignWriter,
      owner: null,
    });
    writeJsonAtomicSync(
      'writer',
      path.join(repo, '.missionspec', '.runtime', 'writer.json'),
      {
        ...foreignWriter,
        owner: null,
      },
    );

    const res = await executeArchiveRecover({
      cwd: repo,
      action: 'finish',
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(res.phase).toBe('completed');
    expect(res.writerGeneration).toBe(3);
  });
});
