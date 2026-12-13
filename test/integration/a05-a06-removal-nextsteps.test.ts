import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerApproveCommand } from '../../src/cli/commands/approve.js';
import { registerTaskCommand } from '../../src/cli/commands/task.js';
import type { CliContext } from '../../src/cli/dispatcher.js';
import type { InteractivePromptPort } from '../../src/cli/terminal.js';
import { computeChangeDigests, computeRequirementDigest } from '../../src/core/digest.js';
import { faultInjector, SimulatedCrashError } from '../../src/core/fault-injection.js';
import { resolveHeadSha } from '../../src/core/git-observer.js';
import { readJsonSync, writeJsonAtomicSync, writeTextAtomicSync } from '../../src/core/record-store.js';
import { resolveWorkspace } from '../../src/core/root-resolver.js';
import type {
  ApprovalRecord,
  CanonicalRequirement,
  HandoffsFile,
  ImplementCheckpointRecord,
  ProgressRecord,
  WriterRecord,
} from '../../src/core/types.js';
import { FakePromptAdapter, runCli } from '../../src/index.js';

const tempDirs: string[] = [];

function makeInitializedRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-p2-integration-'));
  tempDirs.push(dir);
  const real = fs.realpathSync.native(dir);
  execFileSync('git', ['init', '-b', 'main'], { cwd: real });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: real });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: real });
  writeTextAtomicSync(path.join(real, 'README.md'), '# Test Repo\n');
  execFileSync('git', ['add', 'README.md'], { cwd: real });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: real });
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

function registerPhase2Commands(program: import('commander').Command, getContext: () => CliContext) {
  registerApproveCommand(program, getContext);
  registerTaskCommand(program, getContext);
}

