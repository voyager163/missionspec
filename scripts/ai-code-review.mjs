import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { classifyPullRequestRisk, loadReviewPolicy } from './verify-ai-review-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function splitSections(diff) {
  return diff.split(/(?<=\n)(?=diff --git )/).filter((text) => text.startsWith('diff --git '));
}

function matches(section, file) {
  const header = section.split('\n', 1)[0].replace(/\r$/, '');
  const left = `a/${file}`;
  const right = `b/${file}`;
  return [left, JSON.stringify(left)].some((a) =>
    [right, JSON.stringify(right)].some((b) => header === `diff --git ${a} ${b}`),
  );
}

function findingPath(file, changedFiles) {
  if (
    typeof file !== 'string' ||
    !file ||
    file.includes('\0') ||
    file.startsWith('/') ||
    file.startsWith('\\\\') ||
    /^[A-Za-z]:/.test(file) ||
    file.split(/[\\/]/).includes('..')
  )
    return null;
  const relative = file.startsWith('./') ? file.slice(2) : file;
  if (changedFiles.includes(relative)) return relative;
  if (relative.startsWith('a/') || relative.startsWith('b/')) {
    const stripped = relative.slice(2);
    if (changedFiles.includes(stripped)) return stripped;
  }
  return relative;
}

function splitHunks(text) {
  const chunks = text.split(/(?<=\n)(?=@@ )/);
  const first = chunks.findIndex((chunk) => chunk.startsWith('@@ '));
  if (first === -1) return { header: text, hunks: [] };
  const hunks = chunks
    .slice(first)
    .map((text) => {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*(?:\n|$)/.exec(text);
      if (!match) return null;
      return {
        text,
        header: match[0],
        lines: text.slice(match[0].length).match(/[^\n]*\n|[^\n]+$/g) ?? [],
        old: Number(match[1]),
        oldCount: match[2] === undefined ? 1 : Number(match[2]),
        current: Number(match[3]),
        count: match[4] === undefined ? 1 : Number(match[4]),
      };
    })
    .filter(Boolean);
  return { header: chunks.slice(0, first).join(''), hunks };
}

function distance(start, count, line) {
  return count === 0 ? Infinity : Math.max(start - line, line - (start + count - 1), 0);
}

function hunkDistance(hunk, line) {
  if (line === null) return 0;
  const current = distance(hunk.current, hunk.count, line);
  const old = distance(hunk.old, hunk.oldCount, line);
  return current === 0 ? 0 : old === 0 ? 1 : 2 + (hunk.count > 0 ? current : old);
}

function lineIndex(hunk, line) {
  if (line === null) return 0;
  let old = hunk.old;
  let current = hunk.current;
  let oldMatch = null;
  for (const [index, text] of hunk.lines.entries()) {
    const marker = text[0];
    if (marker === '+' || marker === ' ') {
      if (current === line) return index;
      current++;
    }
    if (marker === '-' || marker === ' ') {
      if (old === line && oldMatch === null) oldMatch = index;
      old++;
    }
  }
  return oldMatch ?? 0;
}

function selectHunk(hunk, budget, line) {
  if (hunk.text.length <= budget) return hunk.text;
  if (hunk.header.length >= budget || hunk.lines.length === 0) return '';
  const anchor = lineIndex(hunk, line);
  const marker = ' [diff lines omitted]\n';
  const reserved =
    (anchor > 0 ? marker.length : 0) + (anchor < hunk.lines.length - 1 ? marker.length : 0);
  let remaining = budget - hunk.header.length - reserved;
  if (remaining <= 0) return '';
  let start = anchor;
  let end = anchor + 1;
  let anchorText = hunk.lines[anchor];
  if (anchorText.length > remaining) {
    return '';
  } else {
    remaining -= anchorText.length;
  }
  while (remaining > 0) {
    let added = false;
    if (start > 0 && hunk.lines[start - 1].length <= remaining) {
      remaining -= hunk.lines[--start].length;
      added = true;
    }
    if (end < hunk.lines.length && hunk.lines[end].length <= remaining) {
      remaining -= hunk.lines[end++].length;
      added = true;
    }
    if (!added) break;
  }
  return (
    hunk.header +
    (start > 0 ? marker : '') +
    hunk.lines.slice(start, anchor).join('') +
    anchorText +
    hunk.lines.slice(anchor + 1, end).join('') +
    (end < hunk.lines.length ? marker : '')
  );
}

