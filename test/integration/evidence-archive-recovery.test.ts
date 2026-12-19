import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- .mjs CLI script imported in Vitest without separate .d.mts file
import { createSyntheticQualificationBundle, verifyQualificationBundle } from '../../scripts/verify-qualification-bundle.mjs';
import { registerAdapterCommand } from '../../src/cli/commands/adapter.js';
import { registerArchiveCommand } from '../../src/cli/commands/archive.js';
import { registerCheckCommand } from '../../src/cli/commands/check.js';
import { registerDiagnoseCommand } from '../../src/cli/commands/diagnose.js';
import { registerRecoverCommand } from '../../src/cli/commands/recover.js';
import { executeArchive, executeArchiveRecover } from '../../src/core/archive.js';
import { captureTwoLayerGitSnapshot, executeRecover } from '../../src/core/recovery.js';
import {
  configureAdapterSupervisor,
  executeAdapterChallenge,
  executeAdapterRecordStop,
  executeAdapterShutdownProof,
  executeAdapterVerifyWrite,
  writeShutdownProof,
  writeShutdownReceipt,
} from '../../src/hosts/adapter-runtime.js';
import {
  FakePromptAdapter,
  SimulatedCrashError,
  computeApplicationTreeDigest,
  computeChangeDigests,
  faultInjector,
  runCli,
  sha256File,
  sha256Hex,
  writeJsonAtomicSync,
  writeTransactionJournal,
} from '../../src/index.js';
import type {
  ApprovalRecord,
  GrantReceiptRecord,
  HandoffsFile,
  ImplementCheckpointRecord,
  ProgressRecord,
  TransactionJournalRecord,
  WriterRecord,
} from '../../src/core/types.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

function createTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-p3-p4-int-'));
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

const registerAllSession3Commands = (
  prog: Parameters<typeof registerCheckCommand>[0],
  getCtx: Parameters<typeof registerCheckCommand>[1],
) => {
  registerCheckCommand(prog, getCtx);
  registerDiagnoseCommand(prog, getCtx);
  registerArchiveCommand(prog, getCtx);
  registerRecoverCommand(prog, getCtx);
  registerAdapterCommand(prog, getCtx);
};

