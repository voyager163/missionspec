import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { classifyPullRequestRisk, loadReviewPolicy } from './verify-ai-review-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const independentDiffBudget = 120000;

// Git C-quotes paths and may encode non-ASCII bytes as octal escapes.
function decodeGitPath(token) {
  if (!token.startsWith('"')) return token;
  if (!token.endsWith('"') || token.length < 2) return null;

  const escapes = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '\\': 92,
    '"': 34,
  };
  const bytes = [];
  for (let index = 1; index < token.length - 1; index++) {
    const char = token[index];
    if (char !== '\\') {
      const codePoint = token.codePointAt(index);
      if (codePoint === undefined) return null;
      bytes.push(...Buffer.from(String.fromCodePoint(codePoint)));
      if (codePoint > 0xffff) index++;
      continue;
    }

    const escape = token[++index];
    if (escape === undefined || index >= token.length - 1) return null;
    const octal = token.slice(index, index + 3);
    if (/^[0-7]{3}$/.test(octal)) {
      const byte = Number.parseInt(octal, 8);
      if (byte > 255) return null;
      bytes.push(byte);
      index += 2;
    } else if (Object.hasOwn(escapes, escape)) {
      bytes.push(escapes[escape]);
    } else {
      return null;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function gitHeaderPaths(header) {
  const rawPaths = header.slice('diff --git '.length);
  const pairs = [];
  for (let index = rawPaths.indexOf(' '); index !== -1; index = rawPaths.indexOf(' ', index + 1)) {
    const left = decodeGitPath(rawPaths.slice(0, index));
    const right = decodeGitPath(rawPaths.slice(index + 1));
    if (left?.startsWith('a/') && right?.startsWith('b/')) {
      pairs.push([left.slice(2), right.slice(2)]);
    }
  }

  const samePath = pairs.find(([left, right]) => left === right);
  return samePath ? [samePath] : pairs;
}

function gitMarkerPath(line, marker) {
  const raw = line.slice(marker.length).replace(/\r$/, '');
  const decoded = decodeGitPath(raw.endsWith('\t') ? raw.slice(0, -1) : raw);
  return decoded === '/dev/null' ? null : decoded;
}

function diffSectionPaths(text) {
  const lines = diffLines(text).map((line) => line.replace(/\n$/, ''));
  const header = lines[0]?.replace(/\r$/, '') ?? '';
  const pairs = gitHeaderPaths(header);
  let oldPath = null;
  let newPath = null;
  let renameFrom = null;
  let renameTo = null;
  let copyFrom = null;
  let copyTo = null;

  for (const line of lines.slice(1)) {
    if (line.startsWith('@@ ')) break;
    if (line.startsWith('rename from ')) renameFrom = gitMarkerPath(line, 'rename from ');
    if (line.startsWith('rename to ')) renameTo = gitMarkerPath(line, 'rename to ');
    if (line.startsWith('copy from ')) copyFrom = gitMarkerPath(line, 'copy from ');
    if (line.startsWith('copy to ')) copyTo = gitMarkerPath(line, 'copy to ');
    if (line.startsWith('--- ')) oldPath = gitMarkerPath(line, '--- ');
    if (line.startsWith('+++ ')) newPath = gitMarkerPath(line, '+++ ');
  }

  const paths = [];
  if (renameFrom && renameTo) paths.push(renameFrom, renameTo);
  if (copyFrom && copyTo) paths.push(copyFrom, copyTo);
  if (oldPath?.startsWith('a/')) paths.push(oldPath.slice(2));
  if (newPath?.startsWith('b/')) paths.push(newPath.slice(2));
  if (paths.length === 0) paths.push(...pairs.flat());
  return [...new Set(paths)];
}

function splitDiffSections(diffText) {
  const headers = diffRecords(diffText).filter(({ text }) => text.startsWith('diff --git '));
  if (headers.length === 0) return { prefix: diffText, sections: [] };

  return {
    prefix: diffText.slice(0, headers[0].index),
    sections: headers.map((header, index) => {
      const text = diffText.slice(header.index, headers[index + 1]?.index ?? diffText.length);
      return { text, paths: diffSectionPaths(text) };
    }),
  };
}

function findingPaths(file, changedFiles, renames = new Map()) {
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.includes('\0') ||
    file.startsWith('/') ||
    file.startsWith('\\\\') ||
    /^[A-Za-z]:/.test(file) ||
    file.split(/[\\/]/).includes('..')
  ) {
    return [];
  }

  const relative = file.startsWith('./') ? file.slice(2) : file;
  const exact = [...new Set([file, relative])];
  const exactKnown = exact.find((candidate) => changedFiles.includes(candidate));
  const renameMatches = [...renames].filter(
    ([destination, source]) => exact.includes(source) && changedFiles.includes(destination),
  );
  if (exactKnown && renameMatches.some(([destination]) => destination !== exactKnown)) return [];
  if (exactKnown) return [exactKnown];
  if (renameMatches.length > 1) return [];
  if (renameMatches.length === 1) return [renameMatches[0][0], renameMatches[0][1]];

  const paths = [...exact];
  if (relative.startsWith('a/')) paths.push(relative.slice(2));
  if (relative.startsWith('b/')) paths.push(relative.slice(2));
  const known = paths.find((candidate) => changedFiles.includes(candidate));
  if (known) return [known];
  return [...new Set(paths)];
}

function findingLine(line) {
  return Number.isInteger(line) && line > 0 ? line : null;
}

function diffLines(text) {
  if (text.length === 0) return [];
  const lines = text.split('\n');
  return lines.flatMap((line, index) =>
    index < lines.length - 1 ? [`${line}\n`] : line.length > 0 ? [line] : [],
  );
}

function diffRecords(text) {
  let offset = 0;
  return diffLines(text).map((line) => {
    const record = { text: line, index: offset };
    offset += line.length;
    return record;
  });
}

function splitHunks(text) {
  const headers = diffRecords(text).flatMap((record) => {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*(?:\n|$)/.exec(record.text);
    return match ? [{ ...record, match }] : [];
  });
  if (headers.length === 0) return { header: text, hunks: [] };

  return {
    header: text.slice(0, headers[0].index),
    hunks: headers.map((header, index) => {
      const hunkText = text.slice(header.index, headers[index + 1]?.index ?? text.length);
      return {
        text: hunkText,
        header: header.text,
        lines: diffLines(hunkText.slice(header.text.length)),
        oldStart: Number(header.match[1]),
        oldCount: header.match[2] === undefined ? 1 : Number(header.match[2]),
        newStart: Number(header.match[3]),
        newCount: header.match[4] === undefined ? 1 : Number(header.match[4]),
      };
    }),
  };
}

function rangeDistance(start, count, line) {
  if (count === 0) return Infinity;
  return Math.max(start - line, line - (start + count - 1), 0);
}

function hunkHasCoordinate(hunk, line, side) {
  const start = side === 'new' ? hunk.newStart : hunk.oldStart;
  const count = side === 'new' ? hunk.newCount : hunk.oldCount;
  if (rangeDistance(start, count, line) !== 0) return false;

  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const text of hunk.lines) {
    const marker = text[0];
    const neutral = marker === '\\' || marker === '\n' || marker === '\r';
    const oldPosition = marker === '+' || neutral ? null : oldLine;
    const newPosition = marker === '-' || neutral ? null : newLine;
    if ((side === 'new' ? newPosition : oldPosition) === line) return true;
    if (marker === ' ' || marker === '-') oldLine++;
    if (marker === ' ' || marker === '+') newLine++;
  }
  return false;
}

