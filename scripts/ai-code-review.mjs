import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { classifyPullRequestRisk, loadReviewPolicy } from './verify-ai-review-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function callFoundryResponsesApi({
  baseUrl,
  apiPath,
  bearerToken,
  deployment,
  effort,
  systemPrompt,
  userContent,
}) {
  const url = `${baseUrl.replace(/\/+$/, '')}/${apiPath.replace(/^\/+/, '')}`;
  const response = await globalThis.fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: deployment,
      store: false,
      reasoning: { effort },
      input: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      text: {
        format: { type: 'json_object' },
      },
    }),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(`Foundry endpoint ${url} returned HTTP ${response.status}: ${bodyText}`);
  }

  const data = await response.json();
  const outputText =
    data.output_text ??
    data.output
      ?.flatMap((item) => item.content ?? [])
      .find((c) => c.type === 'output_text' || typeof c.text === 'string')?.text ??
    '{}';
  return JSON.parse(outputText);
}

/**
 * Executes the fresh-context AI review against `aif-starfleet-review` (koreacentral)
 * with automatic qualified failover to `aif-starfleet-review-us` (eastus) in `rg-starfleet-shared`.
 */
export async function runAiCodeReview({
  policy = loadReviewPolicy(),
  repository,
  prNumber,
  baseSha,
  headSha,
  changedFiles,
  diffText,
  omittedDiffBodies = [],
  bearerToken,
  round = 1,
  callModel = callFoundryResponsesApi,
}) {
  const startedAt = Date.now();
  const risk = classifyPullRequestRisk(changedFiles, policy);
  const promptPath = path.join(rootDir, '.github/review-policy/review-prompt.md');
  const systemPrompt = fs.readFileSync(promptPath, 'utf8');

  const endpoints = [
    policy.azureFoundry.primaryEndpoint,
    ...(policy.azureFoundry.fallbackEndpoints ?? []),
  ];

  const userPayload = JSON.stringify(
    {
      repository,
      prNumber,
      baseSha,
      headSha,
      riskTier: risk.tier,
      changedFiles,
      omittedDiffBodies,
      diff: diffText.slice(0, 705000),
    },
    null,
    2,
  );

  let reviewResult = null;
  let usedEndpoint = null;
  let lastError = null;

  for (const ep of endpoints) {
    try {
      reviewResult = await callModel({
        baseUrl: ep.baseUrl,
        apiPath: ep.apiPath,
        bearerToken,
        deployment: risk.expectedDeployment,
        effort: risk.expectedEffort,
        systemPrompt,
        userContent: userPayload,
      });
      usedEndpoint = ep;
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!reviewResult || !usedEndpoint) {
    return {
      schemaVersion: 1,
      repository,
      prNumber,
      headSha,
      policyVersion: policy.policyVersion,
      round,
      status: 'unavailable',
      endpointName: endpoints[0]?.name ?? 'unknown',
      deployment: risk.expectedDeployment,
      reasoningEffort: risk.expectedEffort,
      durationMs: Date.now() - startedAt,
      summary: `All qualified AI review routes failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      coverage: { filesReviewed: [] },
      findings: [],
    };
  }

  const rawFindings = Array.isArray(reviewResult.findings) ? reviewResult.findings : [];
  const verifiedFindings = [];

  // Independently verify any high or critical findings using gpt-6-2-astra
  for (const finding of rawFindings) {
    if (finding.severity === 'critical' || finding.severity === 'high') {
      const verifySystemPrompt = `${systemPrompt}\n\nYou are the independent verifier. Verify whether the reported ${finding.severity} finding is real and supported by the diff. Return JSON: {"outcome": "confirmed" | "refuted", "rationale": "..."}`;
      const verifyResult = await callModel({
        baseUrl: usedEndpoint.baseUrl,
        apiPath: usedEndpoint.apiPath,
        bearerToken,
        deployment: risk.verifyDeployment,
        effort: 'high',
        systemPrompt: verifySystemPrompt,
        userContent: JSON.stringify({ finding, diff: diffText.slice(0, 120000) }),
      });
      verifiedFindings.push({
        ...finding,
        verification: {
          deployment: risk.verifyDeployment,
          outcome: verifyResult.outcome === 'refuted' ? 'refuted' : 'confirmed',
          rationale: verifyResult.rationale ?? 'Verified by independent Astra pass.',
        },
      });
    } else {
      verifiedFindings.push(finding);
    }
  }

  return {
    schemaVersion: 1,
    repository,
    prNumber,
    headSha,
    policyVersion: policy.policyVersion,
    round,
    status: 'completed',
    endpointName: usedEndpoint.name,
    deployment: risk.expectedDeployment,
    reasoningEffort: risk.expectedEffort,
    durationMs: Date.now() - startedAt,
    summary: reviewResult.summary ?? 'AI review completed.',
    coverage: {
      filesReviewed: [...changedFiles],
      ...(omittedDiffBodies.length > 0 ? { omittedDiffBodies } : {}),
    },
    findings: verifiedFindings,
  };
}

export function collectReviewDiff(prioritizedFiles, readFileDiff) {
  const diffChunks = [];
  const omittedDiffBodies = [];
  let totalChars = 0;
  const maxBudget = 675000;

  for (const file of prioritizedFiles) {
    if (file.endsWith('.png') || file.endsWith('.ttf')) {
      omittedDiffBodies.push(`${file} (binary asset)`);
      continue;
    }
    const fileDiff = readFileDiff(file);
    if (totalChars + fileDiff.length <= maxBudget) {
      diffChunks.push(fileDiff);
      totalChars += fileDiff.length;
    } else {
      omittedDiffBodies.push(`${file} (${fileDiff.length} chars omitted after budget)`);
    }
  }

  return { diffText: diffChunks.join('\n'), omittedDiffBodies };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repository = process.env.GITHUB_REPOSITORY ?? 'voyager163/missionspec';
  const prNumber = Number(process.env.PR_NUMBER ?? '1');
  const baseSha = process.env.BASE_SHA ?? 'HEAD~1';
  const headSha =
    process.env.HEAD_SHA ??
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
  const outPath =
    process.env.AI_REVIEW_ARTIFACT_PATH ?? path.join(rootDir, 'ai-review-result.json');

  // Complete, unfiltered NUL-delimited file list (F-008)
  const changedFilesOut = execFileSync(
    'git',
    ['diff', '-z', '--name-only', `${baseSha}...${headSha}`],
    {
      cwd: rootDir,
      encoding: 'utf8',
    },
  );
  const changedFiles = changedFilesOut
    .split('\0')
    .map((s) => s.trim())
    .filter(Boolean);

  // Prioritize source, CLI, scripts, workflows, schemas, skills, and tests before large reference docs/lockfiles
  const prioritizedFiles = [...changedFiles].sort((a, b) => {
    const score = (p) => {
      if (p.startsWith('src/') || p.startsWith('bin/') || p.startsWith('scripts/')) return 0;
      if (p.startsWith('.github/') || p.startsWith('schemas/') || p.startsWith('skills/')) return 1;
      if (p.startsWith('test/')) return 2;
      if (p.startsWith('docs/design/') || p.startsWith('docs/plan/') || p === 'pnpm-lock.yaml')
        return 4;
      return 3;
    };
    return score(a) - score(b);
  });

  const { diffText, omittedDiffBodies } = collectReviewDiff(prioritizedFiles, (file) =>
    execFileSync('git', ['diff', `${baseSha}...${headSha}`, '--', file], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    }),
  );

  // Obtain Azure AD token for Cognitive Services using az CLI (federated OIDC in GitHub Actions)
  const bearerToken =
    process.env.AZURE_OPENAI_BEARER_TOKEN ??
    execFileSync(
      'az',
      [
        'account',
        'get-access-token',
        '--resource',
        'https://cognitiveservices.azure.com',
        '--query',
        'accessToken',
        '-o',
        'tsv',
      ],
      { encoding: 'utf8' },
    ).trim();

  const artifact = await runAiCodeReview({
    repository,
    prNumber,
    baseSha,
    headSha,
    changedFiles,
    diffText,
    omittedDiffBodies,
    bearerToken,
  });

  fs.writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  process.stderr.write(
    `[ai-code-review] Wrote review artifact to ${outPath} (endpoint: ${artifact.endpointName}, deployment: ${artifact.deployment}, status: ${artifact.status})\n`,
  );
}
