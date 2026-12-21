import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const repo = 'voyager163/missionspec';
const headSha = 'f6068003d034496d9d122c775051d23d0dab9899';
const reviewModule = new URL('../../scripts/ai-code-review.mjs', import.meta.url).href;

function fileDiff(file: string, hunks: string): string {
  return `diff --git a/${file} b/${file}
index 1111111..2222222 100644
--- a/${file}
+++ b/${file}
${hunks}`;
}

function hunk(start: number, lines: string[]): string {
  const oldCount = lines.filter((line) => line.startsWith(' ') || line.startsWith('-')).length;
  const newCount = lines.filter((line) => line.startsWith(' ') || line.startsWith('+')).length;
  return `@@ -${oldCount === 0 ? start - 1 : start},${oldCount} +${newCount === 0 ? start - 1 : start},${newCount} @@ section
${lines.join('\n')}\n`;
}

function paddedLine(label: string): string {
  return `+${label} ${'x'.repeat(115)}`;
}

async function verifyFinding({
  changedFiles,
  diffText,
  finding,
  readFileDiff,
  expectedOutcome = 'confirmed',
}: {
  changedFiles: string[];
  diffText: string;
  finding: { file?: string; line?: number };
  readFileDiff?: (file: string) => string;
  expectedOutcome?: 'confirmed' | 'unavailable';
}): Promise<{ primary: string; independent: string; rationale?: string }> {
  const { runAiCodeReview } = await import(reviewModule);
  const calls: string[] = [];
  const artifact = await runAiCodeReview({
    repository: repo,
    prNumber: 8,
    baseSha: headSha,
    headSha,
    changedFiles,
    diffText,
    readFileDiff,
    bearerToken: 'test-token',
    callModel: async (request: { userContent: string }) => {
      calls.push(request.userContent);
      if (calls.length === 1) {
        return {
          summary: 'Reviewed diff',
          findings: [{ id: 'F-001', severity: 'high', ...finding }],
        };
      }
      const diff = JSON.parse(request.userContent).diff as string;
      return {
        outcome: diff.includes('TARGET') ? 'confirmed' : 'refuted',
        rationale: 'Checked target evidence.',
      };
    },
  });
  expect(calls).toHaveLength(expectedOutcome === 'unavailable' ? 1 : 2);
  expect(artifact.findings[0]?.verification.outcome).toBe(expectedOutcome);
  return {
    primary: calls[0]!,
    independent: calls[1] ?? '',
    rationale: artifact.findings[0]?.verification.rationale,
  };
}

