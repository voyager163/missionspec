import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Command } from 'commander';
import { afterEach, describe, expect, it } from 'vitest';
import { registerCheckpointCommand } from '../../src/cli/commands/checkpoint.js';
import { registerPauseCommand } from '../../src/cli/commands/pause.js';
import { registerResumeCommand } from '../../src/cli/commands/resume.js';
import type { CliContext } from '../../src/cli/dispatcher.js';
import { computeChangeDigests } from '../../src/core/digest.js';
import { faultInjector } from '../../src/core/fault-injection.js';
import {
  captureGitTwoLayerSnapshot,
  compareGitTwoLayerSnapshot,
} from '../../src/core/git-snapshot.js';
import { decodeHandoffRef, encodeHandoffRef } from '../../src/core/handoff-ref.js';
import { listTransactionJournals } from '../../src/core/journal.js';
import { completeInterruptedPauseJournalSync } from '../../src/core/pause-resume.js';
import { completeInterruptedReconcileJournalSync } from '../../src/core/checkpoint-reconcile.js';
import { readJsonSync, writeJsonAtomicSync } from '../../src/core/record-store.js';
import { resolveWorkspace } from '../../src/core/root-resolver.js';
import type {
  ApprovalRecord,
  GrantReceiptRecord,
  ProgressRecord,
  WriterRecord,
} from '../../src/core/types.js';
import { FakePromptAdapter, runCli } from '../../src/index.js';

const tempDirs: string[] = [];