afterEach(() => {
  faultInjector.clearAll();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Checks, Evidence Receipts, and Diagnose (P3-T3, A2, A3, A4)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critId = 'AC-11111111-1111-4111-8111-111111111111';
  const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
  const sessionId = '44444444-4444-4444-8444-444444444444';

  it('enforces A3 attempt ordering (attempt 2 fails before attempt 1 passes -> status stays failed and blocks Archive) and receipt deduplication/conflict rules', async () => {
    const repo = createTempGitRepo();
    fs.writeFileSync(path.join(repo, 'app.txt'), 'v1\n', 'utf8');
    execFileSync('git', ['add', 'app.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'repeat-init', '--title', 'Repeat init', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    const changeDir = path.join(repo, '.missionspec/changes/repeat-init');
    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'add',
          capability: 'installer',
          requirementId: reqId,
          requirement: {
            id: reqId,
            title: 'Repeat init',
            statement: 'Repeat init statement.',
            criteria: [
              {
                id: critId,
                description: 'Runnable check passes.',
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
      tasks: [{ id: taskId, title: 'Task 1', criteria: [critId], dependsOn: [] }],
      checks: [
        {
          id: 'repeat-init',
          runner: 'liftoff',
          timeoutSeconds: 60,
          journeyRef: { producerId: 'liftoff', journeyId: 'repeat-init' },
        },
      ],
    });

    const revision = computeChangeDigests(changeDir).revision!;
    const msGitDir = path.join(getGitAdminDir(repo), 'missionspec');
    const sourceWorktreeId = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'worktree-id.json'), 'utf8'),
    ).sourceWorktreeId as string;

    writeJsonAtomicSync('approval', path.join(changeDir, 'approval.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      approvedAt: new Date().toISOString(),
      actorLabel: 'Tester',
    } satisfies ApprovalRecord);

    writeJsonAtomicSync('progress', path.join(changeDir, 'progress.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      implementationStarted: {
        firstGrantId: '55555555-5555-4555-8555-555555555555',
        sourceWorktreeId,
        firstRevision: revision,
        firstGeneration: 1,
        startedAt: new Date().toISOString(),
      },
      tasks: { [taskId]: { state: 'done', updatedAt: new Date().toISOString() } },
    } satisfies ProgressRecord);

    const writer: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 1,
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
    writeJsonAtomicSync('writer', path.join(repo, '.missionspec/.runtime/writer.json'), writer);

    // 1. Without --async in standalone mode, Liftoff runner records unavailable (exit 5)
    const ioUnavail = createBufferStreams();
    const unavailCode = await runCli(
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
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioUnavail.streams, registerCommands: registerAllSession3Commands },
    );
    expect(unavailCode).toBe(5);
    expect(JSON.parse(ioUnavail.getStdout()).errors[0]?.code).toBe('CHECK_UNAVAILABLE');

    // 2. Reserve Attempt #2 and Attempt #3 with --async
    const ioReserve2 = createBufferStreams();
    expect(
      await runCli(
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
          '1',
          '--async',
          '--json',
        ],
        { cwd: repo, streams: ioReserve2.streams, registerCommands: registerAllSession3Commands },
      ),
    ).toBe(0);
    const attempt2 = JSON.parse(ioReserve2.getStdout()).data;
    expect(attempt2.attemptNumber).toBe(2);
    expect(attempt2.state).toBe('pending');

    const ioReserve3 = createBufferStreams();
    expect(
      await runCli(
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
          '1',
          '--async',
          '--json',
        ],
        { cwd: repo, streams: ioReserve3.streams, registerCommands: registerAllSession3Commands },
      ),
    ).toBe(0);
    const attempt3 = JSON.parse(ioReserve3.getStdout()).data;
    expect(attempt3.attemptNumber).toBe(3);

    const treeDigest = await computeApplicationTreeDigest(repo);

    // 3. Complete Attempt #3 FIRST as failed (exit 5), then complete Attempt #2 as passed (exit 0)
    const receipt3Payload = JSON.stringify({
      schemaVersion: 1,
      sourceWorktreeId,
      changeId: 'repeat-init',
      revision,
      attemptId: attempt3.attemptId,
      attemptNumber: 3,
      criterionIds: [critId],
      checkId: 'repeat-init',
      runner: 'liftoff',
      treeDigest,
      producerId: 'liftoff',
      producerResultId: 'res-3',
      outcome: 'failed',
      finishedAt: new Date().toISOString(),
      evidenceRef: 'liftoff://runs/3',
      reason: 'Assertion failed on attempt 3',
    });
    const ioRec3 = createBufferStreams();
    const rec3Code = await runCli(
      [
        'node',
        'missionspec',
        'check',
        'receipt',
        'repeat-init',
        'repeat-init',
        '--attempt',
        attempt3.attemptId,
        '--json',
      ],
      {
        cwd: repo,
        stdin: receipt3Payload,
        streams: ioRec3.streams,
        registerCommands: registerAllSession3Commands,
      },
    );
    expect(rec3Code).toBe(5);

    const receipt2Payload = JSON.stringify({
      schemaVersion: 1,
      sourceWorktreeId,
      changeId: 'repeat-init',
      revision,
      attemptId: attempt2.attemptId,
      attemptNumber: 2,
      criterionIds: [critId],
      checkId: 'repeat-init',
      runner: 'liftoff',
      treeDigest,
      producerId: 'liftoff',
      producerResultId: 'res-2',
      outcome: 'passed',
      finishedAt: new Date().toISOString(),
      evidenceRef: 'liftoff://runs/2',
    });
    const ioRec2 = createBufferStreams();
    const rec2Code = await runCli(
      [
        'node',
        'missionspec',
        'check',
        'receipt',
        'repeat-init',
        'repeat-init',
        '--attempt',
        attempt2.attemptId,
        '--json',
      ],
      {
        cwd: repo,
        stdin: receipt2Payload,
        streams: ioRec2.streams,
        registerCommands: registerAllSession3Commands,
      },
    );
    expect(rec2Code).toBe(0);

    // Identical replay of receipt2 is deduplicated (exit 0)
    const ioRec2Replay = createBufferStreams();
    expect(
      await runCli(
        [
          'node',
          'missionspec',
          'check',
          'receipt',
          'repeat-init',
          'repeat-init',
          '--attempt',
          attempt2.attemptId,
          '--json',
        ],
        {
          cwd: repo,
          stdin: receipt2Payload,
          streams: ioRec2Replay.streams,
          registerCommands: registerAllSession3Commands,
        },
      ),
    ).toBe(0);
    expect(JSON.parse(ioRec2Replay.getStdout()).data.deduplicated).toBe(true);

    // Conflicting replay on attempt2 returns RECEIPT_CONFLICT (exit 4)
    const ioConflict = createBufferStreams();
    expect(
      await runCli(
        [
          'node',
          'missionspec',
          'check',
          'receipt',
          'repeat-init',
          'repeat-init',
          '--attempt',
          attempt2.attemptId,
          '--json',
        ],
        {
          cwd: repo,
          stdin: JSON.stringify({
            ...JSON.parse(receipt2Payload),
            outcome: 'failed',
          }),
          streams: ioConflict.streams,
          registerCommands: registerAllSession3Commands,
        },
      ),
    ).toBe(4);
    expect(JSON.parse(ioConflict.getStdout()).errors[0]?.code).toBe('RECEIPT_CONFLICT');

    // Status still reports FAILED from attempt #3 (the highest attemptNumber for this revision+tree) and blocks Archive!
    const ioStatus = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatus.streams,
    });
    const statusData = JSON.parse(ioStatus.getStdout()).data;
    expect(statusData.criteria[0].state).toBe('failed');
    expect(statusData.readiness.canArchive).toBe(false);

    const ioArchBlock = createBufferStreams();
    expect(
      await runCli(
        [
          'node',
          'missionspec',
          'archive',
          'repeat-init',
          '--revision',
          revision,
          '--session',
          sessionId,
          '--generation',
          '1',
          '--json',
        ],
        { cwd: repo, streams: ioArchBlock.streams, registerCommands: registerAllSession3Commands },
      ),
    ).toBe(3);
  });

  it('runs read-only diagnose preserving dirty tracked and untracked files and returns unavailable (exit 5) in standalone v1 (A4)', async () => {
    const repo = createTempGitRepo();
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'baseline\n', 'utf8');
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'baseline'], { cwd: repo });

    // Dirty tracked file and add untracked file
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'dirty-edit\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'untracked-notes\n', 'utf8');
    const trackedHashBefore = sha256File(path.join(repo, 'tracked.txt'));
    const untrackedHashBefore = sha256File(path.join(repo, 'untracked.txt'));

    const ioDiag = createBufferStreams();
    const diagCode = await runCli(['node', 'missionspec', 'diagnose', '--json'], {
      cwd: repo,
      stdin: JSON.stringify({
        schemaVersion: 1,
        mode: 'diagnose',
        question: 'Why did the check fail?',
        repositoryRef: 'refs/heads/main',
        observedTree: 'a'.repeat(64),
        paths: ['tracked.txt'],
      }),
      streams: ioDiag.streams,
      registerCommands: registerAllSession3Commands,
    });

    expect(diagCode).toBe(5);
    const env = JSON.parse(ioDiag.getStdout());
    expect(env.ok).toBe(false);
    expect(env.errors[0]?.code).toBe('DIAGNOSE_UNAVAILABLE');
    expect(env.data).toEqual({
      mode: 'diagnose',
      outcome: 'unavailable',
      observations: [],
      evidenceRefs: [],
      unknowns: ['No diagnostic adapter configured in standalone v1'],
    });

    expect(sha256File(path.join(repo, 'tracked.txt'))).toBe(trackedHashBefore);
    expect(sha256File(path.join(repo, 'untracked.txt'))).toBe(untrackedHashBefore);
  });
});