afterEach(() => {
  faultInjector.clearAll();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Phase 2 Integration: approve, task transitions, A5 criterion removal, A16 & A39/A45 reapproval', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critA = 'AC-11111111-1111-4111-8111-111111111111';
  const critB = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
  const task1 = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
  const task2 = 'T-77777777-7777-4777-8777-777777777777';
  const sessionUuid = '550e8400-e29b-41d4-a716-446655440000';

  async function seedValidChange(repo: string) {
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    const canonicalReq: CanonicalRequirement = {
      id: reqId,
      title: 'Installer preservation',
      statement: 'Repeating init preserves edited skills.',
      criteria: [
        { id: critA, description: 'Criterion A', evidenceMode: 'runnable' },
        { id: critB, description: 'Criterion B', evidenceMode: 'none' },
      ],
    };
    const expectedDigest = computeRequirementDigest(canonicalReq);
    writeJsonAtomicSync('canonical-spec', path.join(repo, '.missionspec/specs/installer.json'), {
      schemaVersion: 1,
      capability: 'installer',
      requirements: [canonicalReq],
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
          op: 'replace',
          capability: 'installer',
          requirementId: reqId,
          expectedDigest,
          removedCriteria: [
            {
              criterionId: critB,
              reason: 'Deprecated text-only warning criterion is retired.',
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
    });

    writeJsonAtomicSync('tasks', path.join(changeDir, 'tasks.json'), {
      schemaVersion: 1,
      tasks: [
        {
          id: task1,
          title: 'First task',
          criteria: [critA],
          dependsOn: [],
        },
        {
          id: task2,
          title: 'Second dependent task',
          criteria: [],
          dependsOn: [task1],
          infrastructureReason: 'Follow-up verification step',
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
    });

    const rev = computeChangeDigests(changeDir).revision!;
    return { changeDir, expectedDigest, rev };
  }

  it('requires interactive TTY for approve, rejects A5 undeclared criterion removal, rejects mid-prompt file drift, and snapshots plan into history/<revision>/plan/', async () => {
    const repo = makeInitializedRepo();
    const { changeDir, expectedDigest, rev } = await seedValidChange(repo);

    // 1. Non-interactive TTY must fail with NON_INTERACTIVE_CONFIRMATION_REQUIRED (exit 2)
    const ioNonTty = createBufferStreams();
    const codeNonTty = await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', rev, '--json'],
      {
        cwd: repo,
        streams: ioNonTty.streams,
        prompt: new FakePromptAdapter({ interactive: false }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeNonTty).toBe(2);
    expect(JSON.parse(ioNonTty.getStdout()).errors[0]?.code).toBe(
      'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
    );

    // 2. A5 undeclared criterion removal must be rejected by approve with CRITERION_REMOVAL_UNDECLARED (exit 1)
    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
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
    });
    const undeclaredRev = computeChangeDigests(changeDir).revision!;
    const ioUndeclared = createBufferStreams();
    const codeUndeclared = await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', undeclaredRev, '--json'],
      {
        cwd: repo,
        streams: ioUndeclared.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeUndeclared).toBe(1);
    expect(JSON.parse(ioUndeclared.getStdout()).errors[0]?.code).toBe(
      'CRITERION_REMOVAL_UNDECLARED',
    );
    expect(fs.existsSync(path.join(changeDir, 'approval.json'))).toBe(false);

    // Restore valid requirements with declared removedCriteria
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
              reason: 'Deprecated text-only warning criterion is retired.',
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
    });

    // 3. Mid-prompt file edit race: mutate proposal.md while prompt.confirm is open -> REVISION_MISMATCH (exit 3) and zero approval.json written
    const originalProposal = fs.readFileSync(path.join(changeDir, 'proposal.md'), 'utf8');
    const racingPrompt: InteractivePromptPort = {
      isInteractiveTTY: () => true,
      confirm: async () => {
        writeTextAtomicSync(
          path.join(changeDir, 'proposal.md'),
          `${originalProposal}\nConcurrent edit during prompt!\n`,
        );
        return true;
      },
      selectHosts: async () => ['copilot'],
    };

    const ioRace = createBufferStreams();
    const codeRace = await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', rev, '--json'],
      {
        cwd: repo,
        streams: ioRace.streams,
        prompt: racingPrompt,
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeRace).toBe(3);
    expect(JSON.parse(ioRace.getStdout()).errors[0]?.code).toBe('REVISION_MISMATCH');
    expect(fs.existsSync(path.join(changeDir, 'approval.json'))).toBe(false);

    // Restore proposal.md and approve cleanly
    writeTextAtomicSync(path.join(changeDir, 'proposal.md'), originalProposal);
    const ioApprove = createBufferStreams();
    const codeApprove = await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', rev, '--json'],
      {
        cwd: repo,
        streams: ioApprove.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeApprove).toBe(0);
    const approveData = JSON.parse(ioApprove.getStdout()).data;
    expect(approveData.changeId).toBe('repeat-init');
    expect(approveData.revision).toBe(rev);
    expect(approveData.actorLabel).toBe('Tester');

    // Verify history/<revision>/plan/ snapshot files
    const planSnapDir = path.join(changeDir, 'history', rev, 'plan');
    expect(fs.existsSync(path.join(planSnapDir, 'change.json'))).toBe(true);
    expect(fs.existsSync(path.join(planSnapDir, 'proposal.md'))).toBe(true);
    expect(fs.existsSync(path.join(planSnapDir, 'requirements.json'))).toBe(true);
    expect(fs.existsSync(path.join(planSnapDir, 'tasks.json'))).toBe(true);
  });

  it('enforces task state transitions (start, done, block, unblock), dependency ordering, idempotent retries, writer fencing, and GF3 digest stability', async () => {
    const repo = makeInitializedRepo();
    const { changeDir, rev } = await seedValidChange(repo);

    await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', rev, '--json'],
      {
        cwd: repo,
        streams: createBufferStreams().streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );

    // Attempting task transition without active writer fails with WRITER_STALE (exit 4)
    const ioStale = createBufferStreams();
    const codeStale = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'start',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioStale.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeStale).toBe(4);
    expect(JSON.parse(ioStale.getStdout()).errors[0]?.code).toBe('WRITER_STALE');

    // Install active writer at generation 1
    const ws = await resolveWorkspace(repo);
    const writerRec: WriterRecord = {
      schemaVersion: 1,
      sourceWorktreeId: ws.sourceWorktreeId!,
      generation: 1,
      owner: {
        changeId: 'repeat-init',
        sessionId: sessionUuid,
        host: 'copilot',
        revision: rev,
        sourceCheckout: ws.sourceCheckout,
        editState: 'active',
        acquiredAt: new Date().toISOString(),
      },
    };
    writeJsonAtomicSync('writer', path.join(ws.missionSpecGitDir, 'writer.json'), writerRec);
    writeJsonAtomicSync(
      'writer',
      path.join(ws.missionSpecRoot, '.runtime', 'writer.json'),
      writerRec,
    );

    // Starting task2 before task1 is done fails with TASK_BLOCKED (exit 3)
    const ioBlockedDep = createBufferStreams();
    const codeBlockedDep = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task2,
        'start',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioBlockedDep.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeBlockedDep).toBe(3);
    expect(JSON.parse(ioBlockedDep.getStdout()).errors[0]?.code).toBe('TASK_BLOCKED');

    // Start task1 -> state: in_progress, cursor: task1
    const ioStart1 = createBufferStreams();
    const codeStart1 = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'start',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioStart1.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeStart1).toBe(0);
    const start1Data = JSON.parse(ioStart1.getStdout()).data;
    expect(start1Data.state).toBe('in_progress');
    expect(start1Data.taskCursor).toBe(task1);

    // Idempotent retry of start on task1 returns exit 0 with same updatedAt
    const ioRetryStart1 = createBufferStreams();
    const codeRetryStart1 = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'start',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioRetryStart1.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeRetryStart1).toBe(0);
    expect(JSON.parse(ioRetryStart1.getStdout()).data.updatedAt).toBe(start1Data.updatedAt);

    // Block task1 without --note fails with USAGE_ERROR (exit 2)
    const ioBlockNoNote = createBufferStreams();
    const codeBlockNoNote = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'block',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioBlockNoNote.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeBlockNoNote).toBe(2);
    expect(JSON.parse(ioBlockNoNote.getStdout()).errors[0]?.code).toBe('USAGE_ERROR');

    // Block task1 with --note -> state: blocked
    const ioBlock = createBufferStreams();
    const codeBlock = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'block',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--note',
        'Waiting on fixture clarification',
        '--json',
      ],
      { cwd: repo, streams: ioBlock.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeBlock).toBe(0);
    expect(JSON.parse(ioBlock.getStdout()).data.state).toBe('blocked');

    // Unblock task1 with --note -> state: in_progress
    const ioUnblock = createBufferStreams();
    const codeUnblock = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'unblock',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--note',
        'Clarification resolved',
        '--json',
      ],
      { cwd: repo, streams: ioUnblock.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeUnblock).toBe(0);
    expect(JSON.parse(ioUnblock.getStdout()).data.state).toBe('in_progress');

    // Finish task1 -> state: done, cursor advances to task2!
    const ioDone1 = createBufferStreams();
    const codeDone1 = await runCli(
      [
        'node',
        'missionspec',
        'task',
        'repeat-init',
        task1,
        'done',
        '--revision',
        rev,
        '--session',
        sessionUuid,
        '--generation',
        '1',
        '--json',
      ],
      { cwd: repo, streams: ioDone1.streams, registerCommands: registerPhase2Commands },
    );
    expect(codeDone1).toBe(0);
    const done1Data = JSON.parse(ioDone1.getStdout()).data;
    expect(done1Data.state).toBe('done');
    expect(done1Data.taskCursor).toBe(task2);

    // GF3: Verify revision digest is still unchanged after progress.json mutations
    expect(computeChangeDigests(changeDir).revision).toBe(rev);
  });

  it('handles A16 reapproval (R1 -> R2), A21 fault injection, and A39/A45 restored-R1 reapproval with --from-checkpoint', async () => {
    const repo = makeInitializedRepo();
    const { changeDir, expectedDigest, rev: revR1 } = await seedValidChange(repo);

    // Approve R1
    await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', revR1, '--json'],
      {
        cwd: repo,
        streams: createBufferStreams().streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );

    const ws = await resolveWorkspace(repo);
    const headSha = await resolveHeadSha(ws.worktreeRoot);
    const cpId1 = '00000000-0000-4000-8000-000000000101';

    // Seed started progress and paused restricted checkpoint C1 (simulating A35/A46 pause after plan drift)
    const startedProgress: ProgressRecord = {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision: revR1,
      implementationStarted: {
        firstGrantId: '00000000-0000-4000-8000-000000000099',
        sourceWorktreeId: ws.sourceWorktreeId!,
        firstRevision: revR1,
        firstGeneration: 1,
        startedAt: '2026-01-15T00:05:00.000Z',
      },
      tasks: {
        [task1]: {
          state: 'done',
          updatedAt: '2026-01-15T00:06:00.000Z',
        },
      },
    };
    writeJsonAtomicSync('progress', path.join(changeDir, 'progress.json'), startedProgress);

    const checkpoint1: ImplementCheckpointRecord = {
      schemaVersion: 1,
      kind: 'implement',
      checkpointId: cpId1,
      changeId: 'repeat-init',
      revision: revR1,
      observedDraftDigest: 'b'.repeat(64),
      requiresReapproval: true,
      sourceWorktreeId: ws.sourceWorktreeId!,
      sourceCheckout: ws.sourceCheckout,
      writerGeneration: 1,
      taskCursor: task2,
      headSha,
      indexLayer: {
        'README.md': {
          present: true,
          entries: [{ stage: 0, mode: '100644', oid: 'a'.repeat(40) }],
        },
      },
      workingLayer: {
        'README.md': {
          kind: 'regular',
          mode: '100644',
          sha256: 'c'.repeat(64),
        },
      },
      createdAt: '2026-01-15T00:07:00.000Z',
    };
    writeJsonAtomicSync('checkpoint', path.join(changeDir, 'checkpoint.json'), checkpoint1);

    const handoffs1: HandoffsFile = {
      schemaVersion: 1,
      sourceWorktreeId: ws.sourceWorktreeId!,
      entries: {
        'repeat-init': {
          checkpointId: cpId1,
          revision: revR1,
          writerGeneration: 1,
          savedHead: headSha,
          sourceCheckout: ws.sourceCheckout,
          requiresReapproval: true,
          protectedPaths: ['README.md'],
          taskPaths: ['README.md'],
        },
      },
    };
    writeJsonAtomicSync('handoffs', path.join(ws.missionSpecGitDir, 'handoffs.json'), handoffs1);

    // A45: Even with R1 plan bytes restored, status reports canImplement=false, canArchive=false, and review_and_approve
    const ioStatusRestricted = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatusRestricted.streams,
    });
    const statusRestricted = JSON.parse(ioStatusRestricted.getStdout()).data;
    expect(statusRestricted.readiness.canImplement).toBe(false);
    expect(statusRestricted.readiness.canArchive).toBe(false);
    expect(statusRestricted.nextSteps[0]?.action).toBe('review_and_approve');

    // A39: Bare approve without --from-checkpoint on restored R1 must be rejected and keep C1 restricted
    const ioBareApprove = createBufferStreams();
    const codeBareApprove = await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', revR1, '--json'],
      {
        cwd: repo,
        streams: ioBareApprove.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeBareApprove).toBe(3);
    expect(JSON.parse(ioBareApprove.getStdout()).errors[0]?.code).toBe('APPROVAL_REQUIRED');

    // A39: Approve with --from-checkpoint <C1> succeeds, records history/<R1>/reapprovals/<C1>.json, preserves R1 task progress, and clears requiresReapproval
    const ioA39 = createBufferStreams();
    const codeA39 = await runCli(
      [
        'node',
        'missionspec',
        'approve',
        'repeat-init',
        '--revision',
        revR1,
        '--from-checkpoint',
        cpId1,
        '--json',
      ],
      {
        cwd: repo,
        streams: ioA39.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeA39).toBe(0);
    const a39Data = JSON.parse(ioA39.getStdout()).data;
    expect(a39Data.reapprovalKind).toBe('restored_revision');
    expect(a39Data.sourceCheckpointId).toBe(cpId1);
    expect(a39Data.targetCheckpointId).toBeTruthy();

    const reapprovalRecord = readJsonSync<ApprovalRecord>(
      'approval',
      path.join(changeDir, 'history', revR1, 'reapprovals', `${cpId1}.json`),
    );
    expect(reapprovalRecord.reapprovalKind).toBe('restored_revision');
    expect(reapprovalRecord.targetCheckpointId).toBe(a39Data.targetCheckpointId);

    const cpAfterA39 = readJsonSync<ImplementCheckpointRecord>(
      'checkpoint',
      path.join(changeDir, 'checkpoint.json'),
    );
    expect(cpAfterA39.checkpointId).toBe(a39Data.targetCheckpointId);
    expect(cpAfterA39.parentCheckpointId).toBe(cpId1);
    expect(cpAfterA39.requiresReapproval).toBe(false);
    expect(cpAfterA39.taskCursor).toBe(task2); // Preserved R1 progress!

    // Replay A39 with same --from-checkpoint <C1> -> idempotent return of same targetCheckpointId
    const ioA39Replay = createBufferStreams();
    const codeA39Replay = await runCli(
      [
        'node',
        'missionspec',
        'approve',
        'repeat-init',
        '--revision',
        revR1,
        '--from-checkpoint',
        cpId1,
        '--json',
      ],
      {
        cwd: repo,
        streams: ioA39Replay.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeA39Replay).toBe(0);
    expect(JSON.parse(ioA39Replay.getStdout()).data.targetCheckpointId).toBe(
      a39Data.targetCheckpointId,
    );

    // Now test A16 (revise plan R1 -> R2 while paused): preserves implementationStarted, resets tasks to {}, archives R1 approval/progress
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
              reason: 'Deprecated text-only warning criterion is retired.',
            },
          ],
          requirement: {
            id: reqId,
            title: 'Installer preservation',
            statement: 'Repeating init preserves edited skills and logs summary.',
            criteria: [
              {
                id: critA,
                description: 'Criterion A revised for R2',
                evidenceMode: 'runnable',
                checkIds: ['repeat-init'],
              },
            ],
          },
        },
      ],
    });
    const revR2 = computeChangeDigests(changeDir).revision!;
    expect(revR2).not.toBe(revR1);

    const ioA16 = createBufferStreams();
    const codeA16 = await runCli(
      ['node', 'missionspec', 'approve', 'repeat-init', '--revision', revR2, '--json'],
      {
        cwd: repo,
        streams: ioA16.streams,
        prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        registerCommands: registerPhase2Commands,
      },
    );
    expect(codeA16).toBe(0);
    const a16Data = JSON.parse(ioA16.getStdout()).data;
    expect(a16Data.fromRevision).toBe(revR1);
    expect(a16Data.revision).toBe(revR2);

    // R1 approval and progress preserved in history/<R1>/
    expect(fs.existsSync(path.join(changeDir, 'history', revR1, 'approval.json'))).toBe(true);
    expect(fs.existsSync(path.join(changeDir, 'history', revR1, 'progress.json'))).toBe(true);

    // R2 progress preserves implementationStarted and resets tasks to {}
    const progAfterA16 = readJsonSync<ProgressRecord>(
      'progress',
      path.join(changeDir, 'progress.json'),
    );
    expect(progAfterA16.revision).toBe(revR2);
    expect(progAfterA16.implementationStarted).toEqual(startedProgress.implementationStarted);
    expect(progAfterA16.tasks).toEqual({});

    const cpAfterA16 = readJsonSync<ImplementCheckpointRecord>(
      'checkpoint',
      path.join(changeDir, 'checkpoint.json'),
    );
    expect(cpAfterA16.revision).toBe(revR2);
    expect(cpAfterA16.parentCheckpointId).toBe(a39Data.targetCheckpointId);
    expect(cpAfterA16.taskCursor).toBe(task1); // Reset to first eligible task in R2

    // Test A21 fault injection: arm crash at reapproval_after_reservation_replaced
    writeTextAtomicSync(
      path.join(changeDir, 'proposal.md'),
      '# Repeat init R3\n\n## First Developer Outcome\n\nUpdated for R3.\n',
    );
    const revR3 = computeChangeDigests(changeDir).revision!;
    faultInjector.armCrash('reapproval_after_reservation_replaced', 1);

    await expect(
      (async () => {
        const { executeApprove } = await import('../../src/core/reapproval.js');
        await executeApprove({
          cwd: repo,
          id: 'repeat-init',
          revision: revR3,
          prompt: new FakePromptAdapter({ interactive: true, confirmResponses: [true] }),
        });
      })(),
    ).rejects.toThrow(SimulatedCrashError);

    // Status after A21 crash must report recovery_required and finish_reapproval_recovery
    const ioStatusA21 = createBufferStreams();
    const codeStatusA21 = await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatusA21.streams,
    });
    expect(codeStatusA21).toBe(0);
    const statusA21 = JSON.parse(ioStatusA21.getStdout()).data;
    expect(statusA21.state).toBe('recovery_required');
    expect(statusA21.recovery?.operation).toBe('reapproval');
    expect(statusA21.recovery?.phase).toBe('reservation_replaced');
    expect(statusA21.nextSteps[0]?.action).toBe('finish_reapproval_recovery');
  });
});