function registerPhase3Commands(program: Command, getContext: () => CliContext): void {
  registerPauseCommand(program, getContext);
  registerResumeCommand(program, getContext);
  registerCheckpointCommand(program, getContext);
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

async function execCli(
  cwd: string,
  args: string[],
  options?: {
    stdin?: string;
    interactive?: boolean;
    confirmResponses?: boolean[];
  },
) {
  const io = createBufferStreams();
  const prompt = new FakePromptAdapter({
    interactive: options?.interactive ?? true,
    confirmResponses: options?.confirmResponses ?? [true],
  });
  const exitCode = await runCli(['node', 'missionspec', ...args, '--json'], {
    cwd,
    streams: io.streams,
    prompt,
    stdin: options?.stdin,
    registerCommands: registerPhase3Commands,
  });
  const raw = io.getStdout().trim();
  const body = raw ? JSON.parse(raw) : null;
  return { exitCode, body, prompt };
}

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-writer-handoff-'));
  tempDirs.push(dir);
  const real = fs.realpathSync.native(dir);
  execFileSync('git', ['init', '-b', 'main'], { cwd: real });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: real });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: real });
  fs.writeFileSync(
    path.join(real, 'notes.txt'),
    [
      'line 1: header',
      'line 2: hunk A original',
      'line 3: separator',
      'line 4: separator',
      'line 5: separator',
      'line 6: hunk B original',
      'line 7: footer',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(real, 'to-delete.txt'), 'delete me\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: real });
  execFileSync('git', ['commit', '-m', 'Initial application baseline'], { cwd: real });
  return real;
}

function seedApprovedChange(
  repoRoot: string,
  changeId: string,
  options?: {
    reqUuid?: string;
    critUuid?: string;
    taskUuid?: string;
    criterionText?: string;
  },
): { revision: string; reqId: string; critId: string; taskId: string } {
  const reqId = options?.reqUuid ?? `R-${crypto.randomUUID()}`;
  const critId = options?.critUuid ?? `AC-${crypto.randomUUID()}`;
  const taskId = options?.taskUuid ?? `T-${crypto.randomUUID()}`;
  const changeDir = path.join(repoRoot, '.missionspec', 'changes', changeId);
  fs.mkdirSync(changeDir, { recursive: true });

  writeJsonAtomicSync('change', path.join(changeDir, 'change.json'), {
    schemaVersion: 1,
    id: changeId,
    title: `Change ${changeId}`,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  fs.writeFileSync(
    path.join(changeDir, 'proposal.md'),
    `# Change ${changeId}\n\n## First Developer Outcome\n\nDeliver ${changeId}.\n`,
    'utf8',
  );
  writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
    schemaVersion: 1,
    edits: [
      {
        op: 'add',
        capability: `cap-${changeId}`,
        requirementId: reqId,
        requirement: {
          id: reqId,
          title: `Requirement for ${changeId}`,
          statement: `The system shall support ${changeId}.`,
          criteria: [
            {
              id: critId,
              description: options?.criterionText ?? `Criterion for ${changeId}`,
              evidenceMode: 'runnable',
              checkIds: ['unit-test'],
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
        title: `Implement ${changeId}`,
        criteria: [critId],
        dependsOn: [],
      },
    ],
    checks: [
      {
        id: 'unit-test',
        runner: 'local',
        argv: ['node', '-e', 'process.exit(0)'],
        cwd: '.',
        timeoutSeconds: 30,
      },
    ],
  });

  const digests = computeChangeDigests(changeDir);
  if (!digests.revision) {
    throw new Error(`Expected valid revision for ${changeId}`);
  }

  const approval: ApprovalRecord = {
    schemaVersion: 1,
    changeId,
    revision: digests.revision,
    approvedAt: '2026-01-01T00:01:00.000Z',
    actorLabel: 'Tester',
  };
  writeJsonAtomicSync('approval', path.join(changeDir, 'approval.json'), approval);

  return { revision: digests.revision, reqId, critId, taskId };
}

function stageTwoHunkFixture(repoRoot: string): void {
  // Stage hunk A
  fs.writeFileSync(
    path.join(repoRoot, 'notes.txt'),
    [
      'line 1: header',
      'line 2: hunk A STAGED',
      'line 3: separator',
      'line 4: separator',
      'line 5: separator',
      'line 6: hunk B original',
      'line 7: footer',
      '',
    ].join('\n'),
    'utf8',
  );
  execFileSync('git', ['add', 'notes.txt'], { cwd: repoRoot });

  // Modify hunk B only in working tree
  fs.writeFileSync(
    path.join(repoRoot, 'notes.txt'),
    [
      'line 1: header',
      'line 2: hunk A STAGED',
      'line 3: separator',
      'line 4: separator',
      'line 5: separator',
      'line 6: hunk B UNSTAGED',
      'line 7: footer',
      '',
    ].join('\n'),
    'utf8',
  );

  // Delete tracked file and create non-ignored untracked file
  fs.unlinkSync(path.join(repoRoot, 'to-delete.txt'));
  fs.writeFileSync(path.join(repoRoot, 'untracked-fixture.txt'), 'untracked content\n', 'utf8');
}

afterEach(() => {
  faultInjector.clearAll();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // Ignore cleanup error
      }
    }
  }
});

describe('Phase 3 & 4: Worktree Writer Fencing, Two-Layer Git Snapshots, Handoffs, Pause/Resume & Reconcile', () => {
  it('encodes and decodes 5-field handoffRef strings and rejects malformed inputs', () => {
    const checkpointId = crypto.randomUUID();
    const sourceWorktreeId = crypto.randomUUID();
    const revision = 'a'.repeat(64);

    const ref = encodeHandoffRef({
      checkpointId,
      sourceWorktreeId,
      changeId: 'repeat-init',
      revision,
      writerGeneration: 3,
    });
    expect(ref.startsWith('msref1.')).toBe(true);

    const decoded = decodeHandoffRef(ref);
    expect(decoded).toEqual({
      formatVersion: 1,
      checkpointId: checkpointId.toLowerCase(),
      sourceWorktreeId: sourceWorktreeId.toLowerCase(),
      changeId: 'repeat-init',
      revision,
      writerGeneration: 3,
    });

    expect(() => decodeHandoffRef('invalid-prefix.abc')).toThrowError(/missing "msref1\."/);
    expect(() => decodeHandoffRef('msref1.!!!')).toThrowError(/invalid base64url/);
    const badJsonRef = `msref1.${Buffer.from('{"formatVersion":2}', 'utf8').toString('base64url')}`;
    expect(() => decodeHandoffRef(badJsonRef)).toThrowError(/must contain exactly/);
  });

  it('captures two-layer Git snapshots unaffected by stat-cache refreshes and classifies index vs worktree vs HEAD drift', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });

    stageTwoHunkFixture(repo);
    const baseline = await captureGitTwoLayerSnapshot(repo);
    expect(baseline.dirtyPaths).toEqual(['notes.txt', 'to-delete.txt', 'untracked-fixture.txt']);
    expect(baseline.indexLayer['notes.txt']?.present).toBe(true);
    expect(baseline.workingLayer['notes.txt']?.kind).toBe('regular');
    expect(baseline.workingLayer['to-delete.txt']?.kind).toBe('absent');
    expect(baseline.workingLayer['untracked-fixture.txt']?.kind).toBe('regular');

    // Routine git status refresh does not cause false drift
    execFileSync('git', ['status'], { cwd: repo });
    const afterStatus = await captureGitTwoLayerSnapshot(repo);
    expect(compareGitTwoLayerSnapshot(baseline, afterStatus)).toEqual({
      headMoved: false,
      indexDriftPaths: [],
      workingDriftPaths: [],
      hasAnyDrift: false,
    });

    // Staging hunk B without changing working bytes -> indexDriftPaths only!
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });
    const afterStage = await captureGitTwoLayerSnapshot(repo);
    const stageDrift = compareGitTwoLayerSnapshot(baseline, afterStage);
    expect(stageDrift.headMoved).toBe(false);
    expect(stageDrift.indexDriftPaths).toEqual(['notes.txt']);
    expect(stageDrift.workingDriftPaths).toEqual([]);
  });

  it('enforces single-worktree writer fencing between changes A and B, generation increments, takeover, and separate-worktree isolation (A1, A7, A37)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });

    const changeA = seedApprovedChange(repo, 'change-a');
    const changeB = seedApprovedChange(repo, 'change-b');
    const sessionA = crypto.randomUUID();
    const sessionB = crypto.randomUUID();

    // 1. Change A claims generation 1
    const claimA = await execCli(repo, [
      'resume',
      'change-a',
      '--claim',
      '--session',
      sessionA,
      '--revision',
      changeA.revision,
    ]);
    expect(claimA.exitCode).toBe(0);
    expect(claimA.body.data.generation).toBe(1);

    // Verify grant receipt 1 exists (A37)
    const ws = await resolveWorkspace(repo);
    const receipt1 = readJsonSync<GrantReceiptRecord>(
      'grant-receipt',
      path.join(ws.missionSpecGitDir, 'grants', '1.json'),
    );
    expect(receipt1.grantId).toBe(claimA.body.data.grantId);
    expect(receipt1.claimKind).toBe('first');

    // 2. Change B attempts to claim in same worktree -> WRITER_ACTIVE (exit 4)
    const claimBBlocked = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      sessionB,
      '--revision',
      changeB.revision,
    ]);
    expect(claimBBlocked.exitCode).toBe(4);
    expect(claimBBlocked.body.errors[0].code).toBe('WRITER_ACTIVE');
    expect(
      fs.existsSync(path.join(repo, '.missionspec/changes/change-b/progress.json')),
    ).toBe(false);

    // 3. Pause A with clean baseline -> generation stays 1, owner becomes null
    const pauseA = await execCli(
      repo,
      [
        'pause',
        'change-a',
        '--revision',
        changeA.revision,
        '--session',
        sessionA,
        '--generation',
        '1',
      ],
      { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId: 'rcpt-a-1' }) },
    );
    expect(pauseA.exitCode).toBe(0);
    expect(pauseA.body.data.releasedGeneration).toBe(1);

    // 4. Since A has no dirty protectedPaths, B can now claim generation 2!
    const claimBSuccess = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      sessionB,
      '--revision',
      changeB.revision,
    ]);
    expect(claimBSuccess.exitCode).toBe(0);
    expect(claimBSuccess.body.data.generation).toBe(2);

    // 5. Stale pause command from A at generation 1 fails with WRITER_ACTIVE / WRITER_STALE (exit 4)
    const stalePauseA = await execCli(
      repo,
      [
        'pause',
        'change-a',
        '--revision',
        changeA.revision,
        '--session',
        sessionA,
        '--generation',
        '1',
      ],
      { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId: 'rcpt-a-stale' }) },
    );
    expect(stalePauseA.exitCode).toBe(4);

    // 6. Takeover on B with wrong expected-generation fails with WRITER_STALE (exit 4)
    const sessionB2 = crypto.randomUUID();
    const badTakeover = await execCli(repo, [
      'resume',
      'change-b',
      '--takeover',
      '--expected-generation',
      '1',
      '--session',
      sessionB2,
      '--revision',
      changeB.revision,
    ]);
    expect(badTakeover.exitCode).toBe(4);
    expect(badTakeover.body.errors[0].code).toBe('WRITER_STALE');

    // 7. Takeover on B with correct expected-generation 2 succeeds and advances to generation 3 (A1, A32, A37)
    const goodTakeover = await execCli(repo, [
      'resume',
      'change-b',
      '--takeover',
      '--expected-generation',
      '2',
      '--session',
      sessionB2,
      '--revision',
      changeB.revision,
    ]);
    expect(goodTakeover.exitCode).toBe(0);
    expect(goodTakeover.body.data.generation).toBe(3);
    expect(goodTakeover.body.data.previousGrantId).toBe(claimBSuccess.body.data.grantId);

    const receipt3 = readJsonSync<GrantReceiptRecord>(
      'grant-receipt',
      path.join(ws.missionSpecGitDir, 'grants', '3.json'),
    );
    expect(receipt3.claimKind).toBe('takeover');
    expect(receipt3.grantId).toBe(goodTakeover.body.data.grantId);

    // 8. Separate linked worktree can initialize and claim independently in parallel (A7)
    const worktree2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-wt2-'));
    tempDirs.push(worktree2Dir);
    fs.rmSync(worktree2Dir, { recursive: true, force: true });
    execFileSync('git', ['worktree', 'add', '-b', 'wt2-branch', worktree2Dir, 'HEAD'], {
      cwd: repo,
    });
    const realWt2 = fs.realpathSync.native(worktree2Dir);
    await execCli(realWt2, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeC = seedApprovedChange(realWt2, 'change-c');
    const claimC = await execCli(realWt2, [
      'resume',
      'change-c',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeC.revision,
    ]);
    expect(claimC.exitCode).toBe(0);
    expect(claimC.body.data.generation).toBe(1);
  });

  it('persists durable implementationStarted marker, recovers interrupted first claim, and blocks claims if writer.json is removed (A8, A23)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeA = seedApprovedChange(repo, 'change-a');
    const changeB = seedApprovedChange(repo, 'change-b');
    const sessionA = crypto.randomUUID();

    // Crash after marker published but before writer published (A8, A23)
    faultInjector.armCrash('claim_after_marker_published', 1);
    const crashClaimA = await execCli(repo, [
      'resume',
      'change-a',
      '--claim',
      '--session',
      sessionA,
      '--revision',
      changeA.revision,
    ]);
    expect(crashClaimA.exitCode).toBe(1);
    expect(crashClaimA.body.errors[0].message).toContain(
      'Simulated process crash at fault-injection point "claim_after_marker_published"',
    );

    // Progress marker exists, but writer is still at generation 0
    const progressAfterCrash = readJsonSync<ProgressRecord>(
      'progress',
      path.join(repo, '.missionspec/changes/change-a/progress.json'),
    );
    expect(progressAfterCrash.implementationStarted).toBeDefined();

    // Unrelated session trying to claim fails with RECOVERY_REQUIRED (exit 4)
    const otherTry = await execCli(repo, [
      'resume',
      'change-a',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeA.revision,
    ]);
    expect(otherTry.exitCode).toBe(4);
    expect(otherTry.body.errors[0].code).toBe('RECOVERY_REQUIRED');

    // Original authenticated receiver retries first claim -> completes journal and returns grant at generation 1!
    const retryA = await execCli(repo, [
      'resume',
      'change-a',
      '--claim',
      '--session',
      sessionA,
      '--revision',
      changeA.revision,
    ]);
    expect(retryA.exitCode).toBe(0);
    expect(retryA.body.data.generation).toBe(1);
    expect(retryA.body.data.grantId).toBe(
      progressAfterCrash.implementationStarted?.firstGrantId,
    );

    // Remove .missionspec/.runtime/writer.json -> both change-a and change-b must return RECOVERY_REQUIRED (A8)
    fs.unlinkSync(path.join(repo, '.missionspec/.runtime/writer.json'));

    const missingWriterA = await execCli(repo, [
      'resume',
      'change-a',
      '--claim',
      '--session',
      sessionA,
      '--revision',
      changeA.revision,
    ]);
    expect(missingWriterA.exitCode).toBe(4);
    expect(missingWriterA.body.errors[0].code).toBe('RECOVERY_REQUIRED');

    const missingWriterB = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeB.revision,
    ]);
    expect(missingWriterB.exitCode).toBe(4);
    expect(missingWriterB.body.errors[0].code).toBe('RECOVERY_REQUIRED');
  });

  it('handles named Pause, preview, handoff claim retry (A15), interrupted handoff claim (A20), two-layer drift, and checkpoint reconcile (A9, A12, A33)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeA = seedApprovedChange(repo, 'repeat-init');
    const senderSession = crypto.randomUUID();
    const receiverSession = crypto.randomUUID();

    await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      senderSession,
      '--revision',
      changeA.revision,
    ]);

    stageTwoHunkFixture(repo);

    // Pause without shutdownReceiptId fails with WRITER_SHUTDOWN_UNCONFIRMED (exit 4)
    const unconfirmedPause = await execCli(repo, [
      'pause',
      'repeat-init',
      '--revision',
      changeA.revision,
      '--session',
      senderSession,
      '--generation',
      '1',
    ]);
    expect(unconfirmedPause.exitCode).toBe(4);
    expect(unconfirmedPause.body.errors[0].code).toBe('WRITER_SHUTDOWN_UNCONFIRMED');

    // Confirmed Pause succeeds and returns handoffRef
    const pauseRes = await execCli(
      repo,
      [
        'pause',
        'repeat-init',
        '--revision',
        changeA.revision,
        '--session',
        senderSession,
        '--generation',
        '1',
      ],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          shutdownReceiptId: 'receipt-1',
          nextAction: 'Finish hunk B',
        }),
      },
    );
    expect(pauseRes.exitCode).toBe(0);
    const handoffRef1: string = pauseRes.body.data.handoffRef;

    // Idempotent Pause retry with same shutdownReceiptId returns identical handoffRef (A15)
    const pauseRetry = await execCli(
      repo,
      [
        'pause',
        'repeat-init',
        '--revision',
        changeA.revision,
        '--session',
        senderSession,
        '--generation',
        '1',
      ],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          shutdownReceiptId: 'receipt-1',
          nextAction: 'Finish hunk B',
        }),
      },
    );
    expect(pauseRetry.exitCode).toBe(0);
    expect(pauseRetry.body.data.handoffRef).toBe(handoffRef1);

    // Preview handoffRef -> zero drift
    const preview1 = await execCli(repo, [
      'resume',
      'repeat-init',
      '--handoff-ref',
      handoffRef1,
    ]);
    expect(preview1.exitCode).toBe(0);
    expect(preview1.body.data.drift.hasAnyDrift).toBe(false);

    // Negative oracle (A9): Stage hunk B without changing working bytes -> HANDOFF_INDEX_DRIFT (exit 4)
    execFileSync('git', ['add', 'notes.txt'], { cwd: repo });
    const indexDriftClaim = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef1,
    ]);
    expect(indexDriftClaim.exitCode).toBe(4);
    expect(indexDriftClaim.body.errors[0].code).toBe('HANDOFF_INDEX_DRIFT');

    // Cancel reconciliation -> old checkpoint remains intact (A9)
    const cancelReconcile = await execCli(
      repo,
      ['checkpoint', 'reconcile', 'repeat-init', '--handoff-ref', handoffRef1],
      { confirmResponses: [false] },
    );
    expect(cancelReconcile.exitCode).toBe(1);

    // Interrupt reconciliation after checkpoint_published (A33) and finish recovery
    const ws = await resolveWorkspace(repo);
    faultInjector.armCrash('reconcile_after_checkpoint_published', 1);
    const crashReconcile = await execCli(repo, [
      'checkpoint',
      'reconcile',
      'repeat-init',
      '--handoff-ref',
      handoffRef1,
    ]);
    expect(crashReconcile.exitCode).toBe(1);
    expect(crashReconcile.body.errors[0].message).toContain(
      'Simulated process crash at fault-injection point "reconcile_after_checkpoint_published"',
    );

    const pendingReconcileTx = listTransactionJournals(ws.missionSpecGitDir)[0]!;
    expect(pendingReconcileTx.operation).toBe('reconcile');
    expect(pendingReconcileTx.phase).toBe('checkpoint_published');
    const reconcileRecovered = completeInterruptedReconcileJournalSync(ws, pendingReconcileTx);
    const handoffRef2 = reconcileRecovered.handoffRef;
    expect(handoffRef2).not.toBe(handoffRef1);

    // Old handoffRef1 is now rejected (exit 4)
    const oldRefClaim = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef1,
    ]);
    expect(oldRefClaim.exitCode).toBe(4);
    expect(oldRefClaim.body.errors[0].code).toBe('HANDOFF_CHECKPOINT_MISSING');

    // Now test A12: Commit staged changes while paused -> HEAD moves -> HANDOFF_HEAD_DRIFT (exit 4)
    execFileSync('git', ['commit', '-m', 'Commit staged notes.txt'], { cwd: repo });
    const headDriftClaim = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef2,
    ]);
    expect(headDriftClaim.exitCode).toBe(4);
    expect(headDriftClaim.body.errors[0].code).toBe('HANDOFF_HEAD_DRIFT');

    // Reconcile without --accept-head-change fails with HANDOFF_HEAD_DRIFT (exit 4)
    const reconcileNoFlag = await execCli(repo, [
      'checkpoint',
      'reconcile',
      'repeat-init',
      '--handoff-ref',
      handoffRef2,
    ]);
    expect(reconcileNoFlag.exitCode).toBe(4);
    expect(reconcileNoFlag.body.errors[0].code).toBe('HANDOFF_HEAD_DRIFT');

    // Reconcile WITH --accept-head-change succeeds and records reason='head_changed' (A12)
    const reconcileHead = await execCli(repo, [
      'checkpoint',
      'reconcile',
      'repeat-init',
      '--handoff-ref',
      handoffRef2,
      '--accept-head-change',
    ]);
    expect(reconcileHead.exitCode).toBe(0);
    expect(reconcileHead.body.data.reason).toBe('head_changed');
    const handoffRef3: string = reconcileHead.body.data.handoffRef;

    // Interrupt handoff claim after writer_published (A20) and recover via receiver retry (A15)
    faultInjector.armCrash('handoff_after_writer_published', 1);
    const crashHandoff = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef3,
    ]);
    expect(crashHandoff.exitCode).toBe(1);
    expect(crashHandoff.body.errors[0].message).toContain(
      'Simulated process crash at fault-injection point "handoff_after_writer_published"',
    );

    // Retry from same receiver completes claim at generation 2 and returns identical grant on second retry (A15, A20)
    const claimRetry1 = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef3,
    ]);
    expect(claimRetry1.exitCode).toBe(0);
    expect(claimRetry1.body.data.generation).toBe(2);

    const claimRetry2 = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef3,
    ]);
    expect(claimRetry2.exitCode).toBe(0);
    expect(claimRetry2.body.data.grantId).toBe(claimRetry1.body.data.grantId);
    expect(claimRetry2.body.data.generation).toBe(2);

    // Different receiver attempting to claim fails with WRITER_ACTIVE (exit 4)
    const competingClaim = await execCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRef3,
    ]);
    expect(competingClaim.exitCode).toBe(4);
    expect(competingClaim.body.errors[0].code).toBe('WRITER_ACTIVE');
  });

  it('protects paused edits when switching from change A to change B on the same branch and across branches (A10, A13)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeA = seedApprovedChange(repo, 'change-a');
    const changeB = seedApprovedChange(repo, 'change-b');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'Commit changes A and B'], { cwd: repo });

    // Create sibling branch-b before pausing A with dirty edits
    execFileSync('git', ['branch', 'branch-b'], { cwd: repo });

    const sessionA = crypto.randomUUID();
    await execCli(repo, [
      'resume',
      'change-a',
      '--claim',
      '--session',
      sessionA,
      '--revision',
      changeA.revision,
    ]);

    stageTwoHunkFixture(repo);

    const pauseA = await execCli(
      repo,
      [
        'pause',
        'change-a',
        '--revision',
        changeA.revision,
        '--session',
        sessionA,
        '--generation',
        '1',
      ],
      { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId: 'rcpt-a10' }) },
    );
    expect(pauseA.exitCode).toBe(0);
    const handoffRefA: string = pauseA.body.data.handoffRef;

    // A10: Request B's first claim on same branch -> PAUSED_EDITS_PRESENT (exit 4) naming change-a and paths
    const claimB1 = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeB.revision,
    ]);
    expect(claimB1.exitCode).toBe(4);
    expect(claimB1.body.errors[0].code).toBe('PAUSED_EDITS_PRESENT');
    expect(claimB1.body.data.blockingChangeId).toBe('change-a');
    expect(claimB1.body.data.paths).toEqual([
      'notes.txt',
      'to-delete.txt',
      'untracked-fixture.txt',
    ]);

    // Rename untracked file after Pause -> B still cannot claim (A10)
    fs.renameSync(
      path.join(repo, 'untracked-fixture.txt'),
      path.join(repo, 'untracked-renamed.txt'),
    );
    const claimBRenamed = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeB.revision,
    ]);
    expect(claimBRenamed.exitCode).toBe(4);
    expect(claimBRenamed.body.errors[0].code).toBe('PAUSED_EDITS_PRESENT');

    // A13: Switch to branch-b where change-a's directory is absent -> handoffs.json in Git dir still blocks B!
    const savedCheckpointBytes = fs.readFileSync(
      path.join(repo, '.missionspec/changes/change-a/checkpoint.json'),
      'utf8',
    );
    const savedProgressBytes = fs.readFileSync(
      path.join(repo, '.missionspec/changes/change-a/progress.json'),
      'utf8',
    );
    execFileSync('git', ['checkout', 'branch-b'], { cwd: repo });
    fs.rmSync(path.join(repo, '.missionspec/changes/change-a'), {
      recursive: true,
      force: true,
    });
    const claimBCrossBranch = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeB.revision,
    ]);
    expect(claimBCrossBranch.exitCode).toBe(4);
    expect(claimBCrossBranch.body.errors[0].code).toBe('PAUSED_EDITS_PRESENT');
    expect(claimBCrossBranch.body.data.blockingChangeId).toBe('change-a');

    // Switch back to main, clean A's dirty files, reconcile A to a clean baseline, then claim B (A10 positive control)
    execFileSync('git', ['checkout', 'main'], { cwd: repo });
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: repo });
    fs.rmSync(path.join(repo, 'untracked-renamed.txt'), { force: true });
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/change-a/checkpoint.json'),
      savedCheckpointBytes,
      'utf8',
    );
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/change-a/progress.json'),
      savedProgressBytes,
      'utf8',
    );

    const reconcileClean = await execCli(repo, [
      'checkpoint',
      'reconcile',
      'change-a',
      '--handoff-ref',
      handoffRefA,
    ]);
    expect(reconcileClean.exitCode).toBe(0);
    expect(reconcileClean.body.data.dirtyPaths).toEqual([]);

    const claimBClean = await execCli(repo, [
      'resume',
      'change-b',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeB.revision,
    ]);
    expect(claimBClean.exitCode).toBe(0);
    expect(claimBClean.body.data.generation).toBe(2);
  });

  it('sets requiresReapproval on normal Pause after plan drift (A46), supports capture-release after adapter loss (A35), and blocks Resume until reapproved (A45)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeA = seedApprovedChange(repo, 'drift-change');
    const session1 = crypto.randomUUID();

    await execCli(repo, [
      'resume',
      'drift-change',
      '--claim',
      '--session',
      session1,
      '--revision',
      changeA.revision,
    ]);

    // Modify proposal.md while writer holds R1 -> plan drifts to R2!
    const proposalPath = path.join(
      repo,
      '.missionspec/changes/drift-change/proposal.md',
    );
    const originalProposal = fs.readFileSync(proposalPath, 'utf8');
    fs.writeFileSync(proposalPath, `${originalProposal}\nEdited criterion in R2.\n`, 'utf8');

    // Crash at pause_after_prepared (A28) and recover via completeInterruptedPauseJournalSync
    const ws = await resolveWorkspace(repo);
    faultInjector.armCrash('pause_after_prepared', 1);
    const crashPause = await execCli(
      repo,
      [
        'pause',
        'drift-change',
        '--revision',
        changeA.revision,
        '--session',
        session1,
        '--generation',
        '1',
      ],
      { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId: 'rcpt-a46' }) },
    );
    expect(crashPause.exitCode).toBe(1);
    expect(crashPause.body.errors[0].message).toContain(
      'Simulated process crash at fault-injection point "pause_after_prepared"',
    );

    const pauseTx = listTransactionJournals(ws.missionSpecGitDir)[0]!;
    expect(pauseTx.operation).toBe('pause');
    expect(pauseTx.phase).toBe('prepared');
    expect(pauseTx.requiresReapproval).toBe(true);

    const recoveredPause = completeInterruptedPauseJournalSync(ws, pauseTx);
    expect(recoveredPause.requiresReapproval).toBe(true);
    expect(recoveredPause.observedDraftDigest).not.toBe(changeA.revision);

    // Even if we restore R1 proposal bytes, requiresReapproval remains true and blocks preview & claim with APPROVAL_REQUIRED (exit 3, A45)
    fs.writeFileSync(proposalPath, originalProposal, 'utf8');
    const blockedPreview = await execCli(repo, [
      'resume',
      'drift-change',
      '--handoff-ref',
      recoveredPause.handoffRef,
    ]);
    expect(blockedPreview.exitCode).toBe(3);
    expect(blockedPreview.body.errors[0].code).toBe('APPROVAL_REQUIRED');

    // Now test A35 (--capture-release) on a second change
    const changeCap = seedApprovedChange(repo, 'capture-change');
    const session2 = crypto.randomUUID();
    await execCli(repo, [
      'resume',
      'capture-change',
      '--claim',
      '--session',
      session2,
      '--revision',
      changeCap.revision,
    ]);
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/capture-change/proposal.md'),
      '# Drifted proposal for A35\n',
      'utf8',
    );

    // Without shutdown proof, --capture-release fails with WRITER_SHUTDOWN_UNCONFIRMED (exit 4)
    const capNoProof = await execCli(repo, [
      'pause',
      'capture-change',
      '--capture-release',
      '--revision',
      changeCap.revision,
      '--expected-generation',
      '2',
    ]);
    expect(capNoProof.exitCode).toBe(4);
    expect(capNoProof.body.errors[0].code).toBe('WRITER_SHUTDOWN_UNCONFIRMED');

    // With verified shutdownProofId, --capture-release succeeds and sets requiresReapproval=true (A35)
    const capOk = await execCli(repo, [
      'pause',
      'capture-change',
      '--capture-release',
      '--revision',
      changeCap.revision,
      '--expected-generation',
      '2',
      '--shutdown-proof',
      'proof-gen-2',
    ]);
    expect(capOk.exitCode).toBe(0);
    expect(capOk.body.data.requiresReapproval).toBe(true);
    expect(capOk.body.data.releasedGeneration).toBe(2);
  });

  it('supports Planning Pause (A36, A40), Discovery Pause (A48), worktree/checkout bindings (A47, A51), and pending/stale/archived resolution (A54, A57, A61)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeA = seedApprovedChange(repo, 'plan-change');
    const ws = await resolveWorkspace(repo);

    // A36: Reject combining --step with writer flags (exit 2)
    const badStepFlags = await execCli(repo, [
      'pause',
      'plan-change',
      '--step',
      'draft',
      '--generation',
      '1',
    ]);
    expect(badStepFlags.exitCode).toBe(2);

    // A47: Wrong sourceWorktreeId returns PLANNING_WORKTREE_MISMATCH (exit 4)
    const reqId1 = crypto.randomUUID();
    const wrongWt = await execCli(
      repo,
      ['pause', 'plan-change', '--step', 'draft'],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: crypto.randomUUID(),
          sourceCheckout: ws.sourceCheckout,
          requestId: reqId1,
          expectedCheckpointId: null,
          draftDigest: changeA.revision,
          openQuestion: 'Should we support YAML?',
          nextAction: 'Review requirements',
        }),
      },
    );
    expect(wrongWt.exitCode).toBe(4);
    expect(wrongWt.body.errors[0].code).toBe('PLANNING_WORKTREE_MISMATCH');

    // A51: Wrong sourceCheckout returns PLANNING_CHECKOUT_MISMATCH (exit 4)
    const wrongCheckout = await execCli(
      repo,
      ['pause', 'plan-change', '--step', 'draft'],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: ws.sourceWorktreeId,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/other-branch' },
          requestId: reqId1,
          expectedCheckpointId: null,
          draftDigest: changeA.revision,
          openQuestion: 'Should we support YAML?',
          nextAction: 'Review requirements',
        }),
      },
    );
    expect(wrongCheckout.exitCode).toBe(4);
    expect(wrongCheckout.body.errors[0].code).toBe('PLANNING_CHECKOUT_MISMATCH');

    // A54: Interrupt after pending-planning registration before publication, then retry & ack!
    faultInjector.armCrash('planning_pause_after_pending_registered', 1);
    const crashPlan1 = await execCli(
      repo,
      ['pause', 'plan-change', '--step', 'draft'],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: ws.sourceWorktreeId,
          sourceCheckout: ws.sourceCheckout,
          requestId: reqId1,
          expectedCheckpointId: null,
          draftDigest: changeA.revision,
          openQuestion: 'Should we support YAML?',
          nextAction: 'Review requirements',
        }),
      },
    );
    expect(crashPlan1.exitCode).toBe(1);
    expect(crashPlan1.body.errors[0].message).toContain(
      'Simulated process crash at fault-injection point "planning_pause_after_pending_registered"',
    );

    // Retry publishes the checkpoint; repeating retry returns identical checkpointId & updatedAt (A40, A54)
    const retryRes1 = await execCli(repo, ['pause', '--retry', reqId1]);
    expect(retryRes1.exitCode).toBe(0);
    const cpId1: string = retryRes1.body.data.checkpointId;

    const retryRes2 = await execCli(repo, ['pause', '--retry', reqId1]);
    expect(retryRes2.exitCode).toBe(0);
    expect(retryRes2.body.data.checkpointId).toBe(cpId1);
    expect(retryRes2.body.data.updatedAt).toBe(retryRes1.body.data.updatedAt);

    // Acknowledge reqId1 twice (A54)
    const ack1 = await execCli(repo, ['pause', '--ack', reqId1, '--checkpoint', cpId1]);
    expect(ack1.exitCode).toBe(0);
    const ack2 = await execCli(repo, ['pause', '--ack', reqId1, '--checkpoint', cpId1]);
    expect(ack2.exitCode).toBe(0);

    // Resume planning checkpoint (A36)
    const resumePlan = await execCli(repo, ['resume', 'plan-change', '--planning']);
    expect(resumePlan.exitCode).toBe(0);
    expect(resumePlan.body.data.checkpointId).toBe(cpId1);
    expect(resumePlan.body.data.draftDrifted).toBe(false);

    // A57: Register a competing request reqIdLoser against null predecessor -> stale_unpublished!
    const reqIdLoser = crypto.randomUUID();
    faultInjector.armCrash('planning_pause_after_pending_registered', 1);
    const crashLoser = await execCli(
      repo,
      ['pause', 'plan-change', '--step', 'draft'],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: ws.sourceWorktreeId,
          sourceCheckout: ws.sourceCheckout,
          requestId: reqIdLoser,
          expectedCheckpointId: null,
          draftDigest: changeA.revision,
          openQuestion: 'Loser question',
          nextAction: 'Loser next action',
        }),
      },
    );
    expect(crashLoser.exitCode).toBe(1);

    // Retrying reqIdLoser fails with RECEIPT_CONFLICT (exit 4) because cpId1 already won
    const loserRetry = await execCli(repo, ['pause', '--retry', reqIdLoser]);
    expect(loserRetry.exitCode).toBe(4);
    expect(loserRetry.body.errors[0].code).toBe('RECEIPT_CONFLICT');

    // Dismissing reqIdLoser succeeds idempotently, and subsequent retry/ack fails with RECEIPT_CONFLICT (A57)
    const dismiss1 = await execCli(repo, ['pause', '--dismiss', reqIdLoser]);
    expect(dismiss1.exitCode).toBe(0);
    expect(dismiss1.body.data.observedWinnerCheckpointId).toBe(cpId1);

    const dismiss2 = await execCli(repo, ['pause', '--dismiss', reqIdLoser]);
    expect(dismiss2.exitCode).toBe(0);

    const retryAfterDismiss = await execCli(repo, ['pause', '--retry', reqIdLoser]);
    expect(retryAfterDismiss.exitCode).toBe(4);

    // A61: Resolve pending planning Pause after Archive (archived_published vs archived_unpublished)
    const reqIdArchivedUnpub = crypto.randomUUID();
    faultInjector.armCrash('planning_pause_after_pending_registered', 1);
    const crashArchUnpub = await execCli(
      repo,
      ['pause', 'plan-change', '--step', 'review'],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: ws.sourceWorktreeId,
          sourceCheckout: ws.sourceCheckout,
          requestId: reqIdArchivedUnpub,
          expectedCheckpointId: cpId1,
          draftDigest: changeA.revision,
          openQuestion: 'Unpublished before archive',
          nextAction: 'Approve',
        }),
      },
    );
    expect(crashArchUnpub.exitCode).toBe(1);

    // Simulate Archive moving .missionspec/changes/plan-change to .missionspec/archive/plan-change
    fs.renameSync(
      path.join(repo, '.missionspec/changes/plan-change'),
      path.join(repo, '.missionspec/archive/plan-change'),
    );

    // Unpublished request on archived change refuses retry (exit 4) and allows dismiss (A61)
    const retryArchivedUnpub = await execCli(repo, ['pause', '--retry', reqIdArchivedUnpub]);
    expect(retryArchivedUnpub.exitCode).toBe(4);
    const dismissArchivedUnpub = await execCli(repo, [
      'pause',
      '--dismiss',
      reqIdArchivedUnpub,
    ]);
    expect(dismissArchivedUnpub.exitCode).toBe(0);

    // A48: Unnamed Discovery topic create, idempotent retry, update, and resume
    const discReq1 = crypto.randomUUID();
    const discCreate = await execCli(
      repo,
      ['pause', '--discovery', '--title', 'Explore caching options'],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: ws.sourceWorktreeId,
          sourceCheckout: ws.sourceCheckout,
          requestId: discReq1,
          expectedCheckpointId: null,
          question: 'Which cache eviction policy fits?',
          findings: ['LRU is simple'],
          openQuestions: ['Memory cap?'],
          evidenceRefs: [],
          nextAction: 'Benchmark LRU',
        }),
      },
    );
    expect(discCreate.exitCode).toBe(0);
    expect(discCreate.body.data.topicId).toBe(discReq1);

    // Update topic
    const discReq2 = crypto.randomUUID();
    const discUpdate = await execCli(repo, ['pause', '--topic', discReq1], {
      stdin: JSON.stringify({
        schemaVersion: 1,
        sourceWorktreeId: ws.sourceWorktreeId,
        sourceCheckout: ws.sourceCheckout,
        requestId: discReq2,
        expectedCheckpointId: discCreate.body.data.checkpointId,
        question: 'Updated question',
        findings: ['LRU is simple', '256MB cap chosen'],
        openQuestions: [],
        evidenceRefs: ['bench.txt'],
        nextAction: 'Create draft',
      }),
    });
    expect(discUpdate.exitCode).toBe(0);

    // Replay older create request -> returns original create checkpointId while resume --topic returns newest!
    const replayCreate = await execCli(repo, ['pause', '--retry', discReq1]);
    expect(replayCreate.exitCode).toBe(0);
    expect(replayCreate.body.data.checkpointId).toBe(discCreate.body.data.checkpointId);

    const resumeTopic = await execCli(repo, ['resume', '--topic', discReq1]);
    expect(resumeTopic.exitCode).toBe(0);
    expect(resumeTopic.body.data.checkpointId).toBe(discUpdate.body.data.checkpointId);
    expect(resumeTopic.body.data.findings).toEqual(['LRU is simple', '256MB cap chosen']);
  });

  it('binds Implement Resume and active writers to sourceCheckout and keeps stopped grants disabled on return (A52, A55, A58)', async () => {
    const repo = makeTempRepo();
    await execCli(repo, ['init', '--agents', 'copilot', '--yes'], { interactive: false });
    const changeA = seedApprovedChange(repo, 'checkout-bound');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'Commit checkout-bound change'], { cwd: repo });
    execFileSync('git', ['branch', 'sibling-branch'], { cwd: repo });

    const session1 = crypto.randomUUID();
    await execCli(repo, [
      'resume',
      'checkout-bound',
      '--claim',
      '--session',
      session1,
      '--revision',
      changeA.revision,
    ]);

    // A55: Switch worktree externally to sibling-branch at the same commit while writer is active!
    execFileSync('git', ['checkout', 'sibling-branch'], { cwd: repo });

    // Attempting Pause on sibling-branch fails with WRITER_CHECKOUT_MISMATCH (exit 4) and records editState='checkout_stopped'
    const pauseWrongBranch = await execCli(
      repo,
      [
        'pause',
        'checkout-bound',
        '--revision',
        changeA.revision,
        '--session',
        session1,
        '--generation',
        '1',
      ],
      { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId: 'rcpt-wrong-branch' }) },
    );
    expect(pauseWrongBranch.exitCode).toBe(4);
    expect(pauseWrongBranch.body.errors[0].code).toBe('WRITER_CHECKOUT_MISMATCH');

    const writerOnDisk = readJsonSync<WriterRecord>(
      'writer',
      path.join(repo, '.missionspec/.runtime/writer.json'),
    );
    expect(writerOnDisk.owner?.editState).toBe('checkout_stopped');
    expect(writerOnDisk.owner?.firstObservedCheckout).toEqual({
      kind: 'branch',
      ref: 'refs/heads/sibling-branch',
    });

    // A58: Return to original branch (main) and retry original claim -> WRITER_CHECKOUT_STOPPED (exit 4)!
    execFileSync('git', ['checkout', 'main'], { cwd: repo });
    const retryStopped = await execCli(repo, [
      'resume',
      'checkout-bound',
      '--claim',
      '--session',
      session1,
      '--revision',
      changeA.revision,
    ]);
    expect(retryStopped.exitCode).toBe(4);
    expect(retryStopped.body.errors[0].code).toBe('WRITER_CHECKOUT_STOPPED');

    // Back on main, sender can still complete verified Pause, releasing generation 1
    const pauseBackOnMain = await execCli(
      repo,
      [
        'pause',
        'checkout-bound',
        '--revision',
        changeA.revision,
        '--session',
        session1,
        '--generation',
        '1',
      ],
      { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId: 'rcpt-main-ok' }) },
    );
    expect(pauseBackOnMain.exitCode).toBe(0);
    const handoffRefMain: string = pauseBackOnMain.body.data.handoffRef;

    // A52: Switch to sibling-branch (or detached HEAD) at the same commit and try to preview or claim handoffRefMain -> HANDOFF_CHECKOUT_MISMATCH (exit 4)
    execFileSync('git', ['checkout', 'sibling-branch'], { cwd: repo });
    const previewWrongBranch = await execCli(repo, [
      'resume',
      'checkout-bound',
      '--handoff-ref',
      handoffRefMain,
    ]);
    expect(previewWrongBranch.exitCode).toBe(4);
    expect(previewWrongBranch.body.errors[0].code).toBe('HANDOFF_CHECKOUT_MISMATCH');

    const claimWrongBranch = await execCli(repo, [
      'resume',
      'checkout-bound',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRefMain,
    ]);
    expect(claimWrongBranch.exitCode).toBe(4);
    expect(claimWrongBranch.body.errors[0].code).toBe('HANDOFF_CHECKOUT_MISMATCH');

    // Return to main -> claim succeeds at generation 2!
    execFileSync('git', ['checkout', 'main'], { cwd: repo });
    const claimOnMain = await execCli(repo, [
      'resume',
      'checkout-bound',
      '--claim',
      '--session',
      crypto.randomUUID(),
      '--revision',
      changeA.revision,
      '--handoff-ref',
      handoffRefMain,
    ]);
    expect(claimOnMain.exitCode).toBe(0);
    expect(claimOnMain.body.data.generation).toBe(2);
  });
});
