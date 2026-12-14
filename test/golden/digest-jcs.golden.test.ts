import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  canonicalizeJsonRfc8785,
  computeChangeDigests,
  computeRequirementDigest,
  normalizeMarkdownLf,
} from '../../src/core/digest.js';
import { writeJsonAtomicSync, writeTextAtomicSync } from '../../src/core/record-store.js';
import type { CanonicalRequirement } from '../../src/core/types.js';

const tempDirs: string[] = [];

function makeTempChangeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-golden-digest-'));
  tempDirs.push(dir);
  return fs.realpathSync.native(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('RFC 8785 (JCS) & Revision Digest Golden Fixtures (P2-T1, GF1, GF2, GF3)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critA = 'AC-11111111-1111-4111-8111-111111111111';
  const critB = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
  const task1 = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
  const task2 = 'T-77777777-7777-4777-8777-777777777777';

  function writeBaseChangeFiles(changeDir: string): { expectedCanonicalDigest: string } {
    const canonicalReq: CanonicalRequirement = {
      id: reqId,
      title: 'Installer preservation',
      statement: 'Repeating init preserves edited skills.',
      criteria: [
        { id: critA, description: 'Criterion A', evidenceMode: 'runnable' },
        { id: critB, description: 'Criterion B', evidenceMode: 'none' },
      ],
    };
    const expectedCanonicalDigest = computeRequirementDigest(canonicalReq);

    writeJsonAtomicSync('change', path.join(changeDir, 'change.json'), {
      schemaVersion: 1,
      id: 'repeat-init',
      title: 'Repeat init preservation',
      createdAt: '2026-01-15T00:00:00.000Z',
    });

    writeTextAtomicSync(
      path.join(changeDir, 'proposal.md'),
      '# Repeat init preservation\n\n## First Developer Outcome\n\nPreserve developer edits across repeat init.\n',
    );

    writeJsonAtomicSync('requirements', path.join(changeDir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'replace',
          capability: 'installer',
          requirementId: reqId,
          expectedDigest: expectedCanonicalDigest,
          removedCriteria: [
            {
              criterionId: critB,
              reason: 'Retiring legacy warning criterion.',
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
          title: 'Second task',
          criteria: [],
          dependsOn: [task1],
          infrastructureReason: 'Smoke test harness setup',
        },
      ],
      checks: [
        {
          id: 'repeat-init',
          runner: 'local',
          argv: ['pnpm', 'test'],
          cwd: '.',
          timeoutSeconds: 60,
        },
      ],
    });

    return { expectedCanonicalDigest };
  }

  it('matches RFC 8785 (JCS) canonicalization rules for key sorting, numbers, and control characters', () => {
    // Key sorting by UTF-16 code units (RFC 8785 §3.2.3)
    const input = {
      '\r': 'cr',
      '1': 'one',
      '10': 'ten',
      '2': 'two',
      a: [true, false, null, -0, 1e2, 0.5],
      '\u0080': 'latin1',
    };
    const canonical = canonicalizeJsonRfc8785(input);
    expect(canonical).toBe(
      '{"\\r":"cr","1":"one","10":"ten","2":"two","a":[true,false,null,0,100,0.5],"\u0080":"latin1"}',
    );

    // Control characters < 0x20
    expect(canonicalizeJsonRfc8785('\b\t\n\f\r"\\\u0000\u001f')).toBe(
      '"\\b\\t\\n\\f\\r\\"\\\\\\u0000\\u001f"',
    );

    // Rejects NaN and Infinity
    expect(() => canonicalizeJsonRfc8785(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalizeJsonRfc8785(Number.POSITIVE_INFINITY)).toThrow(TypeError);

    // Markdown LF normalization
    expect(normalizeMarkdownLf('line1\r\nline2\rline3\n')).toBe('line1\nline2\nline3\n');
  });

  it('GF1: keeps revision digest identical under JSON key reordering, whitespace formatting, and CRLF/LF line endings', () => {
    const dir = makeTempChangeDir();
    writeBaseChangeFiles(dir);

    const baseline = computeChangeDigests(dir);
    expect(baseline.isCompleteAndValid).toBe(true);
    expect(baseline.revision).toMatch(/^[0-9a-f]{64}$/);
    const designEntry = baseline.manifest.find((m) => m.path === 'design.md');
    expect(designEntry).toEqual({
      path: 'design.md',
      state: 'absent',
      mode: 'none',
      sha256: null,
    });

    // Reorder keys and change whitespace in change.json and tasks.json
    fs.writeFileSync(
      path.join(dir, 'change.json'),
      JSON.stringify({
        createdAt: '2026-01-15T00:00:00.000Z',
        title: 'Repeat init preservation',
        id: 'repeat-init',
        schemaVersion: 1,
      }),
      'utf8',
    );

    const tasksRaw = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8')) as unknown;
    const reorderedTasks = {
      checks: [
        {
          timeoutSeconds: 60,
          cwd: '.',
          argv: ['pnpm', 'test'],
          runner: 'local',
          id: 'repeat-init',
        },
      ],
      tasks: [
        {
          dependsOn: [],
          criteria: [critA],
          title: 'First task',
          id: task1,
        },
        {
          infrastructureReason: 'Smoke test harness setup',
          dependsOn: [task1],
          criteria: [],
          title: 'Second task',
          id: task2,
        },
      ],
      schemaVersion: 1,
    };
    expect(reorderedTasks).toEqual(tasksRaw);
    fs.writeFileSync(
      path.join(dir, 'tasks.json'),
      `\n  ${JSON.stringify(reorderedTasks, null, 4)}\r\n`,
      'utf8',
    );

    // Convert proposal.md to CRLF
    const proposalText = fs.readFileSync(path.join(dir, 'proposal.md'), 'utf8');
    fs.writeFileSync(
      path.join(dir, 'proposal.md'),
      proposalText.replace(/\n/g, '\r\n'),
      'utf8',
    );

    const afterReorderAndCrlf = computeChangeDigests(dir);
    expect(afterReorderAndCrlf.isCompleteAndValid).toBe(true);
    expect(afterReorderAndCrlf.revision).toBe(baseline.revision);
  });

  it('GF2: changes revision digest on criterion text, check argv, removedCriteria reason, task dependsOn, or optional design.md presence/absence', () => {
    const dir = makeTempChangeDir();
    const { expectedCanonicalDigest } = writeBaseChangeFiles(dir);
    const baseRev = computeChangeDigests(dir).revision!;

    // 1. Edit criterion description
    writeJsonAtomicSync('requirements', path.join(dir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'replace',
          capability: 'installer',
          requirementId: reqId,
          expectedDigest: expectedCanonicalDigest,
          removedCriteria: [
            {
              criterionId: critB,
              reason: 'Retiring legacy warning criterion.',
            },
          ],
          requirement: {
            id: reqId,
            title: 'Installer preservation',
            statement: 'Repeating init preserves edited skills.',
            criteria: [
              {
                id: critA,
                description: 'Criterion A modified text',
                evidenceMode: 'runnable',
                checkIds: ['repeat-init'],
              },
            ],
          },
        },
      ],
    });
    const revAfterCritText = computeChangeDigests(dir).revision!;
    expect(revAfterCritText).not.toBe(baseRev);

    // 2. Edit removedCriteria reason
    writeJsonAtomicSync('requirements', path.join(dir, 'requirements.json'), {
      schemaVersion: 1,
      edits: [
        {
          op: 'replace',
          capability: 'installer',
          requirementId: reqId,
          expectedDigest: expectedCanonicalDigest,
          removedCriteria: [
            {
              criterionId: critB,
              reason: 'Updated removal rationale.',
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
    const revAfterRemovalReason = computeChangeDigests(dir).revision!;
    expect(revAfterRemovalReason).not.toBe(baseRev);
    expect(revAfterRemovalReason).not.toBe(revAfterCritText);

    // Restore base files
    writeBaseChangeFiles(dir);
    expect(computeChangeDigests(dir).revision).toBe(baseRev);

    // 3. Edit check argv
    writeJsonAtomicSync('tasks', path.join(dir, 'tasks.json'), {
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
          title: 'Second task',
          criteria: [],
          dependsOn: [task1],
          infrastructureReason: 'Smoke test harness setup',
        },
      ],
      checks: [
        {
          id: 'repeat-init',
          runner: 'local',
          argv: ['pnpm', 'test', '--run'],
          cwd: '.',
          timeoutSeconds: 60,
        },
      ],
    });
    const revAfterArgv = computeChangeDigests(dir).revision!;
    expect(revAfterArgv).not.toBe(baseRev);

    // 4. Edit task dependsOn
    writeJsonAtomicSync('tasks', path.join(dir, 'tasks.json'), {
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
          title: 'Second task',
          criteria: [],
          dependsOn: [],
          infrastructureReason: 'Smoke test harness setup',
        },
      ],
      checks: [
        {
          id: 'repeat-init',
          runner: 'local',
          argv: ['pnpm', 'test'],
          cwd: '.',
          timeoutSeconds: 60,
        },
      ],
    });
    const revAfterDeps = computeChangeDigests(dir).revision!;
    expect(revAfterDeps).not.toBe(baseRev);
    expect(revAfterDeps).not.toBe(revAfterArgv);

    // Restore base files and test optional design.md presence vs absence
    writeBaseChangeFiles(dir);
    expect(computeChangeDigests(dir).revision).toBe(baseRev);

    writeTextAtomicSync(path.join(dir, 'design.md'), '# Technical Design Notes\n');
    const revWithDesign = computeChangeDigests(dir).revision!;
    expect(revWithDesign).not.toBe(baseRev);

    fs.unlinkSync(path.join(dir, 'design.md'));
    expect(computeChangeDigests(dir).revision).toBe(baseRev);
  });

  it('GF3: writing progress.json, approval.json, discovery.md, checkpoint.json, planning-checkpoint.json, and evidence/ leaves revision unchanged', () => {
    const dir = makeTempChangeDir();
    writeBaseChangeFiles(dir);
    const baseRev = computeChangeDigests(dir).revision!;

    writeJsonAtomicSync('approval', path.join(dir, 'approval.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision: baseRev,
      approvedAt: '2026-01-15T00:05:00.000Z',
      actorLabel: 'Tester',
    });

    writeJsonAtomicSync('progress', path.join(dir, 'progress.json'), {
      schemaVersion: 1,
      changeId: 'repeat-init',
      revision: baseRev,
      tasks: {
        [task1]: {
          state: 'in_progress',
          updatedAt: '2026-01-15T00:06:00.000Z',
        },
      },
    });

    writeTextAtomicSync(path.join(dir, 'discovery.md'), '# Discovery Notes\nSome findings.\n');

    writeJsonAtomicSync('checkpoint', path.join(dir, 'checkpoint.json'), {
      schemaVersion: 1,
      kind: 'implement',
      checkpointId: '00000000-0000-4000-8000-000000000001',
      changeId: 'repeat-init',
      revision: baseRev,
      observedDraftDigest: baseRev,
      requiresReapproval: false,
      sourceWorktreeId: '00000000-0000-4000-8000-000000000002',
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
      writerGeneration: 1,
      taskCursor: task1,
      headSha: '0123456789abcdef0123456789abcdef01234567',
      indexLayer: {},
      workingLayer: {},
      createdAt: '2026-01-15T00:07:00.000Z',
    });

    writeJsonAtomicSync('planning-checkpoint', path.join(dir, 'planning-checkpoint.json'), {
      schemaVersion: 1,
      kind: 'planning',
      checkpointId: '00000000-0000-4000-8000-000000000003',
      changeId: 'repeat-init',
      step: 'review',
      draftDigest: baseRev,
      openQuestion: null,
      nextAction: 'Approve revision',
      updatedAt: '2026-01-15T00:08:00.000Z',
      receipts: {},
    });

    writeJsonAtomicSync(
      'evidence-attempt',
      path.join(dir, 'evidence', 'attempts', '00000000-0000-4000-8000-000000000004.json'),
      {
        schemaVersion: 1,
        attemptId: '00000000-0000-4000-8000-000000000004',
        attemptNumber: 1,
        changeId: 'repeat-init',
        revision: baseRev,
        checkId: 'repeat-init',
        criterionIds: [critA],
        runner: 'local',
        headSha: '0123456789abcdef0123456789abcdef01234567',
        treeDigest: 'a'.repeat(64),
        startedAt: '2026-01-15T00:09:00.000Z',
        finishedAt: '2026-01-15T00:09:01.000Z',
        state: 'passed',
        result: { exitCode: 0, elapsedMs: 1000 },
      },
    );

    const afterNonPlanWrites = computeChangeDigests(dir);
    expect(afterNonPlanWrites.isCompleteAndValid).toBe(true);
    expect(afterNonPlanWrites.revision).toBe(baseRev);
  });
});
