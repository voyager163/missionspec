import { describe, expect, it } from 'vitest';
import {
  type ReviewArtifact,
  classifyPullRequestRisk,
  loadReviewPolicy,
  verifyAiReviewGate,
} from '../../scripts/verify-ai-review-gate.mjs';

describe('Astra 6.3 rollout', () => {
  const policy = loadReviewPolicy();
  const deployment = 'gpt-6-3-astra';

  it('records the qualified Azure model and retains Astra 6.2 as an explicit manual rollback', () => {
    expect(policy.azureFoundry.deployments[deployment]).toEqual({
      modelId: 'gpt-6.3-astra',
      modelVersion: '2026-12-11',
      sku: 'DataZoneStandard',
      capacity: 250,
    });
    expect(policy.azureFoundry.rollbackDeployment).toBe('gpt-6-2-astra');
    expect(policy.azureFoundry.deployments['gpt-6-2-astra']).toEqual({
      modelId: 'gpt-6.2-astra',
      modelVersion: '2026-11-17',
      sku: 'DataZoneStandard',
      capacity: 250,
    });
  });

  it('keeps the Sol primary and routes every Astra verifier/high-tier route to 6.3', () => {
    expect(policy.azureFoundry.tierRouting).toEqual({
      low: {
        primaryDeployment: 'gpt-6-2-sol',
        reasoningEffort: 'medium',
        verifyDeployment: deployment,
        verifyEffort: 'high',
      },
      medium: {
        primaryDeployment: 'gpt-6-2-sol',
        reasoningEffort: 'high',
        verifyDeployment: deployment,
        verifyEffort: 'high',
      },
      high: {
        primaryDeployment: deployment,
        reasoningEffort: 'high',
        verifyDeployment: deployment,
        verifyEffort: 'high',
      },
    });
    for (const [path, tier, primary, verifier] of [
      ['docs/getting-started.md', 'low', 'gpt-6-2-sol', deployment],
      ['src/core/planner.ts', 'medium', 'gpt-6-2-sol', deployment],
      ['.github/review-policy/policy.json', 'high', deployment, deployment],
    ] as const) {
      expect(classifyPullRequestRisk([path], policy)).toMatchObject({
        tier,
        expectedDeployment: primary,
        verifyDeployment: verifier,
      });
    }
    expect(policy.azureFoundry.fallbackEndpoints.map((endpoint) => endpoint.name)).toEqual([
      'aif-starfleet-review-us',
    ]);
  });

  it('rejects automatic rollback at the high-risk gate without changing human approval', () => {
    const headSha = 'a'.repeat(40);
    const changedFiles = ['.github/review-policy/policy.json'];
    const artifact: ReviewArtifact = {
      schemaVersion: 1,
      repository: 'voyager163/missionspec',
      prNumber: 42,
      headSha,
      policyVersion: policy.policyVersion,
      round: 1,
      status: 'completed',
      endpointName: 'aif-starfleet-review',
      deployment: 'gpt-6-2-astra',
      reasoningEffort: 'high',
      durationMs: 1,
      summary: 'Clean policy update.',
      coverage: { filesReviewed: changedFiles },
      findings: [],
    };
    const gate = {
      policy,
      expectedRepository: artifact.repository,
      expectedPrNumber: artifact.prNumber,
      expectedHeadSha: headSha,
      changedFiles,
      humanApproved: true,
      humanApprovalRecord: { headSha, actor: 'voyager163' },
    };

    expect(verifyAiReviewGate({ ...gate, artifact }).reasons).toContain(
      `Risk tier "high" requires deployment "${deployment}", but artifact used "gpt-6-2-astra".`,
    );
    expect(verifyAiReviewGate({ ...gate, artifact: { ...artifact, deployment } }).allowed).toBe(
      true,
    );
    expect(
      verifyAiReviewGate({
        ...gate,
        humanApproved: false,
        artifact: { ...artifact, deployment },
      }).allowed,
    ).toBe(false);
  });
});
