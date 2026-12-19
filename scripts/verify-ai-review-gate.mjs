import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultPolicyPath = path.resolve(__dirname, '../.github/review-policy/policy.json');

export function loadReviewPolicy(policyPath = defaultPolicyPath) {
  return JSON.parse(fs.readFileSync(policyPath, 'utf8'));
}

function matchesGlobPattern(filePath, pattern) {
  const posix = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -3);
    return posix === prefix || posix.startsWith(`${prefix}/`);
  }
  if (pattern.startsWith('*.')) {
    const ext = pattern.slice(1);
    return !posix.includes('/') && posix.endsWith(ext);
  }
  return posix === pattern;
}

/**
 * Classifies PR risk tier ('low' | 'medium' | 'high') from the changed file paths
 * against the protected base policy. Any touch to `.github/review-policy/**` or `.github/workflows/**`
 * is always classified as `'high'` and flagged as `touchesReviewerPolicyOrWorkflows: true`.
 */
export function classifyPullRequestRisk(changedFiles, policy) {
  const highPatterns = policy.riskClassification?.highRiskPaths ?? [];
  const mediumPatterns = policy.riskClassification?.mediumRiskPaths ?? [];

  const matchedHigh = [];
  const matchedMedium = [];
  let touchesReviewerPolicyOrWorkflows = false;

  for (const file of changedFiles) {
    const posix = file.replace(/\\/g, '/');
    if (
      posix.startsWith('.github/review-policy/') ||
      posix.startsWith('.github/workflows/') ||
      posix === 'scripts/ai-code-review.mjs' ||
      posix === 'scripts/verify-ai-review-gate.mjs'
    ) {
      touchesReviewerPolicyOrWorkflows = true;
    }
    if (highPatterns.some((p) => matchesGlobPattern(posix, p))) {
      matchedHigh.push(posix);
    } else if (mediumPatterns.some((p) => matchesGlobPattern(posix, p))) {
      matchedMedium.push(posix);
    }
  }

  const tier = matchedHigh.length > 0 ? 'high' : matchedMedium.length > 0 ? 'medium' : 'low';
  const route = policy.azureFoundry.tierRouting[tier];
  const requiresHumanApproval =
    touchesReviewerPolicyOrWorkflows ||
    (policy.riskClassification?.requireHumanApprovalOnTiers ?? ['high']).includes(tier);

  return {
    tier,
    matchedHigh,
    matchedMedium,
    touchesReviewerPolicyOrWorkflows,
    requiresHumanApproval,
    expectedDeployment: route.primaryDeployment,
    expectedEffort: route.reasoningEffort,
    verifyDeployment: route.verifyDeployment,
  };
}

/**
 * Deterministically evaluates a review artifact + human dispositions against the protected
 * review policy and current PR context (`repository`, `prNumber`, `headSha`, `changedFiles`).
 */