function selectSection(section, line, budget) {
  if (section.length <= budget) return section;
  const { header, hunks } = splitHunks(section);
  if (hunks.length === 0 || header.length >= budget) return '';
  const target = [...hunks].sort(
    (left, right) => hunkDistance(left, line) - hunkDistance(right, line),
  )[0];
  const excerpt = selectHunk(target, budget - header.length, line);
  return excerpt ? header + excerpt : '';
}

function takePrefix(text, budget) {
  if (text.length <= budget) return text;
  if (budget <= 0) return '';
  const cut = text.slice(0, budget);
  const start = cut.lastIndexOf('\n') + 1;
  const next = text.indexOf('\n', start);
  const line = text.slice(start, next === -1 ? text.length : next);
  return /^(diff --git |index |--- |\+\+\+ |@@ |old mode |new mode |new file mode |deleted file mode )/.test(
    line,
  ) && line.length > budget - start
    ? text.slice(0, start)
    : cut;
}

function unavailable(file) {
  return {
    diff: '',
    available: false,
    reason:
      typeof file === 'string' && file.length > 0
        ? `Finding file diff unavailable for ${JSON.stringify(file)}.`
        : 'Finding file diff unavailable: missing filename.',
  };
}

function selectIndependentDiff(diff, finding, changedFiles, readFileDiff, independentDiffBudget) {
  const sections = splitSections(diff);
  const file = findingPath(finding.file, changedFiles);
  if (!file) return unavailable(finding.file);
  let targets = sections.filter((section) => matches(section, file));
  if (targets.length === 0 && changedFiles.includes(file) && readFileDiff) {
    try {
      const fallback = readFileDiff(file);
      if (typeof fallback === 'string') {
        targets = splitSections(fallback).filter((section) => matches(section, file));
      }
    } catch (error) {
      return {
        ...unavailable(file),
        reason: `Finding file diff unavailable for ${JSON.stringify(file)}: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`,
      };
    }
  }
  if (targets.length === 0) return unavailable(file);
  const line = Number.isInteger(finding.line) && finding.line > 0 ? finding.line : null;
  if (
    line !== null &&
    !targets.some((target) =>
      splitHunks(target).hunks.some(
        (hunk) =>
          distance(hunk.current, hunk.count, line) === 0 ||
          distance(hunk.old, hunk.oldCount, line) === 0,
      ),
    )
  ) {
    return unavailable(file);
  }
  let own = targets.join('');
  if (own.length > independentDiffBudget) {
    const target = [...targets].sort(
      (left, right) =>
        Math.min(...splitHunks(left).hunks.map((hunk) => hunkDistance(hunk, line))) -
        Math.min(...splitHunks(right).hunks.map((hunk) => hunkDistance(hunk, line))),
    )[0];
    own = selectSection(target, line, independentDiffBudget);
  }
  if (!own) return unavailable(file);
  const global = sections.filter((section) => !targets.includes(section)).join('');
  const separator = own.endsWith('\n') ? '' : '\n';
  const context = takePrefix(global, independentDiffBudget - own.length - separator.length);
  return { diff: context ? own + separator + context : own, available: true };
}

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
  readFileDiff,
  bearerToken,
  round = 1,
  callModel = callFoundryResponsesApi,
}) {
  const startedAt = Date.now();
  const risk = classifyPullRequestRisk(changedFiles, policy);
  const { primaryPromptChars, independentVerificationChars } = policy.reviewBudgets;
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
      diff: diffText.slice(0, primaryPromptChars),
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

  for (const finding of rawFindings) {
    if (finding.severity === 'critical' || finding.severity === 'high') {
      const selection = selectIndependentDiff(
        diffText,
        finding,
        changedFiles,
        readFileDiff,
        independentVerificationChars,
      );
      if (!selection.available) {
        verifiedFindings.push({
          ...finding,
          verification: {
            deployment: risk.verifyDeployment,
            outcome: 'unavailable',
            rationale: selection.reason,
          },
        });
        continue;
      }
      const verifySystemPrompt = `${systemPrompt}\n\nYou are the independent verifier. Verify whether the reported ${finding.severity} finding is real and supported by the diff. Return unavailable when evidence is missing. Return JSON: {"outcome": "confirmed" | "refuted" | "unavailable", "rationale": "..."}`;
      let verifyResult = null, verifyError = null;
      for (const endpoint of [usedEndpoint, ...endpoints.filter((ep) => ep.baseUrl !== usedEndpoint.baseUrl)]) {
        try {
          verifyResult = await callModel({
            baseUrl: endpoint.baseUrl,
            apiPath: endpoint.apiPath,
            bearerToken,
            deployment: risk.verifyDeployment,
            effort: 'high',
            systemPrompt: verifySystemPrompt,
            userContent: JSON.stringify({ finding, diff: selection.diff }),
          });
          break;
        } catch (err) { verifyError = err; }
      }
      verifiedFindings.push({
        ...finding,
        verification: {
          deployment: risk.verifyDeployment,
          outcome: ['confirmed', 'refuted', 'unavailable'].includes(verifyResult?.outcome)
            ? verifyResult.outcome
            : 'unavailable',
          rationale: verifyResult?.rationale ?? (verifyError ? `Independent verification unavailable: ${verifyError instanceof Error ? verifyError.message : String(verifyError)}` : 'Independent verifier returned no rationale.'),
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

export function collectReviewDiff(prioritizedFiles, readFileDiff, policy = loadReviewPolicy()) {
  const diffChunks = [];
  const omittedDiffBodies = [];
  let totalChars = 0;
  const maxBudget = policy.reviewBudgets.primaryCollectionChars;

  for (const file of prioritizedFiles) {
    if (file === 'pnpm-lock.yaml') {
      omittedDiffBodies.push(`${file} (generated lockfile)`);
      continue;
    }
    if (file.endsWith('.png') || file.endsWith('.ttf')) {
      omittedDiffBodies.push(`${file} (binary asset)`);
      continue;
    }
    const fileDiff = readFileDiff(file);
    const separatorLength = diffChunks.length > 0 ? 1 : 0;
    if (totalChars + separatorLength + fileDiff.length <= maxBudget) {
      diffChunks.push(fileDiff);
      totalChars += separatorLength + fileDiff.length;
    } else {
      omittedDiffBodies.push(`${file} (${fileDiff.length} chars omitted after budget)`);
    }
  }

  return { diffText: diffChunks.join('\n'), omittedDiffBodies };
}

export function readReviewFileDiff(baseSha, headSha, file, cwd = rootDir) {
  const diff = execFileSync(
    'git',
    [
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-renames',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      `${baseSha}...${headSha}`,
      '--',
      `:(literal)${file}`,
    ],
    { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  return splitSections(diff)
    .filter((section) => matches(section, file))
    .join('');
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
    ['diff', '-z', '--name-only', '--no-renames', `${baseSha}...${headSha}`],
    {
      cwd: rootDir,
      encoding: 'utf8',
    },
  );
  const changedFiles = changedFilesOut.split('\0').filter(Boolean);

  // Prioritize source, CLI, scripts, workflows, schemas, skills, and tests before large reference docs
  const prioritizedFiles = [...changedFiles].sort((a, b) => {
    const score = (p) => {
      if (p.startsWith('src/') || p.startsWith('bin/') || p.startsWith('scripts/')) return 0;
      if (p.startsWith('.github/') || p.startsWith('schemas/') || p.startsWith('skills/')) return 1;
      if (p.startsWith('test/')) return 2;
      if (p.startsWith('docs/design/') || p.startsWith('docs/plan/')) return 4;
      return 3;
    };
    return score(a) - score(b);
  });

  const readFileDiff = (file) => readReviewFileDiff(baseSha, headSha, file);
  const { diffText, omittedDiffBodies } = collectReviewDiff(prioritizedFiles, readFileDiff);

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
    readFileDiff,
    bearerToken,
  });

  fs.writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  process.stderr.write(
    `[ai-code-review] Wrote review artifact to ${outPath} (endpoint: ${artifact.endpointName}, deployment: ${artifact.deployment}, status: ${artifact.status})\n`,
  );
}