function prefersOldCoordinates(hunks, line) {
  if (line === null) return false;
  const newMatch = hunks.some((hunk) => hunkHasCoordinate(hunk, line, 'new'));
  const oldMatch = hunks.some((hunk) => hunkHasCoordinate(hunk, line, 'old'));
  // Findings refer to current-file lines; use old coordinates only when no new range matches.
  return !newMatch && oldMatch;
}

function hunkDistance(hunk, line, preferOld) {
  if (line === null) return 0;
  const newDistance = rangeDistance(hunk.newStart, hunk.newCount, line);
  const oldDistance = rangeDistance(hunk.oldStart, hunk.oldCount, line);
  if (preferOld && oldDistance === 0) return 0;
  if (!preferOld && newDistance === 0) return 0;
  if (!preferOld && hunk.newCount === 0 && oldDistance === 0) return 1;
  return 2 + (preferOld || hunk.newCount === 0 ? oldDistance : newDistance);
}

function locateHunkLine(hunk, line, preferOld) {
  if (line === null || hunk.lines.length === 0) return 0;
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  let closest = 0;
  let closestDistance = Infinity;
  const useOld = hunk.newCount === 0 || (preferOld && hunk.oldCount > 0);

  for (const [index, text] of hunk.lines.entries()) {
    const marker = text[0];
    const neutral = marker === '\\' || marker === '\n' || marker === '\r';
    const oldPosition = marker === '+' || neutral ? null : oldLine;
    const newPosition = marker === '-' || neutral ? null : newLine;
    const position = useOld ? oldPosition : newPosition;
    if (position === line) return index;
    const distance = position === null ? Infinity : Math.abs(position - line);
    if (distance < closestDistance) {
      closest = index;
      closestDistance = distance;
    }
    if (marker === ' ' || marker === '-') oldLine++;
    if (marker === ' ' || marker === '+') newLine++;
  }

  return closest;
}

