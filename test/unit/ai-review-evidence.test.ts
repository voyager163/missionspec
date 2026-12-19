import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const oldStart = oldCount === 0 ? start - 1 : start;
  const newStart = newCount === 0 ? start - 1 : start;
  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@ section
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
  renames,
  expectedOutcome = 'confirmed',
  verifierCalled = expectedOutcome !== 'unavailable',
  modelOutcome,
}: {
  changedFiles: string[];
  diffText: string;
  finding: { file?: string | null; line?: number };
  readFileDiff?: (file: string) => string;
  renames?: Map<string, string>;
  expectedOutcome?: 'confirmed' | 'refuted' | 'unavailable';
  verifierCalled?: boolean;
  modelOutcome?: string;
}): Promise<{
  primary: string;
  independent: string;
  verification?: { outcome: string; rationale: string };
}> {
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
    renames,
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
        outcome: modelOutcome ?? (diff.includes('TARGET') ? 'confirmed' : 'refuted'),
        rationale: 'Checked target evidence.',
      };
    },
  });
  expect(calls).toHaveLength(verifierCalled ? 2 : 1);
  expect(artifact.findings[0]?.verification.outcome).toBe(expectedOutcome);
  return {
    primary: calls[0]!,
    independent: calls[1] ?? '',
    verification: artifact.findings[0]?.verification,
  };
}

