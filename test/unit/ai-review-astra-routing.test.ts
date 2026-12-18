import { describe, expect, it } from 'vitest';
import {
  type ReviewArtifact,
  classifyPullRequestRisk,
  loadReviewPolicy,
  verifyAiReviewGate,
} from '../../scripts/verify-ai-review-gate.mjs';

describe('Astra 6.3 staged rollout', () => {
  const policy = loadReviewPolicy();
  const deployment = 'gpt-6-3-astra';

  it('records the verified Azure model without claiming its proposed deployment is provisioned', () => {
    expect(policy.azureFoundry.stagedDeployments).toEqual({
      [deployment]: {
        modelId: 'gpt-6.3-astra',
        modelVersion: '2026-12-11',
        sku: 'DataZoneStandard',
        capacity: 250,
        provisioned: false,
      },
    });
    expect(policy.azureFoundry.deployments).not.toHaveProperty(deployment);
  });

  it('keeps the Sol primary and Astra 6.2 verifier/high-tier routes active across all risk tiers', () => {
    expect(policy.azureFoundry.tierRouting).toEqual({
      low: {
        primaryDeployment: 'gpt-6-2-sol',
        reasoningEffort: 'medium',
        verifyDeployment: 'gpt-6-2-astra',
        verifyEffort: 'high',
      },
      medium: {
        primaryDeployment: 'gpt-6-2-sol',
        reasoningEffort: 'high',
        verifyDeployment: 'gpt-6-2-astra',
        verifyEffort: 'high',
      },
      high: {
        primaryDeployment: 'gpt-6-2-astra',
        reasoningEffort: 'high',
        verifyDeployment: 'gpt-6-2-astra',
        verifyEffort: 'high',
      },
    });
    for (const [path, tier, primary, verifier] of [
      ['docs/getting-started.md', 'low', 'gpt-6-2-sol', 'gpt-6-2-astra'],
      ['src/core/planner.ts', 'medium', 'gpt-6-2-sol', 'gpt-6-2-astra'],
      ['.github/review-policy/policy.json', 'high', 'gpt-6-2-astra', 'gpt-6-2-astra'],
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

  it('rejects an unprovisioned staged deployment at the high-risk gate without changing human approval', () => {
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
      deployment,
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
      `Risk tier "high" requires deployment "gpt-6-2-astra", but artifact used "${deployment}".`,
    );
    expect(
      verifyAiReviewGate({ ...gate, artifact: { ...artifact, deployment: 'gpt-6-2-astra' } })
        .allowed,
    ).toBe(true);
    expect(
      verifyAiReviewGate({
        ...gate,
        humanApproved: false,
        artifact: { ...artifact, deployment: 'gpt-6-2-astra' },
      }).allowed,
    ).toBe(false);
  });
});