function hunkPosition(hunk, index) {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const text of hunk.lines.slice(0, index)) {
    const marker = text[0];
    if (marker === ' ' || marker === '-') oldLine++;
    if (marker === ' ' || marker === '+') newLine++;
  }
  return { oldLine, newLine };
}

function truncateAnchorLine(text, budget) {
  const ending = text.endsWith('\n') ? '\n' : '';
  const content = ending ? text.slice(0, -1) : text;
  const marker = ' [line excerpt omitted] ';
  const available = budget - marker.length - ending.length;
  if (available < 2) return '';
  const head = Math.ceil(available / 2);
  const tail = available - head;
  return content.slice(0, head) + marker + content.slice(content.length - tail) + ending;
}

function selectHunk(hunk, budget, line, preferOld) {
  if (hunk.text.length <= budget) return hunk.text;
  if (hunk.header.length > budget) return '';
  if (hunk.lines.length === 0) return hunk.header;

  const anchor = locateHunkLine(hunk, line, preferOld);
  // Keep the original hunk header and identify where a truncated excerpt starts.
  const beforeMarker = (index) => {
    const { oldLine, newLine } = hunkPosition(hunk, index);
    return ` [earlier diff lines omitted] excerpt starts at old ${oldLine}, new ${newLine}\n`;
  };
  const afterMarker = ' [later diff lines omitted]\n';
  const reserved =
    (anchor > 0 ? beforeMarker(hunk.lines.length).length : 0) +
    (anchor < hunk.lines.length - 1 ? afterMarker.length : 0);
  let remaining = budget - hunk.header.length - reserved;
  if (remaining <= 1) return '';

  let start = anchor;
  let end = anchor + 1;
  let anchorText = hunk.lines[anchor];
  if (anchorText.length > remaining) {
    anchorText = truncateAnchorLine(anchorText, remaining);
    remaining = 0;
  } else {
    remaining -= anchorText.length;
  }

  let blockedBefore = false;
  let blockedAfter = false;
  while (remaining > 0 && (!blockedBefore || !blockedAfter)) {
    if (start === 0) blockedBefore = true;
    if (end === hunk.lines.length) blockedAfter = true;
    if (start > 0 && !blockedBefore) {
      const previous = hunk.lines[start - 1];
      if (previous.length <= remaining) {
        start--;
        remaining -= previous.length;
      } else {
        blockedBefore = true;
      }
    }
    if (end < hunk.lines.length && !blockedAfter && remaining > 0) {
      const next = hunk.lines[end];
      if (next.length <= remaining) {
        end++;
        remaining -= next.length;
      } else {
        blockedAfter = true;
      }
    }
  }

  const body =
    hunk.lines.slice(start, anchor).join('') +
    anchorText +
    hunk.lines.slice(anchor + 1, end).join('');
  return (
    hunk.header +
    (start > 0 ? beforeMarker(start) : '') +
    body +
    (end < hunk.lines.length ? afterMarker : '')
  );
}