describe('Archive Source Worktree/Checkout Guards & Serialization Barriers (A45, A49, A59, A64, A65)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critId = 'AC-11111111-1111-4111-8111-111111111111';
  const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

  async function buildReadyChangeOnBranchA() {
    const repo = createTempGitRepo();
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const x = 1;\n', 'utf8');
    execFileSync('git', ['add', 'app.js'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: repo });

    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'repeat-init', '--title', 'Repeat init', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    const changeDir = path.join(repo, '.missionspec/changes/repeat-init');
    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'add',
          capability: 'installer',
          requirementId: reqId,
          requirement: {
            id: reqId,
            title: 'Repeat init',
            statement: 'Statement.',
            criteria: [
              {
                id: critId,
                description: 'Criterion 1',
                evidenceMode: 'none',
              },
            ],
          },
        },
      ],
    });
    writeJsonAtomicSync('tasks', path.join(changeDir, 'tasks.json'), {
      schemaVersion: 1,
      tasks: [{ id: taskId, title: 'Task 1', criteria: [critId], dependsOn: [] }],
      checks: [],
    });

    const revision = computeChangeDigests(changeDir).revision!;
    const msGitDir = path.join(getGitAdminDir(repo), 'missionspec');
    const sourceWorktreeId = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'worktree-id.json'), 'utf8'),
    ).sourceWorktreeId as string;

    writeJsonAtomicSync('approval', path.join(changeDir, 'approval.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      approvedAt: new Date().toISOString(),
      actorLabel: 'Tester',
    } satisfies ApprovalRecord);

    writeJsonAtomicSync('progress', path.join(changeDir, 'progress.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      implementationStarted: {
        firstGrantId: '55555555-5555-4555-8555-555555555555',
        sourceWorktreeId,
        firstRevision: revision,
        firstGeneration: 1,
        startedAt: new Date().toISOString(),
      },
      tasks: { [taskId]: { state: 'done', updatedAt: new Date().toISOString() } },
    } satisfies ProgressRecord);

    // Record released checkpoint & reservation on refs/heads/main
    const cpId = '66666666-6666-4666-8666-666666666666';
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    const cp: ImplementCheckpointRecord = {
      schemaVersion: 1,
      kind: 'implement',
      checkpointId: cpId,
      changeId: 'repeat-init',
      revision,
      observedDraftDigest: revision,
      requiresReapproval: false,
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      writerGeneration: 1,
      taskCursor: null,
      headSha,
      indexLayer: {},
      workingLayer: {},
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomicSync('checkpoint', path.join(changeDir, 'checkpoint.json'), cp);

    const handoffs: HandoffsFile = {
      schemaVersion: 1,
      sourceWorktreeId,
      entries: {
        'repeat-init': {
          checkpointId: cpId,
          revision,
          writerGeneration: 1,
          savedHead: headSha,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
          requiresReapproval: false,
          protectedPaths: [],
          taskPaths: [],
        },
      },
    };
    writeJsonAtomicSync('handoffs', path.join(msGitDir, 'handoffs.json'), handoffs);

    // Also add planning-checkpoint.json to test A65 planningRecordDigest capture
    writeJsonAtomicSync(
      'planning-checkpoint',
      path.join(changeDir, 'planning-checkpoint.json'),
      {
        schemaVersion: 1,
        kind: 'planning',
        checkpointId: '77777777-7777-4777-8777-777777777777',
        changeId: 'repeat-init',
        step: 'review',
        draftDigest: revision,
        openQuestion: null,
        nextAction: 'Approve and implement',
        updatedAt: new Date().toISOString(),
        receipts: {},
      },
    );

    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'commit archive-ready change'], { cwd: repo });
    execFileSync('git', ['branch', 'branch-b'], { cwd: repo });

    return { repo, msGitDir, changeDir, revision, sourceWorktreeId, cp };
  }

  it('enforces A49 worktree mismatch, A59 checkout mismatch, and A45 restricted handoff reapproval gate', async () => {
    const { repo, changeDir, cp } = await buildReadyChangeOnBranchA();

    // 1. A45: requiresReapproval=true blocks Archive with APPROVAL_REQUIRED (exit 3)
    writeJsonAtomicSync('checkpoint', path.join(changeDir, 'checkpoint.json'), {
      ...cp,
      requiresReapproval: true,
    });
    await expect(
      executeArchive({ cwd: repo, changeId: 'repeat-init', dryRun: true }),
    ).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED',
      exitCode: 3,
    });
    writeJsonAtomicSync('checkpoint', path.join(changeDir, 'checkpoint.json'), cp);

    // 2. A59: Switch to branch-b -> Archive dry-run and apply reject with ARCHIVE_CHECKOUT_MISMATCH (exit 4)
    execFileSync('git', ['switch', 'branch-b'], { cwd: repo });
    await expect(
      executeArchive({ cwd: repo, changeId: 'repeat-init', dryRun: true }),
    ).rejects.toMatchObject({
      code: 'ARCHIVE_CHECKOUT_MISMATCH',
      exitCode: 4,
    });
    execFileSync('git', ['switch', 'main'], { cwd: repo });

    // 3. A49: Mismatched implementationStarted.sourceWorktreeId rejects with ARCHIVE_WORKTREE_MISMATCH (exit 4)
    const progPath = path.join(changeDir, 'progress.json');
    const prog = JSON.parse(fs.readFileSync(progPath, 'utf8')) as ProgressRecord;
    writeJsonAtomicSync('progress', progPath, {
      ...prog,
      implementationStarted: {
        ...prog.implementationStarted!,
        sourceWorktreeId: '99999999-9999-4999-8999-999999999999',
      },
    });
    await expect(
      executeArchive({ cwd: repo, changeId: 'repeat-init', dryRun: true }),
    ).rejects.toMatchObject({
      code: 'ARCHIVE_WORKTREE_MISMATCH',
      exitCode: 4,
    });
  });

  it('serializes Archive with external git switch ("Switch wins" & "Archive wins", A64) and captures planningRecordDigest (A65)', async () => {
    const { repo, changeDir, revision } = await buildReadyChangeOnBranchA();
    const expectedPlanningDigest = sha256File(
      path.join(changeDir, 'planning-checkpoint.json'),
    );

    // Case 1 ("Switch wins"): Hold Archive at archive_after_prepared (before acquiring index.lock), switch to branch-b, then release barrier
    const switchBarrier = faultInjector.armBarrier('archive_after_prepared');
    const archivePromise = executeArchive({
      cwd: repo,
      changeId: 'repeat-init',
      revision,
    });

    await switchBarrier.reached;
    execFileSync('git', ['switch', 'branch-b'], { cwd: repo });
    switchBarrier.release();

    await expect(archivePromise).rejects.toMatchObject({
      code: 'ARCHIVE_CHECKOUT_MISMATCH',
      exitCode: 4,
    });
    expect(fs.existsSync(path.join(repo, '.missionspec/specs/installer.json'))).toBe(false);

    // Attempting recovery on branch-b is also rejected with ARCHIVE_CHECKOUT_MISMATCH (exit 4)
    await expect(
      executeArchiveRecover({
        cwd: repo,
        action: 'rollback',
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toMatchObject({
      code: 'ARCHIVE_CHECKOUT_MISMATCH',
      exitCode: 4,
    });

    // Switch back to main and rollback the prepared journal so we can test "Archive wins"
    execFileSync('git', ['switch', 'main'], { cwd: repo });
    await executeArchiveRecover({
      cwd: repo,
      action: 'rollback',
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });

    // Case 2 ("Archive wins"): Hold Archive at archive_after_checkout_guard (while <git-dir>/index.lock is held!)
    const guardBarrier = faultInjector.armBarrier('archive_after_checkout_guard');
    const archiveWinPromise = executeArchive({
      cwd: repo,
      changeId: 'repeat-init',
      revision,
    });

    await guardBarrier.reached;

    // External `git switch branch-b` must fail with index.lock contention while Archive holds the checkout guard!
    let externalSwitchFailed = false;
    try {
      await execFileAsync('git', ['switch', 'branch-b'], { cwd: repo });
    } catch {
      externalSwitchFailed = true;
    }
    expect(externalSwitchFailed).toBe(true);

    guardBarrier.release();
    const archiveRes = await archiveWinPromise;
    expect(archiveRes.archivedPath).toBe('.missionspec/archive/repeat-init');
    expect(archiveRes.planningRecordDigest).toBe(expectedPlanningDigest);
    expect(
      fs.existsSync(
        path.join(repo, '.missionspec/archive/repeat-init/planning-checkpoint.json'),
      ),
    ).toBe(true);
  });
});

describe('Transaction Recovery, Multi-Step Git-Edit Consent, and Desktop Adapter Supervisor (P4-T2, P4-T4, P4-T5)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critId = 'AC-11111111-1111-4111-8111-111111111111';
  const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
  const senderSession = '44444444-4444-4444-8444-444444444444';
  const receiverSession = '88888888-8888-4888-8888-888888888888';

  async function setupApprovedChange() {
    const repo = createTempGitRepo();
    fs.writeFileSync(
      path.join(repo, 'notes.txt'),
      'line1\nline2\nline3\nline4\nline5\n',
      'utf8',
    );
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'baseline notes'], { cwd: repo });

    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'repeat-init', '--title', 'Repeat init', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    const changeDir = path.join(repo, '.missionspec/changes/repeat-init');
    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'add',
          capability: 'installer',
          requirementId: reqId,
          requirement: {
            id: reqId,
            title: 'Repeat init',
            statement: 'Statement.',
            criteria: [{ id: critId, description: 'Crit 1', evidenceMode: 'none' }],
          },
        },
      ],
    });
    writeJsonAtomicSync('tasks', path.join(changeDir, 'tasks.json'), {
      schemaVersion: 1,
      tasks: [{ id: taskId, title: 'Task 1', criteria: [critId], dependsOn: [] }],
      checks: [],
    });

    const revision = computeChangeDigests(changeDir).revision!;
    const msGitDir = path.join(getGitAdminDir(repo), 'missionspec');
    const sourceWorktreeId = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'worktree-id.json'), 'utf8'),
    ).sourceWorktreeId as string;

    writeJsonAtomicSync('approval', path.join(changeDir, 'approval.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      approvedAt: new Date().toISOString(),
      actorLabel: 'Tester',
    } satisfies ApprovalRecord);

    return { repo, msGitDir, changeDir, revision, sourceWorktreeId };
  }

  it('recovers interrupted first claim (A23), handoff claim with checkout_stopped writer (A20, A62), and takeover (A32)', async () => {
    const { repo, msGitDir, changeDir, revision, sourceWorktreeId } =
      await setupApprovedChange();

    // 1. A23: Interrupted first claim at marker_published
    const txFirst = '11111111-1111-4111-8111-000000000023';
    const grant1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    writeJsonAtomicSync('progress', path.join(changeDir, 'progress.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision,
      implementationStarted: {
        firstGrantId: grant1,
        sourceWorktreeId,
        firstRevision: revision,
        firstGeneration: 1,
        startedAt: new Date().toISOString(),
      },
      tasks: {},
    } satisfies ProgressRecord);

    const firstJournal: TransactionJournalRecord = {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txFirst,
      operation: 'claim',
      claimKind: 'first',
      changeId: 'repeat-init',
      revision,
      phase: 'marker_published',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: null,
      expectedPriorGeneration: 0,
      expectedGeneration: 1,
      grantId: grant1,
      receiverHost: 'copilot',
      receiverSessionId: senderSession,
      entries: [],
    };
    writeTransactionJournal(msGitDir, path.join(repo, '.missionspec'), firstJournal);

    const resFirst = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txFirst,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resFirst.phase).toBe('completed');
    expect(resFirst.generation).toBe(1);
    expect(fs.existsSync(path.join(msGitDir, 'grants', '1.json'))).toBe(true);

    // Replay of txFirst is idempotent
    const resFirstReplay = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txFirst,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resFirstReplay.idempotentReplay).toBe(true);

    // 2. A20 + A62: Interrupted handoff claim at writer_published where published writer transitioned to checkout_stopped
    const cpId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const txHandoff = '11111111-1111-4111-8111-000000000020';
    const grant2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    writeJsonAtomicSync('handoffs', path.join(msGitDir, 'handoffs.json'), {
      schemaVersion: 1,
      sourceWorktreeId,
      entries: {
        'repeat-init': {
          checkpointId: cpId,
          revision,
          writerGeneration: 1,
          savedHead: null,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
          requiresReapproval: false,
          protectedPaths: [],
          taskPaths: [],
        },
      },
    } satisfies HandoffsFile);

    // Writer was published at generation 2 and then stopped on refs/heads/other (A62)
    const stoppedWriter: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 2,
      owner: {
        changeId: 'repeat-init',
        sessionId: receiverSession,
        host: 'codex',
        revision,
        sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
        editState: 'checkout_stopped',
        firstObservedCheckout: { kind: 'branch', ref: 'refs/heads/other' },
        acquiredAt: new Date().toISOString(),
      },
    };
    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), stoppedWriter);
    writeJsonAtomicSync(
      'writer',
      path.join(repo, '.missionspec/.runtime/writer.json'),
      stoppedWriter,
    );

    const handoffJournal: TransactionJournalRecord = {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txHandoff,
      operation: 'claim',
      claimKind: 'handoff',
      changeId: 'repeat-init',
      revision,
      phase: 'writer_published',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: null,
      expectedPriorGeneration: 1,
      expectedGeneration: 2,
      grantId: grant2,
      receiverHost: 'codex',
      receiverSessionId: receiverSession,
      sourceCheckpointId: cpId,
      entries: [],
    };
    writeTransactionJournal(msGitDir, path.join(repo, '.missionspec'), handoffJournal);

    const resHandoff = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txHandoff,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resHandoff.phase).toBe('completed');
    expect(resHandoff.generation).toBe(2);

    // Verify checkout_stopped state was preserved on the writer and handoff entry was consumed
    const writerAfterHandoff = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'writer.json'), 'utf8'),
    ) as WriterRecord;
    expect(writerAfterHandoff.owner?.editState).toBe('checkout_stopped');
    expect(writerAfterHandoff.owner?.firstObservedCheckout).toEqual({
      kind: 'branch',
      ref: 'refs/heads/other',
    });
    const handoffsAfter = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'handoffs.json'), 'utf8'),
    ) as HandoffsFile;
    expect(handoffsAfter.entries['repeat-init']).toBeUndefined();

    // 3. A32: Interrupted takeover recovery with verified shutdownProofId
    const proofId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    writeShutdownProof(msGitDir, {
      schemaVersion: 1,
      shutdownProofId: proofId,
      supervisorId: 'test-supervisor',
      host: 'codex',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      changeId: 'repeat-init',
      revision,
      grantId: grant2,
      sessionId: receiverSession,
      generation: 2,
      admissionClosed: true,
      operations: [],
      verifiedAt: new Date().toISOString(),
    });

    const txTakeover = '11111111-1111-4111-8111-000000000032';
    const grant3 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const takeoverJournal: TransactionJournalRecord = {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txTakeover,
      operation: 'claim',
      claimKind: 'takeover',
      changeId: 'repeat-init',
      revision,
      phase: 'prepared',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: stoppedWriter.owner,
      expectedPriorGeneration: 2,
      expectedGeneration: 3,
      previousGrantId: grant2,
      grantId: grant3,
      shutdownProofId: proofId,
      receiverHost: 'claude',
      receiverSessionId: senderSession,
      entries: [],
    };
    writeTransactionJournal(msGitDir, path.join(repo, '.missionspec'), takeoverJournal);

    const resTakeover = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txTakeover,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resTakeover.phase).toBe('completed');
    expect(resTakeover.generation).toBe(3);
    const grant3Rec = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'grants', '3.json'), 'utf8'),
    ) as GrantReceiptRecord;
    expect(grant3Rec.claimKind).toBe('takeover');
    expect(grant3Rec.grantId).toBe(grant3);
  });

  it('recovers Pause from prepared payload (A28) and supports multi-step Git-edit decisions C -> D -> E (A50, A53)', async () => {
    const { repo, msGitDir, changeDir, revision, sourceWorktreeId } =
      await setupApprovedChange();

    // Commit .missionspec baseline so application tree is isolated
    execFileSync('git', ['add', '.missionspec'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'commit change records'], { cwd: repo });

    // Create staged edit on notes.txt and untracked file
    fs.writeFileSync(
      path.join(repo, 'notes.txt'),
      'line1-edited\nline2\nline3\nline4\nline5\n',
      'utf8',
    );
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'hello\n', 'utf8');

    const snapC = await captureTwoLayerGitSnapshot(repo);
    const cpCId = 'cccccccc-0000-4000-8000-000000000001';
    const checkpointC: ImplementCheckpointRecord = {
      schemaVersion: 1,
      kind: 'implement',
      checkpointId: cpCId,
      changeId: 'repeat-init',
      revision,
      observedDraftDigest: revision,
      requiresReapproval: false,
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      writerGeneration: 1,
      taskCursor: taskId,
      headSha: snapC.headSha,
      indexLayer: snapC.indexLayer,
      workingLayer: snapC.workingLayer,
      nextAction: 'Finish task 1',
      createdAt: new Date().toISOString(),
    };
    const rawC = `${JSON.stringify(checkpointC, null, 2)}\n`;
    const base64C = Buffer.from(rawC, 'utf8').toString('base64');
    const shaC = sha256Hex(Buffer.from(rawC, 'utf8'));

    const receiptId = '77777777-0000-4000-8000-000000000001';
    writeShutdownReceipt(msGitDir, {
      schemaVersion: 1,
      shutdownReceiptId: receiptId,
      host: 'copilot',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      changeId: 'repeat-init',
      revision,
      sessionId: senderSession,
      generation: 1,
      operations: [],
      issuedAt: new Date().toISOString(),
    });

    const activeOwner: WriterRecord['owner'] = {
      changeId: 'repeat-init',
      sessionId: senderSession,
      host: 'copilot',
      revision,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      editState: 'active',
      acquiredAt: new Date().toISOString(),
    };
    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 1,
      owner: activeOwner,
    });
    writeJsonAtomicSync('writer', path.join(repo, '.missionspec/.runtime/writer.json'), {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 1,
      owner: activeOwner,
    });

    const txPause = '11111111-1111-4111-8111-000000000050';
    const pauseJournal: TransactionJournalRecord = {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txPause,
      operation: 'pause',
      pauseKind: 'sender',
      changeId: 'repeat-init',
      revision,
      phase: 'prepared',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: activeOwner,
      expectedGeneration: 1,
      sourceCheckpointId: cpCId,
      targetCheckpointId: cpCId,
      checkpointPayloadBase64: base64C,
      checkpointSha256: shaC,
      observedDraftDigest: revision,
      requiresReapproval: false,
      shutdownReceiptId: receiptId,
      entries: [],
    };
    writeTransactionJournal(msGitDir, path.join(repo, '.missionspec'), pauseJournal);

    // Stage a second edit on notes.txt while Pause is interrupted (A50)
    fs.writeFileSync(
      path.join(repo, 'notes.txt'),
      'line1-edited\nline2-edited\nline3\nline4\nline5\n',
      'utf8',
    );
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });

    // Plain recover without --accept-git-edits must be refused (exit 4)
    await expect(
      executeRecover({
        cwd: repo,
        changeId: 'repeat-init',
        transactionId: txPause,
        acceptGitEdits: false,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
      exitCode: 4,
    });

    // Confirm first Git edit (D, decisionNumber=1), then crash after D is published (A53)!
    faultInjector.armCrash('recover_pause_after_successor_published');
    await expect(
      executeRecover({
        cwd: repo,
        changeId: 'repeat-init',
        transactionId: txPause,
        acceptGitEdits: true,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toBeInstanceOf(SimulatedCrashError);

    // Stage a third edit on notes.txt after D was confirmed and before transaction completed (A53)!
    fs.writeFileSync(
      path.join(repo, 'notes.txt'),
      'line1-edited\nline2-edited\nline3-edited\nline4\nline5\n',
      'utf8',
    );
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });

    // Plain recover without --accept-git-edits must again be refused because D's Git digest drifted!
    await expect(
      executeRecover({
        cwd: repo,
        changeId: 'repeat-init',
        transactionId: txPause,
        acceptGitEdits: false,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
      }),
    ).rejects.toMatchObject({
      code: 'RECOVERY_REQUIRED',
      exitCode: 4,
    });

    // Confirm second Git edit (E, decisionNumber=2) and complete Pause recovery!
    const resE = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txPause,
      acceptGitEdits: true,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resE.phase).toBe('completed');
    expect(resE.decisionNumber).toBe(2);
    expect(resE.sourceCheckpointId).toBe(cpCId);
    expect(resE.targetCheckpointId).toBeDefined();

    // Verify C and D are preserved in history/<revision>/checkpoints/ and E is the active checkpoint.json
    const histCheckpointsDir = path.join(changeDir, 'history', revision, 'checkpoints');
    expect(fs.existsSync(path.join(histCheckpointsDir, `${cpCId}.json`))).toBe(true);
    const activeCp = JSON.parse(
      fs.readFileSync(path.join(changeDir, 'checkpoint.json'), 'utf8'),
    ) as ImplementCheckpointRecord;
    expect(activeCp.checkpointId).toBe(resE.targetCheckpointId);
    expect(activeCp.parentCheckpointId).toBeDefined();
    expect(activeCp.parentCheckpointId).not.toBe(cpCId);
    expect(
      fs.existsSync(path.join(histCheckpointsDir, `${activeCp.parentCheckpointId}.json`)),
    ).toBe(true);

    // Writer is now free at generation 1
    const writerAfter = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'writer.json'), 'utf8'),
    ) as WriterRecord;
    expect(writerAfter.owner).toBeNull();
    expect(writerAfter.generation).toBe(1);
  });

  it('recovers interrupted reapproval with Git edits (A21, A60) and interrupted reconcile with Git edits (A33, A56)', async () => {
    const { repo, msGitDir, revision, sourceWorktreeId } =
      await setupApprovedChange();

    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 1,
      owner: null,
    });
    writeJsonAtomicSync('writer', path.join(repo, '.missionspec/.runtime/writer.json'), {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 1,
      owner: null,
    });

    execFileSync('git', ['add', '.missionspec'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'commit baseline'], { cwd: repo });

    const snap0 = await captureTwoLayerGitSnapshot(repo);
    const cpDId = 'dddddddd-0000-4000-8000-000000000001';
    const cpD: ImplementCheckpointRecord = {
      schemaVersion: 1,
      kind: 'implement',
      checkpointId: cpDId,
      changeId: 'repeat-init',
      revision,
      observedDraftDigest: revision,
      requiresReapproval: false,
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      writerGeneration: 1,
      taskCursor: taskId,
      headSha: snap0.headSha,
      indexLayer: snap0.indexLayer,
      workingLayer: snap0.workingLayer,
      createdAt: new Date().toISOString(),
    };
    const rawD = `${JSON.stringify(cpD, null, 2)}\n`;

    // 1. A21 + A60: Interrupted reapproval recovery with staged Git edit
    const txReapp = '11111111-1111-4111-8111-000000000060';
    writeTransactionJournal(msGitDir, path.join(repo, '.missionspec'), {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txReapp,
      operation: 'reapproval',
      fromRevision: 'b'.repeat(64),
      changeId: 'repeat-init',
      revision,
      phase: 'reservation_replaced',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: null,
      expectedGeneration: 1,
      sourceCheckpointId: 'cccccccc-0000-4000-8000-000000000099',
      targetCheckpointId: cpDId,
      checkpointPayloadBase64: Buffer.from(rawD, 'utf8').toString('base64'),
      checkpointSha256: sha256Hex(Buffer.from(rawD, 'utf8')),
      entries: [],
    });

    // Stage an edit to notes.txt during interrupted reapproval (A60)
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'reapproval-staged\n', 'utf8');
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });

    const resReapp = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txReapp,
      acceptGitEdits: true,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resReapp.phase).toBe('completed');
    expect(resReapp.decisionNumber).toBe(1);

    // 2. A33 + A56: Interrupted checkpoint reconciliation with staged Git edit
    const currentHandoffs = JSON.parse(
      fs.readFileSync(path.join(msGitDir, 'handoffs.json'), 'utf8'),
    ) as HandoffsFile;
    const currentCpId = currentHandoffs.entries['repeat-init']!.checkpointId;
    const snap1 = await captureTwoLayerGitSnapshot(repo);
    const cpReconcileTargetId = 'eeeeeeee-0000-4000-8000-000000000002';
    const cpReconcileTarget: ImplementCheckpointRecord = {
      ...cpD,
      checkpointId: cpReconcileTargetId,
      parentCheckpointId: currentCpId,
      headSha: snap1.headSha,
      indexLayer: snap1.indexLayer,
      workingLayer: snap1.workingLayer,
    };
    const rawRecTarget = `${JSON.stringify(cpReconcileTarget, null, 2)}\n`;

    const txReconcile = '11111111-1111-4111-8111-000000000056';
    writeTransactionJournal(msGitDir, path.join(repo, '.missionspec'), {
      schemaVersion: 1,
      transactionFormatVersion: 1,
      transactionId: txReconcile,
      operation: 'reconcile',
      changeId: 'repeat-init',
      revision,
      phase: 'checkpoint_published',
      sourceWorktreeId,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      expectedOwner: null,
      expectedGeneration: 1,
      sourceCheckpointId: currentCpId,
      targetCheckpointId: cpReconcileTargetId,
      checkpointPayloadBase64: Buffer.from(rawRecTarget, 'utf8').toString('base64'),
      checkpointSha256: sha256Hex(Buffer.from(rawRecTarget, 'utf8')),
      entries: [],
    });

    // Stage one more edit during interrupted reconciliation (A56)
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'reconcile-staged-more\n', 'utf8');
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });

    const resReconcile = await executeRecover({
      cwd: repo,
      changeId: 'repeat-init',
      transactionId: txReconcile,
      acceptGitEdits: true,
      prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
    });
    expect(resReconcile.phase).toBe('completed');
    expect(resReconcile.decisionNumber).toBe(1);
    expect(resReconcile.targetCheckpointId).not.toBe(cpReconcileTargetId);
  });

  it('enforces desktop adapter challenge (A22), write admission & checkout stop (A27, A55, A58, A63), and independent shutdown proof (A19, A31, A38)', async () => {
    const { repo, msGitDir, revision, sourceWorktreeId } = await setupApprovedChange();
    execFileSync('git', ['add', '.missionspec'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'commit change'], { cwd: repo });
    execFileSync('git', ['branch', 'branch-b'], { cwd: repo });

    // 1. A22: Untrusted adapter fails challenge with ADAPTER_NOT_READY (exit 4)
    await configureAdapterSupervisor(repo, {
      host: 'copilot',
      sessionId: senderSession,
      active: true,
      trusted: false,
    });
    await expect(
      executeAdapterChallenge({
        cwd: repo,
        host: 'copilot',
        sessionId: senderSession,
      }),
    ).rejects.toMatchObject({
      code: 'ADAPTER_NOT_READY',
      exitCode: 4,
    });

    // Trust adapter and run challenge -> returns adapterInstanceId
    await configureAdapterSupervisor(repo, {
      host: 'copilot',
      sessionId: senderSession,
      active: true,
      trusted: true,
    });
    const challengeRes = await executeAdapterChallenge({
      cwd: repo,
      host: 'copilot',
      sessionId: senderSession,
    });
    expect(challengeRes.denialVerified).toBe(true);
    const instanceId = challengeRes.adapterInstanceId;

    // Install active writer at generation 1 bound to main and instanceId
    const writer1: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId,
      generation: 1,
      owner: {
        changeId: 'repeat-init',
        sessionId: senderSession,
        host: 'copilot',
        revision,
        sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
        editState: 'active',
        acquiredAt: new Date().toISOString(),
        adapterInstanceId: instanceId,
      },
    };
    writeJsonAtomicSync('writer', path.join(msGitDir, 'writer.json'), writer1);
    writeJsonAtomicSync('writer', path.join(repo, '.missionspec/.runtime/writer.json'), writer1);

    // Write admission succeeds on main
    const allowRes = await executeAdapterVerifyWrite({
      cwd: repo,
      sessionId: senderSession,
      generation: 1,
      instanceId,
      targetPath: 'notes.txt',
    });
    expect(allowRes.allowed).toBe(true);

    // 2. A55 + A63: Switch externally to branch-b, crash after closing admission before flushing writer.json
    execFileSync('git', ['switch', 'branch-b'], { cwd: repo });
    faultInjector.armCrash('adapter_after_close_before_stop_flush');
    await expect(
      executeAdapterVerifyWrite({
        cwd: repo,
        sessionId: senderSession,
        generation: 1,
        instanceId,
        targetPath: 'notes.txt',
      }),
    ).rejects.toBeInstanceOf(SimulatedCrashError);

    // Return to main: even though writer.json on disk still says editState='active', supervisor closed admission (A63) so verify-write refuses with WRITER_CHECKOUT_STOPPED!
    execFileSync('git', ['switch', 'main'], { cwd: repo });
    await expect(
      executeAdapterVerifyWrite({
        cwd: repo,
        sessionId: senderSession,
        generation: 1,
        instanceId,
        targetPath: 'notes.txt',
      }),
    ).rejects.toMatchObject({
      code: 'WRITER_CHECKOUT_STOPPED',
      exitCode: 4,
    });

    // Now record-stop flushes checkout_stopped to writer.json (A58)
    const stopRes = await executeAdapterRecordStop({
      cwd: repo,
      reason: 'checkout_switch',
      sessionId: senderSession,
      generation: 1,
    });
    expect(stopRes.editState).toBe('checkout_stopped');

    // 3. A31 / A38: While a tracked child operation is running, shutdown-proof refuses with WRITER_SHUTDOWN_UNCONFIRMED (exit 4)
    await configureAdapterSupervisor(repo, {
      host: 'copilot',
      sessionId: senderSession,
      activeInstanceId: instanceId,
      outstandingOperations: [
        {
          operationId: 'op-shell-1',
          kind: 'shell_child',
          state: 'running',
          startedAt: new Date().toISOString(),
        },
      ],
    });
    await expect(
      executeAdapterShutdownProof({
        cwd: repo,
        generation: 1,
        changeId: 'repeat-init',
      }),
    ).rejects.toMatchObject({
      code: 'WRITER_SHUTDOWN_UNCONFIRMED',
      exitCode: 4,
    });

    // Drain child operation -> shutdown-proof succeeds and issues shutdownProofId
    await executeAdapterRecordStop({
      cwd: repo,
      reason: 'drain',
      sessionId: senderSession,
      generation: 1,
    });
    const proof = await executeAdapterShutdownProof({
      cwd: repo,
      generation: 1,
      changeId: 'repeat-init',
    });
    expect(proof.admissionClosed).toBe(true);
    expect(proof.shutdownProofId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('verifies synthetic and tampered six-client qualification bundles (P4-T5)', () => {
    const validBundle = createSyntheticQualificationBundle();
    const resPass = verifyQualificationBundle(validBundle, { allowSynthetic: true });
    expect(resPass.valid).toBe(true);
    expect(resPass.errors).toEqual([]);

    // Tamper with H6 reopenedSenderWrites and E2E-2 count-notes hash -> verifier catches both
    const tampered = structuredClone(validBundle);
    tampered.directedHandoffs.H6.reopenedSenderWrites = 1;
    tampered.journeys.e2e2ExistingRepo['copilot-app'].countNotesFinalHash = 'f'.repeat(64);
    const resFail = verifyQualificationBundle(tampered, { allowSynthetic: true });
    expect(resFail.valid).toBe(false);
    expect(resFail.errors.length).toBeGreaterThanOrEqual(2);
    for (const value of [[validBundle.reapprovalAndArchiveRecovery.reapprovedRevision], { value: validBundle.reapprovalAndArchiveRecovery.reapprovedRevision }, validBundle.reapprovalAndArchiveRecovery.reapprovedRevision]) {
      const bad = structuredClone(validBundle);
      bad.reapprovalAndArchiveRecovery.initialRevision = value;
      expect(verifyQualificationBundle(bad, { allowSynthetic: true }).errors).toContain('Invalid reapprovalAndArchiveRecovery.');
    }
    const badId = structuredClone(validBundle);
    badId.sourceWorktreeId = 'not-a-uuid';
    expect(verifyQualificationBundle(badId, { allowSynthetic: true }).errors).toContain('Missing or invalid production qualification context (sourceWorktreeId, sourceCheckout, headOid, packageJsonSha256).');
    const detached = structuredClone(validBundle);
    detached.sourceCheckout = { kind: 'detached', oid: 'f'.repeat(40) };
    expect(verifyQualificationBundle(detached, { allowSynthetic: true }).errors).toContain('Missing or invalid production qualification context (sourceWorktreeId, sourceCheckout, headOid, packageJsonSha256).');
    detached.sourceCheckout.oid = detached.headOid;
    expect(verifyQualificationBundle(detached, { allowSynthetic: true }).valid).toBe(true);
  });
});