describe('AI review evidence selection', () => {
  it('paginates and combines every approval and dismissal page without relaxing SHA or actor checks', () => {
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
      expect(text).not.toContain('--jq');
      expect(text).toContain('.author_association == "OWNER"');
      expect(text).toContain('.author_association == "MEMBER"');
      expect(text).toContain('.author_association == "COLLABORATOR"');
      expect(text).toContain('env.HEAD_SHA');
    }

    const approval = commands[0]![2]!;
    expect(approval).toContain(
      String.raw`split("\n") | any(.[]; test("^/missionspec-approve\\s+" + env.HEAD_SHA + "\\s*$"))`,
    );
    expect(approval).toContain('last // empty');
    expect(workflow).toContain('ACTOR=$(echo "$APPROVAL_JSON" | jq -r \'.user.login\')');
    expect(workflow).toContain('echo "human_approval_sha=$HEAD_SHA" >> "$GITHUB_OUTPUT"');

    const dismissals = commands[1]![2]!;
    expect(dismissals).toContain('(.body // "") | contains("/missionspec-dismiss ")');
    expect(dismissals).toContain('actor: .user.login');
    expect(dismissals).toContain(
      'select((.sha | ascii_downcase) == (env.HEAD_SHA | ascii_downcase))',
    );
    expect(dismissals).toContain('] | from_entries');
    expect(workflow).toContain('echo "human_dismissals_json=$DISMISSALS_JSON" >> "$GITHUB_OUTPUT"');
  });

  it('selects a later finding file ahead of a large earlier file and keeps complete Git headers', async () => {
    const earlier = 'scripts/large.mjs';
    const target = 'src/core/git-snapshot.ts';
    const decoy = `${target}.bak`;
    const large = fileDiff(earlier, hunk(1, [paddedLine('EARLIER'.repeat(20000))]));
    const own = fileDiff(target, hunk(41, [' context', '+TARGET: exact file evidence']));
    const collision = fileDiff(decoy, hunk(1, ['+DECOY']));
    const diffText = large + collision + own;
    expect(large.length).toBeGreaterThan(120000);

    const { primary, independent } = await verifyFinding({
      changedFiles: [earlier, decoy, target],
      diffText,
      finding: { file: target, line: 42 },
    });

    expect(JSON.parse(primary).diff).toBe(diffText.slice(0, 705000));
    const diff = JSON.parse(independent).diff as string;
    expect(diff.startsWith(own)).toBe(true);
    expect(diff).toContain('diff --git a/src/core/git-snapshot.ts b/src/core/git-snapshot.ts\n');
    expect(diff).toContain(
      'index 1111111..2222222 100644\n--- a/src/core/git-snapshot.ts\n+++ b/src/core/git-snapshot.ts\n',
    );
    expect(diff).toContain('@@ -41,1 +41,2 @@ section\n');
    expect(diff).toContain('diff --git a/scripts/large.mjs b/scripts/large.mjs');
    expect(diff).not.toContain('DECOY');
    expect(diff.length).toBeLessThanOrEqual(120000);
  });

  it('prioritizes the reported hunk and preserves neighboring context when a file exceeds the verifier cap', async () => {
    const target = 'src/core/git-snapshot.ts';
    const early = hunk(
      1,
      Array.from({ length: 500 }, () => paddedLine('EARLY')),
    );
    const middle = hunk(
      1500,
      Array.from({ length: 500 }, (_, index) =>
        paddedLine(index === 250 ? 'MIDDLE TARGET' : 'MIDDLE'),
      ),
    );
    const late = hunk(
      3000,
      Array.from({ length: 500 }, () => paddedLine('LATE-HUNK-SHOULD-NOT-BE-INCLUDED')),
    );
    const huge = fileDiff(target, early + middle + late);
    const diffText = fileDiff('scripts/large.mjs', hunk(1, [paddedLine('GLOBAL')])) + huge;
    expect(huge.length).toBeGreaterThan(120000);

    const { independent } = await verifyFinding({
      changedFiles: ['scripts/large.mjs', target],
      diffText,
      finding: { file: target, line: 1750 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('@@ -1499,0 +1500,500 @@ section\n');
    expect(diff).toContain('MIDDLE TARGET');
    expect(diff).not.toContain('LATE-HUNK-SHOULD-NOT-BE-INCLUDED');
    expect(diff.indexOf('diff --git a/src/core/git-snapshot.ts')).toBe(0);
  });

  it('prefers an exact new-side line over an earlier oversized hunk with an overlapping old range', async () => {
    const target = 'src/core/git-snapshot.ts';
    const removed = Array.from({ length: 1497 }, () => `-${'old deletion '.repeat(10)}`);
    const wrong = `@@ -1,1500 +1,3 @@
${removed.join('\n')}
 context one
 context two
 context three
`;
    const correct = `@@ -1594,7 +97,7 @@
 context 97
 context 98
 context 99
-old value
+TARGET correct new-side evidence
 context 101
 context 102
 context 103
`;
    const diffText = fileDiff(target, wrong + correct);
    expect(diffText.length).toBeGreaterThan(120000);

    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText,
      finding: { file: target, line: 100 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('@@ -1594,7 +97,7 @@\n');
    expect(diff).toContain('+TARGET correct new-side evidence');
    expect(diff).not.toContain('@@ -1,1500 +1,3 @@');
    expect(diff.length).toBeLessThanOrEqual(120000);
  });

  it('uses old-side coordinates when no hunk contains the reported line on the new side', async () => {
    const target = 'src/core/git-snapshot.ts';
    const removed = Array.from(
      { length: 1100 },
      (_, index) => `-${index === 300 ? 'TARGET old-side deletion' : 'old deletion '.repeat(10)}`,
    );
    const deletion = `@@ -200,1100 +199,0 @@
${removed.join('\n')}
`;
    const other = `@@ -1500,1 +1000,1 @@
-old
+other
`;
    const diffText = fileDiff(target, deletion + other);
    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText,
      finding: { file: target, line: 500 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('@@ -200,1100 +199,0 @@');
    expect(diff).toContain('-TARGET old-side deletion');
    expect(diff.length).toBeLessThanOrEqual(120000);
  });

  it('centers a large single hunk around the reported line instead of slicing from its start', async () => {
    const target = 'src/core/git-snapshot.ts';
    const lines = Array.from({ length: 1800 }, (_, index) => {
      const label = String(index + 1).padStart(4, '0');
      return paddedLine(`line ${label}${index === 899 ? ' TARGET' : ''}`);
    });
    const huge = fileDiff(target, hunk(1, lines));

    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText: huge,
      finding: { file: target, line: 900 },
    });

    const diff = JSON.parse(independent).diff as string;
    expect(
      diff.startsWith('diff --git a/src/core/git-snapshot.ts b/src/core/git-snapshot.ts\n'),
    ).toBe(true);
    expect(diff).toContain('@@ -0,0 +1,1800 @@ section\n');
    expect(diff).toContain('[earlier diff lines omitted]');
    expect(diff).toMatch(/excerpt starts at old \d+, new \d+/);
    expect(diff).toContain('[later diff lines omitted]');
    expect(diff).toContain('line 0899');
    expect(diff).toContain('line 0900 TARGET');
    expect(diff).toContain('line 0901');
    expect(diff).not.toContain('line 0001');
    expect(diff).not.toContain('line 1800');
    expect(diff.length).toBeLessThanOrEqual(120000);
    expect(diff.length).toBeGreaterThan(119000);
  });

  it('marks an oversized finding line and preserves evidence from both ends', async () => {
    const target = 'src/core/git-snapshot.ts';
    const line = `+PREFIX ${'x'.repeat(130000)} TARGET at the end`;
    const diffText = fileDiff(target, hunk(1, [line]));
    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText,
      finding: { file: target, line: 1 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('+PREFIX');
    expect(diff).toContain('[line excerpt omitted]');
    expect(diff).toContain('TARGET at the end');
    expect(diff.length).toBeLessThanOrEqual(120000);
  });

  it('treats carriage returns and Unicode separators as content rather than Git record boundaries', async () => {
    const target = 'src/core/git-snapshot.ts';
    const decoy = 'src/decoy.ts';
    const embedded = [
      `+payload\rdiff --git a/${decoy} b/${decoy}`,
      '+payload\u2028@@ -99 +99 @@ fake hunk',
      '+TARGET after embedded separators',
      ...Array.from({ length: 1100 }, () => paddedLine('filler')),
    ];
    const diffText = fileDiff(target, hunk(1, embedded));
    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText,
      finding: { file: target, line: 3 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain(`+payload\rdiff --git a/${decoy} b/${decoy}`);
    expect(diff).toContain('+payload\u2028@@ -99 +99 @@ fake hunk');
    expect(diff).toContain('+TARGET after embedded separators');
    expect(diff.split('\n').some((line) => line.startsWith(`diff --git a/${decoy}`))).toBe(false);
    expect(diff.split('\n').some((line) => line.startsWith('@@ -99 +99 @@'))).toBe(false);
  });

  it('omits a global file header instead of slicing it when the target leaves little room', async () => {
    const target = 'src/core/git-snapshot.ts';
    const global = `scripts/${'long-name-'.repeat(15)}.mjs`;
    const own = fileDiff(target, hunk(1, [paddedLine(`TARGET${'x'.repeat(119700)}`)]));
    const globalDiff = fileDiff(global, hunk(1, ['+GLOBAL']));
    const { independent } = await verifyFinding({
      changedFiles: [target, global],
      diffText: own + globalDiff,
      finding: { file: target, line: 1 },
    });

    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('TARGET');
    expect(diff).not.toContain('diff --git a/scripts/');
    expect(diff).not.toContain('GLOBAL');
    expect(diff.length).toBeLessThanOrEqual(120000);
  });

  it('omits incomplete global headers at exact LF boundaries but retains a complete header', async () => {
    const target = 'src/core/git-snapshot.ts';
    const global = fileDiff('scripts/global.mjs', hunk(1, ['+GLOBAL']));
    const records = global.split('\n');
    const afterDiff = records[0]!.length + 1;
    const afterIndex = afterDiff + records[1]!.length + 1;
    const afterHeader = afterIndex + records[2]!.length + records[3]!.length + 2;
    const base = fileDiff(target, hunk(1, ['+TARGET']));

    for (const boundary of [afterDiff, afterIndex, afterHeader]) {
      const padding = 120000 - boundary - base.length;
      const own = fileDiff(target, hunk(1, [`+TARGET${'x'.repeat(padding)}`]));
      expect(own.length).toBe(120000 - boundary);
      const { independent } = await verifyFinding({
        changedFiles: [target, 'scripts/global.mjs'],
        diffText: own + global,
        finding: { file: target, line: 1 },
      });
      const diff = JSON.parse(independent).diff as string;
      expect(diff).toContain('TARGET');
      if (boundary === afterHeader) {
        expect(diff).toContain('diff --git a/scripts/global.mjs b/scripts/global.mjs\n');
        expect(diff).toContain('+++ b/scripts/global.mjs\n');
      } else {
        expect(diff).not.toContain('diff --git a/scripts/global.mjs');
      }
      expect(diff).not.toContain('+GLOBAL');
    }
  });

  it('retains complete mode-only and rename-only global sections at exact boundaries', async () => {
    const target = 'src/core/git-snapshot.ts';
    const sections = [
      'diff --git a/scripts/mode.mjs b/scripts/mode.mjs\nold mode 100644\nnew mode 100755\n',
      'diff --git a/src/old.ts b/src/new.ts\nsimilarity index 100%\nrename from src/old.ts\nrename to src/new.ts\n',
    ];
    const base = fileDiff(target, hunk(1, ['+TARGET']));
    for (const section of sections) {
      const padding = 120000 - section.length - base.length;
      const own = fileDiff(target, hunk(1, [`+TARGET${'x'.repeat(padding)}`]));
      const global = section + '\n' + fileDiff('scripts/later.mjs', hunk(1, ['+LATER']));
      const { independent } = await verifyFinding({
        changedFiles: [target],
        diffText: own + global,
        finding: { file: target, line: 1 },
      });
      const diff = JSON.parse(independent).diff as string;
      expect(diff).toContain(section);
      expect(diff).not.toContain('diff --git a/scripts/later.mjs');
    }
  });

  it('matches quoted Git paths and renamed files without matching similar path names', async () => {
    const oldPath = 'src/odd [old].ts';
    const newPath = 'src/odd [new].ts';
    const similar = 'src/odd x.ts';
    const renamed = `diff --git "a/${oldPath}" "b/${newPath}"
similarity index 100%
rename from "src/odd [old].ts"
rename to "src/odd [new].ts"
--- "a/${oldPath}"
+++ "b/${newPath}"
@@ -4 +4 @@
-old
+TARGET renamed
`;
    const diffText = fileDiff(similar, hunk(1, ['+DECOY'])) + renamed;
    const { independent } = await verifyFinding({
      changedFiles: [similar, newPath],
      diffText,
      finding: { file: `b/${newPath}`, line: 4 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff.startsWith(`diff --git "a/${oldPath}" "b/${newPath}"\n`)).toBe(true);
    expect(diff).toContain('rename from "src/odd [old].ts"\nrename to "src/odd [new].ts"\n');
    expect(diff).toContain('TARGET renamed');
    expect(diff).toContain('DECOY');

    const octalPath = 'src/caf\u00e9.ts';
    const octal = String.raw`diff --git "a/src/caf\303\251.ts" "b/src/caf\303\251.ts"
index 1111111..2222222 100644
--- "a/src/caf\303\251.ts"
+++ "b/src/caf\303\251.ts"
@@ -1 +1 @@
-old
+TARGET octal path
`;
    const { independent: quoted } = await verifyFinding({
      changedFiles: [octalPath],
      diffText: octal,
      finding: { file: octalPath, line: 1 },
    });
    expect(JSON.parse(quoted).diff).toContain('TARGET octal path');
  });

  it('selects a real Git diff with valid old and new hunk counts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'missionspec-ai-review-'));
    const target = 'src/core/git-snapshot.ts';
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    try {
      git(['init', '-b', 'main']);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'Tester']);
      git(['config', 'core.autocrlf', 'false']);
      git(['config', 'diff.noprefix', 'true']);
      git(['config', 'color.ui', 'always']);
      mkdirSync(join(dir, 'src', 'core'), { recursive: true });
      writeFileSync(join(dir, target), 'baseline\nkeep\n');
      git(['add', '--', `:(literal)${target}`]);
      git(['-c', 'commit.gpgsign=false', 'commit', '-m', 'baseline']);
      writeFileSync(join(dir, target), 'baseline\nTARGET from Git\nkeep\n');
      git(['add', '--', `:(literal)${target}`]);
      git(['-c', 'commit.gpgsign=false', 'commit', '-m', 'change']);
      const { readReviewFileDiff } = await import(reviewModule);
      const diffText = readReviewFileDiff('HEAD~1', 'HEAD', target, dir);
      expect(diffText).toContain(`diff --git a/${target} b/${target}\n`);
      expect(diffText).toContain('@@ -1,2 +1,3 @@');
      expect(diffText).not.toContain('\u001b');
      const { independent } = await verifyFinding({
        changedFiles: [target],
        diffText,
        finding: { file: target, line: 2 },
      });
      expect(JSON.parse(independent).diff).toContain('+TARGET from Git');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collects rename metadata from Git and resolves an omitted old-path finding to its destination', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'missionspec-ai-review-rename-'));
    const oldPath = 'src/old.ts';
    const newPath = 'src/new.ts';
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    try {
      git(['init', '-b', 'main']);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'Tester']);
      git(['config', 'core.autocrlf', 'false']);
      mkdirSync(join(dir, 'src'), { recursive: true });
      const baseline = Array.from({ length: 20 }, (_, index) => `line ${index}: baseline content`);
      writeFileSync(join(dir, oldPath), baseline.join('\n') + '\n');
      git(['add', '--', `:(literal)${oldPath}`]);
      git(['-c', 'commit.gpgsign=false', 'commit', '-m', 'baseline']);
      git(['mv', '--', oldPath, newPath]);
      baseline[10] = 'TARGET renamed content';
      writeFileSync(join(dir, newPath), baseline.join('\n') + '\n');
      git(['add', '--', `:(literal)${newPath}`]);
      git(['-c', 'commit.gpgsign=false', 'commit', '-m', 'rename and edit']);

      const { collectReviewRenames, readReviewFileDiff } = await import(reviewModule);
      const status = git(['diff', '--name-status', '-z', '--find-renames', 'HEAD~1...HEAD']);
      const renames = collectReviewRenames(status);
      expect(renames.get(newPath)).toBe(oldPath);
      const changedFiles = git(['diff', '--name-only', '-z', 'HEAD~1...HEAD'])
        .split('\0')
        .filter(Boolean);
      expect(changedFiles).toContain(newPath);
      const readFileDiff = (file: string) => {
        const peer = renames.get(file) ?? [...renames].find(([, source]) => source === file)?.[0];
        return readReviewFileDiff('HEAD~1', 'HEAD', file, dir, peer);
      };
      const diff = readFileDiff(newPath);
      expect(diff).toContain(`diff --git a/${oldPath} b/${newPath}\n`);
      expect(diff).toContain(`rename from ${oldPath}\nrename to ${newPath}\n`);
      expect(diff).toContain('+TARGET renamed content');

      const { independent } = await verifyFinding({
        changedFiles,
        diffText: '',
        finding: { file: oldPath, line: 11 },
        readFileDiff,
        renames,
      });
      expect(JSON.parse(independent).diff).toContain(
        `rename from ${oldPath}\nrename to ${newPath}\n`,
      );
      expect(JSON.parse(independent).diff).toContain('+TARGET renamed content');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('includes both same-path sections and prioritizes the addition for a file-type change', async () => {
    const target = 'src/core/git-snapshot.ts';
    const deleted = `diff --git a/${target} b/${target}
deleted file mode 100644
--- a/${target}
+++ /dev/null
@@ -1,1 +0,0 @@
-old file
`;
    const added = `diff --git a/${target} b/${target}
new file mode 120000
--- /dev/null
+++ b/${target}
@@ -0,0 +1 @@
+TARGET new file
`;
    const diffText = deleted + added;
    const { independent } = await verifyFinding({
      changedFiles: [target],
      diffText,
      finding: { file: target, line: 1 },
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff).toContain('deleted file mode 100644\n');
    expect(diff).toContain('new file mode 120000\n');
    expect(diff).toContain('-old file');
    expect(diff).toContain('+TARGET new file');
    expect(diff.indexOf('deleted file mode')).toBeLessThan(diff.indexOf('new file mode'));

    const largeDeletion = deleted
      .replace(
        '-old file\n',
        Array.from({ length: 1200 }, () => `-${'old '.repeat(30)}`).join('\n') + '\n',
      )
      .replace('@@ -1,1 +0,0 @@', '@@ -1,1200 +0,0 @@');
    const { independent: oversized } = await verifyFinding({
      changedFiles: [target],
      diffText: largeDeletion + added,
      finding: { file: target, line: 1 },
    });
    const oversizedDiff = JSON.parse(oversized).diff as string;
    expect(oversizedDiff).toContain('deleted file mode 100644\n');
    expect(oversizedDiff).toContain('new file mode 120000\n');
    expect(oversizedDiff).toContain('+TARGET new file');
    expect(oversizedDiff.length).toBeLessThanOrEqual(120000);

    const smallDeletion = deleted
      .replace('deleted file mode 100644', 'deleted file mode 120000')
      .replace('-old file', '-old symlink');
    const largeAddition = added
      .replace('new file mode 120000', 'new file mode 100644')
      .replace('+TARGET new file', `+${'x'.repeat(130000)} TARGET oversized addition`);
    const { independent: oversizedAddition } = await verifyFinding({
      changedFiles: [target],
      diffText: smallDeletion + largeAddition,
      finding: { file: target, line: 1 },
    });
    const additionDiff = JSON.parse(oversizedAddition).diff as string;
    expect(additionDiff).toContain('deleted file mode 120000\n');
    expect(additionDiff).toContain('-old symlink');
    expect(additionDiff).toContain('new file mode 100644\n');
    expect(additionDiff).toContain('TARGET oversized addition');
    expect(additionDiff.length).toBeLessThanOrEqual(120000);
  });

  it('loads a known omitted file literally and never passes unsafe finding paths to Git', async () => {
    const target = 'src/core/git-snapshot.ts';
    const own = fileDiff(target, hunk(3, [' context', '+TARGET from omitted file']));
    const earlier = fileDiff('scripts/large.mjs', hunk(1, [paddedLine('EARLIER')]));
    const requested: string[] = [];
    const { independent } = await verifyFinding({
      changedFiles: ['scripts/large.mjs', target],
      diffText: earlier,
      finding: { file: target, line: 4 },
      readFileDiff: (file) => {
        requested.push(file);
        return own;
      },
    });
    expect(requested).toEqual([target]);
    expect(JSON.parse(independent).diff).toContain('TARGET from omitted file');

    const unsafe = [
      '../src/core/git-snapshot.ts',
      '/src/core/git-snapshot.ts',
      'a/../src/core/git-snapshot.ts',
      'C:\\src\\git-snapshot.ts',
    ];
    for (const file of unsafe) {
      const { independent: fallback, verification } = await verifyFinding({
        changedFiles: [target],
        diffText: own,
        finding: { file },
        readFileDiff: (path) => {
          requested.push(path);
          return own;
        },
        expectedOutcome: 'unavailable',
      });
      expect(fallback).toBe('');
      expect(verification?.rationale).toContain('Finding file diff unavailable');
    }
    expect(requested).toEqual([target]);
  });

  it('reports an unavailable requested file instead of prioritizing a different fallback file', async () => {
    const target = 'src/core/git-snapshot.ts';
    const wrong = 'src/wrong.ts';
    const earlier = fileDiff('scripts/earlier.mjs', hunk(1, ['+EARLIER']));
    const requested: string[] = [];
    for (const fallback of [fileDiff(wrong, hunk(1, ['+TARGET wrong file'])), '']) {
      const { independent, verification } = await verifyFinding({
        changedFiles: ['scripts/earlier.mjs', target],
        diffText: earlier,
        finding: { file: target, line: 1 },
        readFileDiff: (file) => {
          requested.push(file);
          return fallback;
        },
        expectedOutcome: 'unavailable',
      });
      expect(independent).toBe('');
      expect(verification?.rationale).toContain(`Finding file diff unavailable for "${target}".`);
    }
    expect(requested).toEqual([target, target]);
  });

  it('records unavailable evidence for missing, null, and empty finding filenames', async () => {
    const target = 'src/core/git-snapshot.ts';
    const diffText = fileDiff(target, hunk(1, ['+TARGET']));
    for (const finding of [{}, { file: null }, { file: '' }]) {
      const { independent, verification } = await verifyFinding({
        changedFiles: [target],
        diffText,
        finding,
        expectedOutcome: 'unavailable',
      });
      expect(independent).toBe('');
      expect(verification?.rationale).toContain('missing filename');
    }
  });

  it('records unavailable evidence when the reported line is outside all hunks or the section has no hunks', async () => {
    const target = 'src/core/git-snapshot.ts';
    const hunkDiff = fileDiff(
      target,
      hunk(
        10,
        Array.from({ length: 6 }, () => ' context'),
      ),
    );
    const modeDiff = `diff --git a/${target} b/${target}
old mode 100644
new mode 100755
`;
    for (const diffText of [hunkDiff, modeDiff]) {
      const { independent, verification } = await verifyFinding({
        changedFiles: [target],
        diffText,
        finding: { file: target, line: 500 },
        expectedOutcome: 'unavailable',
      });
      expect(independent).toBe('');
      expect(verification?.rationale).toContain('reported line 500 is not present in Git hunks');
    }
  });

  it('prefers exact rename sources over stripped Git prefixes and rejects ambiguous exact matches', async () => {
    const oldPath = 'a/src/example.ts';
    const destination = 'lib/example.ts';
    const stripped = 'src/example.ts';
    const renamed = `diff --git a/${oldPath} b/${destination}
similarity index 90%
rename from ${oldPath}
rename to ${destination}
--- a/${oldPath}
+++ b/${destination}
@@ -1 +1 @@
-old
+TARGET renamed source
`;
    const unrelated = fileDiff(stripped, hunk(1, ['+DECOY']));
    const renames = new Map([[destination, oldPath]]);
    const { independent } = await verifyFinding({
      changedFiles: [stripped, destination],
      diffText: unrelated + renamed,
      finding: { file: oldPath, line: 1 },
      renames,
    });
    const diff = JSON.parse(independent).diff as string;
    expect(diff.startsWith(`diff --git a/${oldPath} b/${destination}\n`)).toBe(true);
    expect(diff.indexOf('TARGET renamed source')).toBeLessThan(diff.indexOf('DECOY'));

    const { independent: ambiguous, verification } = await verifyFinding({
      changedFiles: [oldPath, destination],
      diffText: unrelated + renamed,
      finding: { file: oldPath, line: 1 },
      renames,
      expectedOutcome: 'unavailable',
    });
    expect(ambiguous).toBe('');
    expect(verification?.rationale).toContain('Finding file diff unavailable');
  });

  it('records a bounded fallback read error and continues verifying other findings', async () => {
    const { runAiCodeReview } = await import(reviewModule);
    const missing = 'src/missing.ts';
    const present = 'src/present.ts';
    const calls: string[] = [];
    const artifact = await runAiCodeReview({
      repository: repo,
      prNumber: 8,
      baseSha: headSha,
      headSha,
      changedFiles: [missing, present],
      diffText: fileDiff(present, hunk(1, ['+TARGET present'])),
      readFileDiff: (file: string) => {
        expect(file).toBe(missing);
        throw new Error('git failed\n' + 'x'.repeat(1000));
      },
      bearerToken: 'test-token',
      callModel: async (request: { userContent: string }) => {
        calls.push(request.userContent);
        if (calls.length === 1) {
          return {
            findings: [
              { id: 'F-MISSING', severity: 'high', file: missing },
              { id: 'F-PRESENT', severity: 'high', file: present, line: 1 },
            ],
          };
        }
        return { outcome: 'confirmed', rationale: 'Present file verified.' };
      },
    });
    expect(calls).toHaveLength(2);
    expect(artifact.findings).toMatchObject([
      {
        id: 'F-MISSING',
        verification: { outcome: 'unavailable' },
      },
      {
        id: 'F-PRESENT',
        verification: { outcome: 'confirmed' },
      },
    ]);
    expect(artifact.findings[0].verification.rationale).toContain('git failed');
    expect(artifact.findings[0].verification.rationale.length).toBeLessThan(400);
  });

  it('preserves an explicit or invalid verifier outcome as unavailable rather than confirmed', async () => {
    const target = 'src/core/git-snapshot.ts';
    const diffText = fileDiff(target, hunk(1, ['+TARGET']));
    for (const modelOutcome of ['unavailable', 'invalid']) {
      const { verification } = await verifyFinding({
        changedFiles: [target],
        diffText,
        finding: { file: target, line: 1 },
        modelOutcome,
        expectedOutcome: 'unavailable',
        verifierCalled: true,
      });
      expect(verification?.outcome).toBe('unavailable');
      if (modelOutcome === 'invalid') {
        expect(verification?.rationale).toContain('invalid outcome');
      }
    }
  });
});