function takeGlobalPrefix(text, budget) {
  if (text.length <= budget) return text;
  if (budget <= 0) return '';
  const records = diffRecords(text);
  if (!records.some(({ text: line }) => line.startsWith('diff --git ')))
    return text.slice(0, budget);

  const sectionEnds = new Set();
  let hasSection = false;
  let lastRecordEnd = null;
  for (const { text: line, index } of records) {
    if (line.startsWith('diff --git ')) {
      if (hasSection && lastRecordEnd !== null) sectionEnds.add(lastRecordEnd);
      hasSection = true;
    }
    if (hasSection && line !== '\n' && line !== '\r\n') lastRecordEnd = index + line.length;
  }
  if (hasSection && lastRecordEnd !== null) sectionEnds.add(lastRecordEnd);

  let inHunk = false;
  let sectionStart = null;
  let sectionHeaderComplete = false;
  for (const { text: line, index: start } of records) {
    const offset = start + line.length;
    const sectionHeader = line.startsWith('diff --git ');
    const hunkHeader = line.startsWith('@@ ');
    if (sectionHeader) {
      inHunk = false;
      sectionStart = start;
      sectionHeaderComplete = false;
    }
    if (hunkHeader) inHunk = true;
    if (
      line.startsWith('+++ ') ||
      line.startsWith('Binary files ') ||
      line.startsWith('GIT binary patch')
    ) {
      sectionHeaderComplete = true;
    }
    if (start < budget && offset > budget) {
      if (hunkHeader) return text.slice(0, start);
      if (sectionHeader || (sectionStart !== null && !inHunk)) {
        return text.slice(0, sectionStart ?? start);
      }
    }
    if (
      offset === budget &&
      sectionStart !== null &&
      !inHunk &&
      !sectionHeaderComplete &&
      !sectionEnds.has(offset)
    ) {
      return text.slice(0, sectionStart);
    }
    if (offset >= budget) return text.slice(0, budget);
  }
  return text.slice(0, budget);
}

function selectFileDiff(text, line, budget, preferOld) {
  if (text.length <= budget) return text;
  const { header, hunks } = splitHunks(text);
  if (hunks.length === 0) return takeGlobalPrefix(text, budget);
  if (header.length > budget) return '';

  let remaining = budget - header.length;
  const selected = [];
  preferOld ??= prefersOldCoordinates(hunks, line);
  const ranked = hunks
    .map((hunk, index) => ({ hunk, index, distance: hunkDistance(hunk, line, preferOld) }))
    .sort((left, right) => left.distance - right.distance || left.index - right.index);
  for (const [rank, { hunk, index }] of ranked.entries()) {
    if (remaining <= 0) break;
    if (rank > 0 && hunk.text.length > remaining) continue;
    const excerpt = selectHunk(hunk, remaining, line, preferOld);
    if (excerpt.length > 0) {
      selected.push({ index, excerpt });
      remaining -= excerpt.length;
    }
  }

  return (
    header +
    selected
      .sort((left, right) => left.index - right.index)
      .map(({ excerpt }) => excerpt)
      .join('')
  );
}