describe('AI review evidence selection', () => {
  it('fails over independent verification across qualified endpoints and preserves unavailable evidence', async () => {
    const { runAiCodeReview } = await import(reviewModule), target = 'src/core/git-snapshot.ts';
    for (const fallback of [true, false]) {
      const calls: string[] = [];
      const artifact = await runAiCodeReview({
        repository: repo, prNumber: 8, baseSha: headSha, headSha, changedFiles: [target],
        diffText: fileDiff(target, hunk(1, ['+TARGET'])), bearerToken: 'test-token',
        callModel: async ({ baseUrl }: { baseUrl: string }) => {
          calls.push(baseUrl);
          if (calls.length === 1) return { summary: 'Reviewed', findings: [{ id: 'F-001', severity: 'high', file: target, line: 1 }] };
          if (baseUrl.includes('-us.') && fallback) return { outcome: 'confirmed', rationale: 'Verified in fallback region.' };
          throw new Error('HTTP 429 no_capacity');
        },
      });
      expect(calls).toEqual(['https://aif-starfleet-review.cognitiveservices.azure.com/', 'https://aif-starfleet-review.cognitiveservices.azure.com/', 'https://aif-starfleet-review-us.cognitiveservices.azure.com/']);
      expect(artifact.status).toBe('completed');
      expect(artifact.findings[0].verification.outcome).toBe(fallback ? 'confirmed' : 'unavailable');
      expect(artifact.findings[0].verification.rationale).toContain(fallback ? 'fallback' : '429');
    }
  });

  it('paginates approval and dismissal comments without relaxing SHA or actor checks', () => {
    const workflow = readFileSync(
      new URL('../../.github/workflows/ai-code-review.yml', import.meta.url),
      'utf8',
    );
    const commands = [
      ...workflow.matchAll(/\b(APPROVAL_JSON|DISMISSALS_JSON)=\$\((gh api [\s\S]*?)\n\s*'\)/g),
    ];
    expect(commands.map((command) => command[1])).toEqual(['APPROVAL_JSON', 'DISMISSALS_JSON']);
    expect(workflow).toContain('set -o pipefail');
    for (const command of commands) {
      const text = command[2]!;
      expect(text).toContain(
        'gh api "repos/$REPO/issues/$PR_NUMBER/comments" --paginate --slurp | jq -c',
      );
      expect(text).toMatch(/jq -c '\s*add \|/);
      expect(text).toContain('.author_association == "OWNER"');
      expect(text).toContain('.author_association == "MEMBER"');
      expect(text).toContain('.author_association == "COLLABORATOR"');
      expect(text).toContain('env.HEAD_SHA');
    }
    expect(commands[0]![2]).toContain('last // empty');
    expect(commands[0]![2]).toContain(
      String.raw`split("\n") | any(.[]; test("^/missionspec-approve\\s+" + env.HEAD_SHA + "\\s*$"))`,
    );
    expect(commands[1]![2]).toContain(
      'select((.sha | ascii_downcase) == (env.HEAD_SHA | ascii_downcase))',
    );
    expect(commands[1]![2]).toContain('] | from_entries');
  });

  it('selects a later finding file ahead of a large earlier file and preserves complete headers', async () => {
    const earlier = 'scripts/large.mjs';
    const target = 'src/core/git-snapshot.ts';
    const decoy = `${target}.bak`;
    const large = fileDiff(
      earlier,
      hunk(
        1,
        Array.from({ length: 6500 }, () => paddedLine('EARLIER')),
      ),
    );
    const own = fileDiff(target, hunk(41, [' context', '+TARGET: exact file evidence']));
    const diffText = large + fileDiff(decoy, hunk(1, ['+DECOY'])) + own;
    expect(diffText.length).toBeGreaterThan(790000);
    const { primary, independent } = await verifyFinding({
      changedFiles: [earlier, decoy, target],
      diffText,
      finding: { file: target, line: 42 },
    });
    expect(JSON.parse(primary).diff).toBe(diffText.slice(0, 790000));
    expect(JSON.parse(primary).diff).not.toContain('TARGET');
    const diff = JSON.parse(independent).diff as string;
    expect(diff.startsWith(own)).toBe(true);
    expect(diff).toContain(
      'index 1111111..2222222 100644\n--- a/src/core/git-snapshot.ts\n+++ b/src/core/git-snapshot.ts\n',
    );
    expect(diff).toContain('diff --git a/scripts/large.mjs b/scripts/large.mjs');
    expect(diff).toContain('TARGET');
    expect(diff).not.toContain('DECOY');
    expect(diff.length).toBeLessThanOrEqual(120000);
  });

  it('centers a large hunk around the reported line without changing the verifier cap', async () => {
    const target = 'src/core/git-snapshot.ts';
    const lines = Array.from({ length: 1800 }, (_, index) => {
      const label = String(index + 1).padStart(4, '0');
      return paddedLine(`line ${label}${index === 899 ? ' TARGET' : ''}`);
    });
    const diffText = fileDiff(target, hunk(1, lines));
    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText,
      finding: { file: target, line: 900 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('@@ -0,0 +1,1800 @@ section\n');
    expect(diff).toContain('[diff lines omitted]');
    expect(diff).toContain('line 0899');
    expect(diff).toContain('line 0900 TARGET');
    expect(diff).toContain('line 0901');
    expect(diff).not.toContain('line 0001');
    expect(diff).not.toContain('line 1800');
    expect(diff.length).toBeLessThanOrEqual(120000);
    expect(diff.length).toBeGreaterThan(119000);
  });

  it('matches quoted paths exactly and uses a literal Git pathspec without renames', async () => {
    const target = 'src/odd [name].ts';
    const quoted = `diff --git "a/${target}" "b/${target}"
index 1111111..2222222 100644
--- "a/${target}"
+++ "b/${target}"
@@ -1 +1 @@
-old
+TARGET quoted
`;
    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText: quoted,
      finding: { file: target, line: 1 },
    });
    expect(JSON.parse(independent).diff).toContain('TARGET quoted');
    const script = readFileSync(
      new URL('../../scripts/ai-code-review.mjs', import.meta.url),
      'utf8',
    );
    expect(script).toContain("'--no-renames'");
    expect(script).toContain('`:(literal)${file}`');
  });

  it('marks unavailable or unsafe file evidence without calling the verifier', async () => {
    const target = 'src/core/git-snapshot.ts';
    const wrong = 'src/wrong.ts';
    const earlier = fileDiff('scripts/earlier.mjs', hunk(1, ['+EARLIER']));
    const requested: string[] = [];
    for (const fallback of [fileDiff(wrong, hunk(1, ['+TARGET wrong file'])), '']) {
      const { independent, rationale } = await verifyFinding({
        changedFiles: [target],
        diffText: earlier,
        finding: { file: target, line: 1 },
        readFileDiff: (file) => {
          requested.push(file);
          return fallback;
        },
        expectedOutcome: 'unavailable',
      });
      expect(independent).toBe('');
      expect(rationale).toContain(`Finding file diff unavailable for "${target}".`);
    }
    expect(requested).toEqual([target, target]);

    const { independent, rationale } = await verifyFinding({
      changedFiles: [target],
      diffText: earlier,
      finding: { file: '../src/core/git-snapshot.ts' },
      readFileDiff: (file) => {
        requested.push(file);
        return '';
      },
      expectedOutcome: 'unavailable',
    });
    expect(independent).toBe('');
    expect(rationale).toContain('Finding file diff unavailable');
    expect(requested).toEqual([target, target]);
  });

  it('marks a reported line outside the finding file hunks as unavailable', async () => {
    const target = 'src/core/git-snapshot.ts';
    const { independent, rationale } = await verifyFinding({
      changedFiles: [target],
      diffText: fileDiff(target, hunk(10, [' context', ' context'])),
      finding: { file: target, line: 500 },
      expectedOutcome: 'unavailable',
    });
    expect(independent).toBe('');
    expect(rationale).toContain('Finding file diff unavailable');
  });

  it('does not refute when the complete reported line cannot fit in the verifier cap', async () => {
    const target = 'src/core/git-snapshot.ts';
    const { independent, rationale } = await verifyFinding({
      changedFiles: [target],
      diffText: fileDiff(target, hunk(1, [`+${'x'.repeat(130000)}TARGET`])),
      finding: { file: target, line: 1 },
      expectedOutcome: 'unavailable',
    });
    expect(independent).toBe('');
    expect(rationale).toContain('Finding file diff unavailable');
  });
});
