export interface ReviewPolicy {
  schemaVersion: number;
  policyVersion: string;
  repository: string;
  maxRounds: number;
  timeoutMinutes: number;
  blockingSeverities: string[];
  riskClassification: {
    highRiskPaths: string[];
    mediumRiskPaths: string[];
    lowRiskPaths: string[];
    requireHumanApprovalOnTiers: string[];
    escalateMediumOnUnresolvedMediumFinding: boolean;
  };
  azureFoundry: {
    subscriptionId: string;
    subscriptionName: string;
    resourceGroup: string;
    managedIdentity: {
      name: string;
      clientId: string;
      tenantId: string;
      githubEnvironment: string;
      tokenScope: string;
    };
    primaryEndpoint: {
      name: string;
      region: string;
      baseUrl: string;
      apiPath: string;
    };
    fallbackEndpoints: Array<{
      name: string;
      region: string;
      baseUrl: string;
      apiPath: string;
    }>;
    deployments: Record<string, unknown>;
    stagedDeployments?: Record<
      string,
      {
        modelId: string;
        modelVersion: string;
        sku: string;
        capacity: number;
        provisioned: boolean;
      }
    >;
    tierRouting: Record<
      'low' | 'medium' | 'high',
      {
        primaryDeployment: string;
        reasoningEffort: string;
        verifyDeployment: string;
        verifyEffort: string;
      }
    >;
  };
}

export interface RiskClassificationResult {
  tier: 'low' | 'medium' | 'high';
  matchedHigh: string[];
  matchedMedium: string[];
  touchesReviewerPolicyOrWorkflows: boolean;
  requiresHumanApproval: boolean;
  expectedDeployment: string;
  expectedEffort: string;
  verifyDeployment: string;
}

export interface ReviewFinding {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  file: string;
  line?: number;
  title: string;
  evidence: string;
  remediation?: string;
  verification?: {
    deployment: string;
    outcome: 'confirmed' | 'refuted';
    rationale: string;
  };
}

export interface ReviewArtifact {
  schemaVersion: 1;
  repository: string;
  prNumber: number;
  headSha: string;
  policyVersion: string;
  round: number;
  status: 'completed' | 'failed' | 'unavailable' | 'incomplete';
  endpointName: string;
  deployment: string;
  reasoningEffort: string;
  durationMs: number;
  summary: string;
  coverage: {
    filesReviewed: string[];
    omittedDiffBodies?: string[];
  };
  findings: ReviewFinding[];
}

export interface GateVerificationResult {
  allowed: boolean;
  status: string;
  riskTier?: 'low' | 'medium' | 'high';
  requiresHumanApproval?: boolean;
  reasons: string[];
}

export function loadReviewPolicy(policyPath?: string): ReviewPolicy;
export function classifyPullRequestRisk(
  changedFiles: readonly string[],
  policy: ReviewPolicy,
): RiskClassificationResult;
export function verifyAiReviewGate(input: {
  policy: ReviewPolicy;
  expectedRepository: string;
  expectedPrNumber: number;
  expectedHeadSha: string;
  changedFiles: readonly string[];
  artifact: ReviewArtifact | null;
  humanApproved?: boolean;
  humanApprovalRecord?: { headSha: string; actor: string } | null;
  humanDismissals?: Record<
    string,
    { headSha: string; actor: string; reason: string }
  >;
}): GateVerificationResult;