function sectionDistance(section, line, preferOld) {
  if (line === null) return 0;
  const hunks = splitHunks(section.text).hunks;
  return hunks.reduce(
    (distance, hunk) => Math.min(distance, hunkDistance(hunk, line, preferOld)),
    Infinity,
  );
}

function sectionReserve(section) {
  const { header, hunks } = splitHunks(section.text);
  return Math.min(section.text.length, header.length + (hunks[0]?.header.length ?? 0) + 512);
}

function selectTargetDiff(targets, line, budget) {
  const hunks = targets.flatMap((target) => splitHunks(target.text).hunks);
  const preferOld = prefersOldCoordinates(hunks, line);
  const ranked = targets
    .map((section, index) => ({
      section,
      index,
      distance: sectionDistance(section, line, preferOld),
    }))
    .sort((left, right) => left.distance - right.distance || left.index - right.index);
  const reserves = ranked.slice(1).map(({ section }) => sectionReserve(section));
  const reserveTotal = reserves.reduce((total, reserve) => total + reserve, 0);
  const reserve = Math.min(reserveTotal, Math.floor(budget / 2));
  const preferredOversized = ranked.length > 0 && ranked[0].section.text.length > budget - reserve;
  let remaining = budget;
  const selected = [];
  for (const [rank, { section, index }] of ranked.entries()) {
    if (remaining <= 0) break;
    const allocation =
      rank === 0
        ? preferredOversized
          ? budget - reserve
          : remaining
        : preferredOversized && reserveTotal > 0
          ? Math.min(remaining, Math.floor((reserves[rank - 1] * reserve) / reserveTotal))
          : remaining;
    const excerpt = selectFileDiff(section.text, line, allocation, preferOld);
    if (excerpt.length > 0) {
      selected.push({ index, excerpt });
      remaining -= excerpt.length;
    }
  }
  return selected
    .sort((left, right) => left.index - right.index)
    .map(({ excerpt }) => excerpt)
    .join('');
}

function unavailableSelection(file, error) {
  if (file === undefined || file === null || file === '') {
    return {
      diff: '',
      available: false,
      reason: 'Finding file diff unavailable: missing filename.',
    };
  }
  const label =
    typeof file === 'string' && file.length <= 4096 ? ` for ${JSON.stringify(file)}` : '';
  const detail = error
    ? ` (${String(error instanceof Error ? error.message : error)
        .replace(/\s+/g, ' ')
        .slice(0, 300)})`
    : '';
  return { diff: '', available: false, reason: `Finding file diff unavailable${label}${detail}.` };
}

