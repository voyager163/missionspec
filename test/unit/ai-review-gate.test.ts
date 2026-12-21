import { describe, expect, it } from 'vitest';
import {
  type ReviewArtifact,
  classifyPullRequestRisk,
  loadReviewPolicy,
  verifyAiReviewGate,
} from '../../scripts/verify-ai-review-gate.mjs';

describe('AI Review Gate & rg-starfleet-shared Routing (P5-T1)', () => {
  const policy = loadReviewPolicy();
  const repo = 'voyager163/missionspec';
  const prNumber = 42;
  const headSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

  function makeCleanArtifact(overrides: Partial<ReviewArtifact> = {}): ReviewArtifact {
    return {
      schemaVersion: 1,
      repository: repo,
      prNumber,
      headSha,
      policyVersion: policy.policyVersion,
      round: 1,
      status: 'completed',
      endpointName: 'aif-starfleet-review',
      deployment: 'gpt-6-2-sol',
      reasoningEffort: 'medium',
      durationMs: 1200,
      summary: 'Clean documentation update.',
      coverage: {
        filesReviewed: ['docs/getting-started.md'],
      },
      findings: [],
      ...overrides,
    };
  }

  it('pins subscription a9f1c4d5-fea2-4e3c-bedd-1f28d406a2bd and rg-starfleet-shared in policy.json', () => {
    expect(policy.azureFoundry.subscriptionId).toBe('a9f1c4d5-fea2-4e3c-bedd-1f28d406a2bd');
    expect(policy.azureFoundry.resourceGroup).toBe('rg-starfleet-shared');
    expect(policy.azureFoundry.primaryEndpoint.name).toBe('aif-starfleet-review');
    expect(policy.azureFoundry.fallbackEndpoints[0]?.name).toBe('aif-starfleet-review-us');
  });

  it('allows a clean low-risk diff reviewed by gpt-6-2-sol on aif-starfleet-review or fallback aif-starfleet-review-us', () => {
    const resPrimary = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['docs/getting-started.md'],
      artifact: makeCleanArtifact(),
    });
    expect(resPrimary.allowed).toBe(true);
    expect(resPrimary.riskTier).toBe('low');

    // Qualified fallback route (aif-starfleet-review-us in eastus) also passes
    const resFallback = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['docs/getting-started.md'],
      artifact: makeCleanArtifact({ endpointName: 'aif-starfleet-review-us' }),
    });
    expect(resFallback.allowed).toBe(true);
  });

  it('blocks faulty diffs with confirmed high/critical findings until fixed or dismissed by an authorized human for the exact headSha', () => {
    const faultyArtifact = makeCleanArtifact({
      coverage: { filesReviewed: ['src/core/planner.ts'] },
      findings: [
        {
          id: 'F-101',
          severity: 'high',
          file: 'src/core/planner.ts',
          line: 88,
          title: 'Missing cycle check on disconnected subgraph',
          evidence: 'A disconnected cycle is skipped.',
          verification: {
            deployment: 'gpt-6-3-astra',
            outcome: 'confirmed',
            rationale: 'Confirmed on line 88.',
          },
        },
      ],
    });

    const blocked = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['src/core/planner.ts'],
      artifact: faultyArtifact,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reasons.some((r) => r.includes('F-101'))).toBe(true);

    // Human dismissal bound to the exact headSha and a non-blank reason unblocks
    const dismissed = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['src/core/planner.ts'],
      artifact: faultyArtifact,
      humanDismissals: {
        'F-101': {
          headSha,
          actor: 'voyager163',
          reason: 'Kahn topological sort visits all inDegree entries in taskById.',
        },
      },
    });
    expect(dismissed.allowed).toBe(true);
  });

  it('blocks missing, stale, forged, incomplete, unavailable, or >3 round artifacts', () => {
    // Missing artifact
    expect(
      verifyAiReviewGate({
        policy,
        expectedRepository: repo,
        expectedPrNumber: prNumber,
        expectedHeadSha: headSha,
        changedFiles: ['docs/getting-started.md'],
        artifact: null,
      }).allowed,
    ).toBe(false);

    // Stale headSha
    expect(
      verifyAiReviewGate({
        policy,
        expectedRepository: repo,
        expectedPrNumber: prNumber,
        expectedHeadSha: headSha,
        changedFiles: ['docs/getting-started.md'],
        artifact: makeCleanArtifact({ headSha: 'f'.repeat(40) }),
      }).allowed,
    ).toBe(false);

    // Provider unavailable
    expect(
      verifyAiReviewGate({
        policy,
        expectedRepository: repo,
        expectedPrNumber: prNumber,
        expectedHeadSha: headSha,
        changedFiles: ['docs/getting-started.md'],
        artifact: makeCleanArtifact({ status: 'unavailable' }),
      }).allowed,
    ).toBe(false);

    // Round > 3 without human escalation
    expect(
      verifyAiReviewGate({
        policy,
        expectedRepository: repo,
        expectedPrNumber: prNumber,
        expectedHeadSha: headSha,
        changedFiles: ['docs/getting-started.md'],
        artifact: makeCleanArtifact({ round: 4 }),
      }).allowed,
    ).toBe(false);
  });

  it('blocks unavailable independent evidence without allowing a dismissal to turn it into a refutation', () => {
    const artifact = makeCleanArtifact({
      coverage: { filesReviewed: ['src/core/planner.ts'] },
      findings: [
        {
          id: 'F-UNAVAILABLE',
          severity: 'high',
          file: 'src/core/planner.ts',
          line: 88,
          title: 'Evidence unavailable',
          evidence: 'The finding file diff was not available.',
          verification: {
            deployment: 'gpt-6-3-astra',
            outcome: 'unavailable',
            rationale: 'Finding file diff unavailable for "src/core/planner.ts".',
          },
        },
      ],
    });
    const result = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['src/core/planner.ts'],
      artifact,
      humanDismissals: {
        'F-UNAVAILABLE': { headSha, actor: 'voyager163', reason: 'Not a verified refutation.' },
      },
    });
    expect(result.allowed).toBe(false);
    expect(result.reasons).toContain(
      'Blocking high finding "F-UNAVAILABLE" has unavailable independent verification evidence: Finding file diff unavailable for "src/core/planner.ts".',
    );
  });

  it('routes high-risk paths and reviewer-policy changes to gpt-6-3-astra and requires human approval', () => {
    const risk = classifyPullRequestRisk(['.github/review-policy/policy.json'], policy);
    expect(risk.tier).toBe('high');
    expect(risk.touchesReviewerPolicyOrWorkflows).toBe(true);
    expect(risk.requiresHumanApproval).toBe(true);
    expect(risk.expectedDeployment).toBe('gpt-6-3-astra');

    // Blocked if reviewed by gpt-6-2-sol instead of gpt-6-3-astra or if humanApproved is false
    const blockedNoHuman = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['.github/review-policy/policy.json'],
      artifact: makeCleanArtifact({
        deployment: 'gpt-6-3-astra',
        coverage: { filesReviewed: ['.github/review-policy/policy.json'] },
      }),
      humanApproved: false,
    });
    expect(blockedNoHuman.allowed).toBe(false);

    // Allowed when reviewed by gpt-6-3-astra AND approved by an accountable human bound to exact headSha
    const allowedWithHuman = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['.github/review-policy/policy.json'],
      artifact: makeCleanArtifact({
        deployment: 'gpt-6-3-astra',
        coverage: { filesReviewed: ['.github/review-policy/policy.json'] },
      }),
      humanApproved: true,
      humanApprovalRecord: { headSha, actor: 'voyager163' },
    });
    expect(allowedWithHuman.allowed).toBe(true);

    // Blocked when humanApprovalRecord is bound to an older/different headSha (F-003)
    const blockedStaleHuman = verifyAiReviewGate({
      policy,
      expectedRepository: repo,
      expectedPrNumber: prNumber,
      expectedHeadSha: headSha,
      changedFiles: ['.github/review-policy/policy.json'],
      artifact: makeCleanArtifact({
        deployment: 'gpt-6-3-astra',
        coverage: { filesReviewed: ['.github/review-policy/policy.json'] },
      }),
      humanApproved: true,
      humanApprovalRecord: { headSha: '0'.repeat(40), actor: 'voyager163' },
    });
    expect(blockedStaleHuman.allowed).toBe(false);
  });

  it('fits file diffs within an 850000-character primary budget and keeps later fitting files', async () => {
    const reviewModule = new URL('../../scripts/ai-code-review.mjs', import.meta.url).href;
    const { collectReviewDiff } = await import(reviewModule);
    const fileDiffs = new Map([
      ['src/first.ts', 'a'.repeat(500000)],
      ['src/large.ts', 'b'.repeat(350000)],
      ['test/last.ts', 'c'.repeat(349999)],
      ['docs/overflow.md', 'dd'],
    ]);
    const requestedFiles: string[] = [];

    const result = collectReviewDiff(
      [...fileDiffs.keys(), 'assets/image.png', 'assets/font.ttf', 'pnpm-lock.yaml'],
      (file: string) => {
        requestedFiles.push(file);
        const diff = fileDiffs.get(file);
        if (diff === undefined) throw new Error(`Unexpected diff: ${file}`);
        return diff;
      },
    );

    expect(requestedFiles).toEqual([...fileDiffs.keys()]);
    expect(result.diffText).toBe(
      `${fileDiffs.get('src/first.ts')}\n${fileDiffs.get('test/last.ts')}`,
    );
    expect(result.diffText).toHaveLength(850000);
    expect(result.omittedDiffBodies).toEqual([
      'src/large.ts (350000 chars omitted after budget)',
      'docs/overflow.md (2 chars omitted after budget)',
      'assets/image.png (binary asset)',
      'assets/font.ttf (binary asset)',
      'pnpm-lock.yaml (generated lockfile)',
    ]);
  });

  it('preserves the 807276-character r52 feature diff and measures the remaining collection headroom', async () => {
    const reviewModule = new URL('../../scripts/ai-code-review.mjs', import.meta.url).href;
    const { collectReviewDiff, runAiCodeReview } = await import(reviewModule);
    const featureFiles = ['src/core/planner.ts', 'scripts/run-qualification.mjs'] as const;
    const changedFiles = [...featureFiles, 'pnpm-lock.yaml'];
    const featureDiffs = new Map<string, string>([
      [featureFiles[0], 'a'.repeat(500000)],
      [featureFiles[1], 'b'.repeat(307275)],
    ]);
    const readFeatureDiff = (file: string) => {
      const diff = featureDiffs.get(file);
      if (diff === undefined) throw new Error(`Unexpected diff: ${file}`);
      return diff;
    };
    const collected = collectReviewDiff(changedFiles, readFeatureDiff);
    expect(collected.diffText).toHaveLength(807276);
    expect(collected.omittedDiffBodies).toEqual(['pnpm-lock.yaml (generated lockfile)']);

    const extraFile = 'test/r52.ts';
    const readWithExtra = (extraLength: number) => (file: string) =>
      file === extraFile ? 'c'.repeat(extraLength) : readFeatureDiff(file);
    expect(
      collectReviewDiff([...changedFiles, extraFile], readWithExtra(42723)),
    ).toEqual({
      diffText: `${collected.diffText}\n${'c'.repeat(42723)}`,
      omittedDiffBodies: collected.omittedDiffBodies,
    });
    expect(
      collectReviewDiff([...changedFiles, extraFile], readWithExtra(42724)),
    ).toEqual({
      diffText: collected.diffText,
      omittedDiffBodies: [
        ...collected.omittedDiffBodies,
        'test/r52.ts (42724 chars omitted after budget)',
      ],
    });

    const requests: string[] = [];
    const artifact = await runAiCodeReview({
      repository: repo,
      prNumber,
      baseSha: headSha,
      headSha,
      changedFiles,
      diffText: collected.diffText,
      omittedDiffBodies: collected.omittedDiffBodies,
      bearerToken: 'test-token',
      callModel: async ({ userContent }: { userContent: string }) => {
        requests.push(userContent);
        return { summary: 'Reviewed feature diff', findings: [] };
      },
    });
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]!)).toMatchObject({
      changedFiles,
      diff: collected.diffText,
      omittedDiffBodies: collected.omittedDiffBodies,
    });
    expect(artifact.coverage).toEqual({
      filesReviewed: changedFiles,
      omittedDiffBodies: collected.omittedDiffBodies,
    });
  });

  it('collects a file at the primary budget and omits a file one character over it', async () => {
    const reviewModule = new URL('../../scripts/ai-code-review.mjs', import.meta.url).href;
    const { collectReviewDiff } = await import(reviewModule);
    const exact = 'a'.repeat(850000);
    const overflow = 'b'.repeat(850001);

    expect(
      collectReviewDiff(['src/exact.ts', 'src/overflow.ts'], (file: string) =>
        file === 'src/exact.ts' ? exact : overflow,
      ),
    ).toEqual({
      diffText: exact,
      omittedDiffBodies: ['src/overflow.ts (850001 chars omitted after budget)'],
    });
    expect(
      collectReviewDiff(['src/first.ts', 'src/last.ts'], (file: string) =>
        file === 'src/first.ts' ? 'a'.repeat(849999) : 'b',
      ),
    ).toEqual({
      diffText: 'a'.repeat(849999),
      omittedDiffBodies: ['src/last.ts (1 chars omitted after budget)'],
    });
    expect(
      collectReviewDiff(['src/first.ts', 'src/last.ts'], (file: string) =>
        file === 'src/first.ts' ? 'a'.repeat(849998) : 'b',
      ),
    ).toEqual({
      diffText: `${'a'.repeat(849998)}\nb`,
      omittedDiffBodies: [],
    });
  });

  it('uses protected primary budgets and keeps the independent verification cap separate', async () => {
    const reviewModule = new URL('../../scripts/ai-code-review.mjs', import.meta.url).href;
    const { collectReviewDiff, runAiCodeReview } = await import(reviewModule);
    expect(policy.policyVersion).toBe('2026-12-21.6');
    expect(policy.reviewBudgets).toEqual({
      primaryCollectionChars: 850000,
      primaryPromptChars: 880000,
      independentVerificationChars: 120000,
    });
    const custom = {
      ...policy,
      reviewBudgets: {
        ...policy.reviewBudgets,
        primaryCollectionChars: 12,
        primaryPromptChars: 9,
      },
    };
    const diff = 'a'.repeat(15);
    expect(collectReviewDiff(['src/exact.ts'], () => diff, custom)).toEqual({
      diffText: '',
      omittedDiffBodies: ['src/exact.ts (15 chars omitted after budget)'],
    });
    expect(collectReviewDiff(['src/exact.ts'], () => diff.slice(0, 12), custom)).toEqual({
      diffText: diff.slice(0, 12),
      omittedDiffBodies: [],
    });
    let primary = '';
    await runAiCodeReview({
      policy: custom,
      repository: repo,
      prNumber,
      baseSha: headSha,
      headSha,
      changedFiles: ['src/exact.ts'],
      diffText: diff,
      bearerToken: 'test-token',
      callModel: async ({ userContent }: { userContent: string }) => {
        primary = userContent;
        return { summary: 'Reviewed diff', findings: [] };
      },
    });
    expect(JSON.parse(primary).diff).toBe(diff.slice(0, 9));
  });

  it('sends up to 880000 primary diff characters and independently verifies high and critical findings with 120000', async () => {
    const reviewModule = new URL('../../scripts/ai-code-review.mjs', import.meta.url).href;
    const { runAiCodeReview } = await import(reviewModule);
    const calls: Array<{ deployment: string; effort: string; userContent: string }> = [];
    const file = 'scripts/ai-code-review.mjs';
    const header = `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -0,0 +1,2200 @@\n`;
    const lines = Array.from(
      { length: 2200 },
      (_, index) => `+${index === 0 ? 'TARGET' : 'line'}${'x'.repeat(400)}`,
    );
    const diff = header + lines.join('\n') + '\n';
    expect(diff.length).toBeGreaterThan(880000);

    const artifact = await runAiCodeReview({
      repository: repo,
      prNumber,
      baseSha: headSha,
      headSha,
      changedFiles: [file],
      diffText: diff,
      omittedDiffBodies: ['docs/example.md (binary asset)'],
      bearerToken: 'test-token',
      callModel: async (request: { deployment: string; effort: string; userContent: string }) => {
        calls.push(request);
        if (calls.length === 1) {
          return {
            summary: 'Reviewed diff',
            findings: [
              { id: 'F-HIGH', severity: 'high', file, line: 1 },
              { id: 'F-CRITICAL', severity: 'critical', file, line: 1 },
              { id: 'F-LOW', severity: 'low', file, line: 1 },
            ],
          };
        }
        return { outcome: 'confirmed', rationale: 'Supported by the diff.' };
      },
    });

    expect(calls).toHaveLength(3);
    expect(calls[0]?.deployment).toBe('gpt-6-3-astra');
    expect(calls[0]?.effort).toBe('high');
    expect(JSON.parse(calls[0]!.userContent).diff).toHaveLength(880000);
    expect(JSON.parse(calls[0]!.userContent)).toMatchObject({
      changedFiles: ['scripts/ai-code-review.mjs'],
      omittedDiffBodies: ['docs/example.md (binary asset)'],
      diff: diff.slice(0, 880000),
    });
    for (const [index, severity] of ['high', 'critical'].entries()) {
      const request = calls[index + 1]!;
      expect(request.deployment).toBe('gpt-6-3-astra');
      expect(request.effort).toBe('high');
      expect(JSON.parse(request.userContent).diff.length).toBeLessThanOrEqual(120000);
      expect(JSON.parse(request.userContent).diff.length).toBeGreaterThan(119000);
      expect(JSON.parse(request.userContent)).toMatchObject({
        finding: { id: `F-${severity.toUpperCase()}`, severity, file, line: 1 },
      });
      expect(JSON.parse(request.userContent).diff.startsWith(header)).toBe(true);
      expect(JSON.parse(request.userContent).diff).toContain('+TARGET');
    }
    expect(artifact.coverage.omittedDiffBodies).toEqual(['docs/example.md (binary asset)']);
    expect(artifact.findings).toEqual([
      {
        id: 'F-HIGH',
        severity: 'high',
        file,
        line: 1,
        verification: {
          deployment: 'gpt-6-3-astra',
          outcome: 'confirmed',
          rationale: 'Supported by the diff.',
        },
      },
      {
        id: 'F-CRITICAL',
        severity: 'critical',
        file,
        line: 1,
        verification: {
          deployment: 'gpt-6-3-astra',
          outcome: 'confirmed',
          rationale: 'Supported by the diff.',
        },
      },
      { id: 'F-LOW', severity: 'low', file, line: 1 },
    ]);
  });
});