export function verifyAiReviewGate({
  policy,
  expectedRepository,
  expectedPrNumber,
  expectedHeadSha,
  changedFiles,
  artifact,
  humanApproved = false,
  humanApprovalRecord = null,
  humanDismissals = {},
}) {
  const reasons = [];

  // A commit-bound humanApprovalRecord is valid only when its headSha matches expectedHeadSha
  const hasVerifiedHumanApproval =
    Boolean(humanApproved) &&
    (humanApprovalRecord === null ||
      (typeof humanApprovalRecord === 'object' &&
        typeof humanApprovalRecord.headSha === 'string' &&
        humanApprovalRecord.headSha.toLowerCase() === expectedHeadSha.toLowerCase() &&
        typeof humanApprovalRecord.actor === 'string' &&
        humanApprovalRecord.actor.trim().length > 0));

  if (!artifact || typeof artifact !== 'object') {
    return {
      allowed: false,
      status: 'blocked_missing_artifact',
      reasons: ['AI code review artifact is missing or malformed.'],
    };
  }

  // 1. Bind every review to repository, PR number, head SHA, and policyVersion
  if (artifact.repository !== expectedRepository) {
    reasons.push(
      `Artifact repository "${artifact.repository}" does not match expected "${expectedRepository}".`,
    );
  }
  if (artifact.prNumber !== expectedPrNumber) {
    reasons.push(
      `Artifact prNumber "${artifact.prNumber}" does not match expected "${expectedPrNumber}".`,
    );
  }
  if (
    typeof artifact.headSha !== 'string' ||
    artifact.headSha.toLowerCase() !== expectedHeadSha.toLowerCase()
  ) {
    reasons.push(
      `Stale or mismatched headSha: artifact has "${artifact.headSha}", expected "${expectedHeadSha}".`,
    );
  }
  if (artifact.policyVersion !== policy.policyVersion) {
    reasons.push(
      `Artifact policyVersion "${artifact.policyVersion}" does not match protected policy "${policy.policyVersion}".`,
    );
  }

  // 2. Check completion state & round cap
  if (artifact.status !== 'completed') {
    reasons.push(`AI review status is "${artifact.status}" (must be "completed").`);
  }
  if (typeof artifact.round !== 'number' || artifact.round < 1) {
    reasons.push('Artifact round must be a positive integer.');
  } else if (artifact.round > policy.maxRounds && !hasVerifiedHumanApproval) {
    reasons.push(
      `Automated fix/review rounds (${artifact.round}) exceeded cap of ${policy.maxRounds}; human escalation required.`,
    );
  }

  // 3. Verify qualified endpoint & model routing
  const risk = classifyPullRequestRisk(changedFiles, policy);
  const allowedEndpoints = [
    policy.azureFoundry.primaryEndpoint.name,
    ...(policy.azureFoundry.fallbackEndpoints ?? []).map((e) => e.name),
  ];
  if (!allowedEndpoints.includes(artifact.endpointName)) {
    reasons.push(
      `Unqualified review endpoint "${artifact.endpointName}". Allowed: ${allowedEndpoints.join(', ')}.`,
    );
  }
  if (artifact.deployment !== risk.expectedDeployment) {
    reasons.push(
      `Risk tier "${risk.tier}" requires deployment "${risk.expectedDeployment}", but artifact used "${artifact.deployment}".`,
    );
  }

  // 4. Verify coverage of changed files
  const reviewedSet = new Set(
    (artifact.coverage?.filesReviewed ?? []).map((f) => f.replace(/\\/g, '/')),
  );
  for (const file of changedFiles) {
    const norm = file.replace(/\\/g, '/');
    if (!reviewedSet.has(norm)) {
      reasons.push(`Changed file "${norm}" is missing from review coverage.`);
    }
  }

  // 5. Evaluate findings, independent verification of high/critical, and dismissals
  const blockingSeverities = new Set(policy.blockingSeverities ?? ['critical', 'high']);
  const findings = Array.isArray(artifact.findings) ? artifact.findings : null;
  if (!findings) {
    reasons.push('Artifact findings array is missing.');
  } else {
    for (const f of findings) {
      if (blockingSeverities.has(f.severity)) {
        // High/critical findings require independent verification record on the artifact
        if (
          !f.verification ||
          !['confirmed', 'refuted', 'unavailable'].includes(f.verification.outcome)
        ) {
          reasons.push(
            `Blocking ${f.severity} finding "${f.id}" lacks independent verification outcome.`,
          );
          continue;
        }
        if (f.verification.outcome === 'unavailable') {
          reasons.push(
            `Blocking ${f.severity} finding "${f.id}" has unavailable independent verification evidence: ${f.verification.rationale ?? 'No rationale supplied.'}`,
          );
          continue;
        }
        if (f.verification.outcome === 'refuted') {
          continue;
        }
        // Confirmed high/critical finding blocks unless a policy-authorized human dismissal with a reason exists for this exact headSha
        const dismissal = humanDismissals[f.id] ?? humanDismissals['*'];
        if (
          !dismissal ||
          dismissal.headSha?.toLowerCase() !== expectedHeadSha.toLowerCase() ||
          typeof dismissal.reason !== 'string' ||
          dismissal.reason.trim().length === 0 ||
          typeof dismissal.actor !== 'string' ||
          dismissal.actor.trim().length === 0
        ) {
          reasons.push(
            `Confirmed ${f.severity} finding "${f.id}" (${f.title}) blocks merge without verified fix or human dismissal.`,
          );
        }
      } else if (
        f.severity === 'medium' &&
        risk.tier === 'medium' &&
        policy.riskClassification?.escalateMediumOnUnresolvedMediumFinding &&
        !hasVerifiedHumanApproval
      ) {
        const dismissal = humanDismissals[f.id];
        if (!dismissal || !dismissal.reason?.trim()) {
          reasons.push(
            `Unresolved medium finding "${f.id}" in medium-risk change requires human attention or dismissal.`,
          );
        }
      }
    }
  }

  // 6. High-risk changes or reviewer policy/workflow edits always require an accountable human approval bound to headSha
  if (risk.requiresHumanApproval && !hasVerifiedHumanApproval) {
    reasons.push(
      risk.touchesReviewerPolicyOrWorkflows
        ? 'Pull request modifies reviewer policy, workflows, or gate scripts; accountable human approval bound to the current head SHA is required.'
        : `High-risk change (${risk.matchedHigh.join(', ')}) requires accountable human approval bound to the current head SHA in addition to AI review.`,
    );
  }

  return {
    allowed: reasons.length === 0,
    status: reasons.length === 0 ? 'passed' : 'blocked',
    riskTier: risk.tier,
    requiresHumanApproval: risk.requiresHumanApproval,
    reasons,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const artifactPath = process.env.AI_REVIEW_ARTIFACT_PATH;
  const expectedRepository = process.env.GITHUB_REPOSITORY ?? 'voyager163/missionspec';
  const expectedPrNumber = Number(process.env.PR_NUMBER ?? '0');
  const expectedHeadSha = process.env.HEAD_SHA ?? '';
  const changedFilesRaw = process.env.CHANGED_FILES ?? '';
  const humanApprovalSha = process.env.HUMAN_APPROVAL_SHA ?? '';
  const humanApprovalActor = process.env.HUMAN_APPROVAL_ACTOR ?? '';

  const policy = loadReviewPolicy();
  const changedFiles = changedFilesRaw
    .split(/\0|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const artifact =
    artifactPath && fs.existsSync(artifactPath)
      ? JSON.parse(fs.readFileSync(artifactPath, 'utf8'))
      : null;

  const hasExactShaApproval =
    Boolean(humanApprovalSha) &&
    Boolean(humanApprovalActor) &&
    humanApprovalSha.toLowerCase() === expectedHeadSha.toLowerCase();

  let humanDismissals = {};
  if (process.env.HUMAN_DISMISSALS_JSON) {
    try {
      humanDismissals = JSON.parse(process.env.HUMAN_DISMISSALS_JSON);
    } catch {
      humanDismissals = {};
    }
  }

  const result = verifyAiReviewGate({
    policy,
    expectedRepository,
    expectedPrNumber,
    expectedHeadSha,
    changedFiles,
    artifact,
    humanApproved: hasExactShaApproval,
    humanApprovalRecord: { headSha: humanApprovalSha, actor: humanApprovalActor },
    humanDismissals,
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.allowed ? 0 : 1);
}