function selectIndependentDiff(diffText, finding, changedFiles, readFileDiff, renames) {
  const parsed = splitDiffSections(diffText);
  const paths = findingPaths(finding.file, changedFiles, renames);
  const known = paths.find((path) => changedFiles.includes(path));
  let targets = parsed.sections.filter((section) =>
    section.paths.some((path) => paths.includes(path)),
  );

  if (targets.length === 0 && known && readFileDiff) {
    let fileDiff;
    try {
      fileDiff = readFileDiff(known);
    } catch (error) {
      return unavailableSelection(finding.file, error);
    }
    if (typeof fileDiff !== 'string') return unavailableSelection(finding.file);
    const sections = splitDiffSections(fileDiff).sections;
    targets = sections.filter((section) => section.paths.some((path) => path === known));
  }

  if (targets.length === 0) {
    return unavailableSelection(finding.file);
  }
  const line = findingLine(finding.line);
  if (finding.line !== undefined && finding.line !== null && line === null) {
    return unavailableSelection(finding.file, 'invalid reported line');
  }
  if (line !== null) {
    const hunks = targets.flatMap((target) => splitHunks(target.text).hunks);
    const side = prefersOldCoordinates(hunks, line) ? 'old' : 'new';
    if (!hunks.some((hunk) => hunkHasCoordinate(hunk, line, side))) {
      return unavailableSelection(
        finding.file,
        `reported line ${line} is not present in Git hunks`,
      );
    }
  }
  const ownDiff = selectTargetDiff(targets, line, independentDiffBudget);
  if (ownDiff.length === 0) return unavailableSelection(finding.file);

  const globalDiff =
    parsed.prefix +
    parsed.sections
      .filter(
        (section) =>
          !targets.includes(section) && !section.paths.some((path) => paths.includes(path)),
      )
      .map((section) => section.text)
      .join('');
  const separator = ownDiff.endsWith('\n') ? '' : '\n';
  const context = takeGlobalPrefix(
    globalDiff,
    independentDiffBudget - ownDiff.length - separator.length,
  );
  return { diff: context ? ownDiff + separator + context : ownDiff, available: true };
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
  renames = new Map(),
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

  // Independently verify high and critical findings with the policy-selected deployment.
  for (const finding of rawFindings) {
    if (finding.severity === 'critical' || finding.severity === 'high') {
      const selection = selectIndependentDiff(
        diffText,
        finding,
        changedFiles,
        readFileDiff,
        renames,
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
      const verifySystemPrompt = `${systemPrompt}\n\nYou are the independent verifier. Verify whether the reported ${finding.severity} finding is real and supported by the diff. Return unavailable when evidence is missing or insufficient; never refute without the finding file's evidence. Return JSON: {"outcome": "confirmed" | "refuted" | "unavailable", "rationale": "..."}`;
      const verifyResult = await callModel({
        baseUrl: usedEndpoint.baseUrl,
        apiPath: usedEndpoint.apiPath,
        bearerToken,
        deployment: risk.verifyDeployment,
        effort: 'high',
        systemPrompt: verifySystemPrompt,
        userContent: JSON.stringify({
          finding,
          diff: selection.diff,
        }),
      });
      const validOutcome = ['confirmed', 'refuted', 'unavailable'].includes(verifyResult?.outcome);
      const outcome = validOutcome ? verifyResult.outcome : 'unavailable';
      verifiedFindings.push({
        ...finding,
        verification: {
          deployment: risk.verifyDeployment,
          outcome,
          rationale: validOutcome
            ? (verifyResult.rationale ??
              (outcome === 'unavailable'
                ? 'Independent verifier reported unavailable evidence.'
                : 'Verified by independent Astra pass.'))
            : `Independent verifier returned an invalid outcome: ${String(verifyResult?.outcome ?? 'missing')}.`,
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

export function collectReviewRenames(nameStatus) {
  const records = nameStatus.split('\0');
  const renames = new Map();
  for (let index = 0; index < records.length; index++) {
    const status = records[index];
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const source = records[++index];
      const destination = records[++index];
      if (source && destination) renames.set(destination, source);
    } else {
      index++;
    }
  }
  return renames;
}

export function readReviewFileDiff(baseSha, headSha, file, cwd = rootDir, renameFrom) {
  const paths = renameFrom && renameFrom !== file ? [renameFrom, file] : [file];
  return execFileSync(
    'git',
    [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--find-renames',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      `${baseSha}...${headSha}`,
      '--',
      ...paths.map((path) => `:(literal)${path}`),
    ],
    { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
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
  const changedFiles = changedFilesOut.split('\0').filter(Boolean);
  const renameStatus = execFileSync(
    'git',
    ['diff', '--name-status', '-z', '--find-renames', `${baseSha}...${headSha}`],
    { cwd: rootDir, encoding: 'utf8' },
  );
  const renames = collectReviewRenames(renameStatus);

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

  const readFileDiff = (file) => {
    const renamePeer = renames.get(file) ?? [...renames].find(([, source]) => source === file)?.[0];
    return readReviewFileDiff(baseSha, headSha, file, rootDir, renamePeer);
  };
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
    renames,
    bearerToken,
  });

  fs.writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  process.stderr.write(
    `[ai-code-review] Wrote review artifact to ${outPath} (endpoint: ${artifact.endpointName}, deployment: ${artifact.deployment}, status: ${artifact.status})\n`,
  );
}
