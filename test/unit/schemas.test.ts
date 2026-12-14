import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MissionSpecError } from '../../src/cli/errors.js';
import { SCHEMA_NAMES, parseAndValidateJson } from '../../src/core/schemas.js';
import type { TasksFile } from '../../src/core/types.js';

describe('JSON Schema Draft 2020-12 Validation Suite (P1-T1)', () => {
  const fixturesDir = path.resolve(import.meta.dirname, '../fixtures/schemas');

  it('compiles all 21 bundled v1 schemas without error', () => {
    expect(SCHEMA_NAMES.length).toBe(21);
  });

  it('validates positive schema fixtures and normalizes omitted runner to local in memory without rewriting bytes', () => {
    const configRaw = fs.readFileSync(path.join(fixturesDir, 'valid/config.json'), 'utf8');
    const config = parseAndValidateJson('config', configRaw, '.missionspec/config.json');
    expect(config).toMatchObject({ schemaVersion: 1, repositoryFormatVersion: 1 });

    const reqsRaw = fs.readFileSync(path.join(fixturesDir, 'valid/requirements.json'), 'utf8');
    const reqs = parseAndValidateJson('requirements', reqsRaw, 'requirements.json');
    expect(reqs).toMatchObject({ schemaVersion: 1 });

    const tasksRaw = fs.readFileSync(path.join(fixturesDir, 'valid/tasks.json'), 'utf8');
    const tasks = parseAndValidateJson<TasksFile>('tasks', tasksRaw, 'tasks.json');
    expect(tasks.checks[0]?.runner).toBe('local');
    expect(tasks.checks[1]?.runner).toBe('liftoff');
    // Original file string still omits "runner":"local" on the first check
    expect(tasksRaw).not.toContain('"runner": "local"');
  });

  it('validates all remaining record schemas (canonical-spec, change, approval, progress, evidence, writer, grant, handoffs, checkpoints, journals, diagnose, cli-envelope)', () => {
    const uuid1 = '11111111-1111-4111-8111-111111111111';
    const uuid2 = '22222222-2222-4222-8222-222222222222';
    const sha256 = 'a'.repeat(64);
    const sha1 = 'b'.repeat(40);
    const now = '2026-12-13T12:00:00Z';

    expect(
      parseAndValidateJson(
        'managed-skills',
        JSON.stringify({
          schemaVersion: 1,
          packageVersion: '0.1.0',
          files: [{ path: 'MISSIONSPEC.md', sha256 }],
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'change',
        JSON.stringify({
          schemaVersion: 1,
          id: 'repeat-init',
          title: 'Repeat initialization',
          createdAt: now,
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'canonical-spec',
        JSON.stringify({
          schemaVersion: 1,
          capability: 'installer',
          requirements: [
            {
              id: `R-${uuid1}`,
              title: 'Req title',
              statement: 'Req statement',
              criteria: [
                {
                  id: `AC-${uuid2}`,
                  description: 'Criterion description',
                  evidenceMode: 'runnable',
                  journeyRefs: [{ producerId: 'liftoff', journeyId: 'repeat-init' }],
                },
              ],
            },
          ],
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'approval',
        JSON.stringify({
          schemaVersion: 1,
          changeId: 'repeat-init',
          revision: sha256,
          approvedAt: now,
          actorLabel: 'Developer',
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'progress',
        JSON.stringify({
          schemaVersion: 1,
          changeId: 'repeat-init',
          revision: sha256,
          implementationStarted: {
            firstGrantId: uuid1,
            sourceWorktreeId: uuid2,
            firstRevision: sha256,
            firstGeneration: 1,
            startedAt: now,
          },
          tasks: {
            [`T-${uuid1}`]: {
              state: 'blocked',
              updatedAt: now,
              note: 'Waiting on fixture',
            },
          },
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'evidence-attempt',
        JSON.stringify({
          schemaVersion: 1,
          attemptId: uuid1,
          attemptNumber: 1,
          changeId: 'repeat-init',
          revision: sha256,
          checkId: 'repeat-init',
          criterionIds: [`AC-${uuid2}`],
          runner: 'local',
          headSha: sha1,
          treeDigest: sha256,
          startedAt: now,
          finishedAt: now,
          state: 'passed',
          result: { elapsedMs: 42, exitCode: 0, logDigest: sha256 },
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'evidence-attestation',
        JSON.stringify({
          schemaVersion: 1,
          recordId: uuid1,
          sequence: 1,
          changeId: 'repeat-init',
          revision: sha256,
          criterionId: `AC-${uuid2}`,
          method: 'manual',
          outcome: 'passed',
          recordedAt: now,
          headSha: sha1,
          treeDigest: sha256,
          actorLabel: 'Developer',
          reason: 'Verified manually in clean worktree',
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'writer',
        JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: uuid1,
          generation: 1,
          owner: {
            changeId: 'repeat-init',
            sessionId: uuid2,
            host: 'copilot',
            revision: sha256,
            sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
            editState: 'active',
            acquiredAt: now,
          },
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'grant-receipt',
        JSON.stringify({
          schemaVersion: 1,
          transactionId: uuid1,
          claimKind: 'first',
          grantId: uuid2,
          sourceWorktreeId: uuid1,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
          generation: 1,
          changeId: 'repeat-init',
          revision: sha256,
          receiverHost: 'copilot',
          receiverSessionId: uuid2,
          issuedAt: now,
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'handoffs',
        JSON.stringify({
          schemaVersion: 1,
          sourceWorktreeId: uuid1,
          entries: {
            'repeat-init': {
              checkpointId: uuid2,
              revision: sha256,
              writerGeneration: 1,
              savedHead: sha1,
              sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
              requiresReapproval: false,
              protectedPaths: ['src/index.ts'],
              taskPaths: ['src/index.ts'],
            },
          },
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'checkpoint',
        JSON.stringify({
          schemaVersion: 1,
          kind: 'implement',
          checkpointId: uuid1,
          changeId: 'repeat-init',
          revision: sha256,
          observedDraftDigest: sha256,
          requiresReapproval: false,
          sourceWorktreeId: uuid2,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
          writerGeneration: 1,
          taskCursor: `T-${uuid1}`,
          headSha: sha1,
          indexLayer: {
            'src/index.ts': {
              present: true,
              entries: [{ stage: 0, mode: '100644', oid: sha1 }],
            },
          },
          workingLayer: {
            'src/index.ts': { kind: 'regular', mode: '100644', sha256 },
          },
          createdAt: now,
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'planning-checkpoint',
        JSON.stringify({
          schemaVersion: 1,
          kind: 'planning',
          checkpointId: uuid1,
          changeId: 'repeat-init',
          step: 'draft',
          draftDigest: sha256,
          openQuestion: null,
          nextAction: 'Add task breakdown',
          updatedAt: now,
          receipts: {},
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'discovery-checkpoint',
        JSON.stringify({
          schemaVersion: 1,
          kind: 'discovery',
          topicId: uuid1,
          checkpointId: uuid2,
          title: 'Installer investigation',
          updatedAt: now,
          question: 'How does repeat-init handle edited skills?',
          findings: ['Preserves edited files'],
          openQuestions: [],
          evidenceRefs: [],
          nextAction: 'Create draft repeat-init',
          receipts: {},
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'pending-planning',
        JSON.stringify({
          schemaVersion: 1,
          state: 'pending',
          requestId: uuid1,
          operation: 'draft',
          targetId: 'repeat-init',
          sourceWorktreeId: uuid2,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
          expectedCheckpointId: null,
          nextAction: 'Continue draft',
          payloadDigest: sha256,
          rawRequest: { step: 'draft' },
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'init-journal',
        JSON.stringify({
          schemaVersion: 1,
          operation: 'init',
          transactionFormatVersion: 1,
          transactionId: uuid1,
          sourceWorktreeId: uuid2,
          candidateDigest: sha256,
          selectedFamilies: ['copilot'],
          entries: [
            {
              path: 'MISSIONSPEC.md',
              operation: 'create',
              priorOwnership: 'absent',
              priorHash: null,
              targetHash: sha256,
              state: 'planned',
            },
          ],
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'transaction-journal',
        JSON.stringify({
          schemaVersion: 1,
          transactionFormatVersion: 1,
          transactionId: uuid1,
          operation: 'claim',
          claimKind: 'first',
          changeId: 'repeat-init',
          revision: sha256,
          phase: 'prepared',
          sourceWorktreeId: uuid2,
          sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
          expectedOwner: null,
          expectedGeneration: 0,
          entries: [],
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'diagnose',
        JSON.stringify({
          schemaVersion: 1,
          mode: 'diagnose',
          question: 'Why did the check fail?',
          repositoryRef: 'voyager163/missionspec',
          observedTree: sha256,
        }),
      ),
    ).toBeTruthy();

    expect(
      parseAndValidateJson(
        'cli-envelope',
        JSON.stringify({
          schemaVersion: 1,
          command: 'status',
          ok: true,
          data: {},
          errors: [],
        }),
      ),
    ).toBeTruthy();
  });

  it('rejects unsupported schemaVersion, repositoryFormatVersion, and transactionFormatVersion with SCHEMA_UNSUPPORTED (A26)', () => {
    const unsupportedConfig = fs.readFileSync(
      path.join(fixturesDir, 'invalid/config-unsupported-version.json'),
      'utf8',
    );
    try {
      parseAndValidateJson('config', unsupportedConfig, '.missionspec/config.json');
      expect.fail('Expected SCHEMA_UNSUPPORTED');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('SCHEMA_UNSUPPORTED');
    }

    try {
      parseAndValidateJson(
        'config',
        JSON.stringify({ schemaVersion: 1, repositoryFormatVersion: 2, hosts: ['copilot'] }),
      );
      expect.fail('Expected SCHEMA_UNSUPPORTED');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('SCHEMA_UNSUPPORTED');
    }

    try {
      parseAndValidateJson(
        'transaction-journal',
        JSON.stringify({
          schemaVersion: 1,
          transactionFormatVersion: 99,
          transactionId: '11111111-1111-4111-8111-111111111111',
        }),
      );
      expect.fail('Expected SCHEMA_UNSUPPORTED');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('SCHEMA_UNSUPPORTED');
    }
  });

  it('rejects unknown fields, duplicate keys, duplicate managed-skills paths, and blocked task without note', () => {
    const unknownFieldRaw = fs.readFileSync(
      path.join(fixturesDir, 'invalid/config-unknown-field.json'),
      'utf8',
    );
    try {
      parseAndValidateJson('config', unknownFieldRaw);
      expect.fail('Expected SCHEMA_VALIDATION_FAILED');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('SCHEMA_VALIDATION_FAILED');
    }

    const dupKeyRaw = fs.readFileSync(
      path.join(fixturesDir, 'invalid/change-duplicate-key.json'),
      'utf8',
    );
    try {
      parseAndValidateJson('change', dupKeyRaw);
      expect.fail('Expected DUPLICATE_JSON_KEY');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('DUPLICATE_JSON_KEY');
    }

    const sha256 = 'a'.repeat(64);
    try {
      parseAndValidateJson(
        'managed-skills',
        JSON.stringify({
          schemaVersion: 1,
          packageVersion: '0.1.0',
          files: [
            { path: 'MISSIONSPEC.md', sha256 },
            { path: 'MISSIONSPEC.md', sha256 },
          ],
        }),
      );
      expect.fail('Expected duplicate path rejection');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('SCHEMA_VALIDATION_FAILED');
    }

    try {
      parseAndValidateJson(
        'progress',
        JSON.stringify({
          schemaVersion: 1,
          changeId: 'repeat-init',
          revision: sha256,
          tasks: {
            'T-11111111-1111-4111-8111-111111111111': {
              state: 'blocked',
              updatedAt: '2026-12-13T12:00:00Z',
            },
          },
        }),
      );
      expect.fail('Expected blocked task without note to fail');
    } catch (err) {
      expect((err as MissionSpecError).code).toBe('SCHEMA_VALIDATION_FAILED');
    }
  });
});
