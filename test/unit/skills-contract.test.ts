import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CANONICAL_SKILL_NAMES } from '../../src/hosts/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const skillsRoot = path.join(repoRoot, 'skills');

const KNOWN_CLI_SUBCOMMANDS = new Set([
  'init',
  'skills',
  'change',
  'spec',
  'status',
  'validate',
  'approve',
  'task',
  'resume',
  'pause',
  'checkpoint',
  'check',
  'diagnose',
  'archive',
  'recover',
  'adapter',
]);

function parseFrontmatter(markdown: string): { name?: string; description?: string; body: string } {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized);
  if (!match) {
    throw new Error('Missing YAML frontmatter block');
  }
  const yamlBlock = match[1]!;
  const body = match[2]!;
  const out: { name?: string; description?: string; body: string } = { body };
  for (const line of yamlBlock.split('\n')) {
    const idx = line.indexOf(':');
    if (idx !== -1) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key === 'name') out.name = val;
      if (key === 'description') out.description = val;
    }
  }
  return out;
}

describe('Canonical Eight Agent Skills Contract (P2-T5, A42, A43, A44)', () => {
  it('verifies all 8 canonical skills exist, have valid frontmatter, and only reference real CLI subcommands', () => {
    expect(CANONICAL_SKILL_NAMES).toHaveLength(8);

    for (const skillName of CANONICAL_SKILL_NAMES) {
      const skillPath = path.join(skillsRoot, skillName, 'SKILL.md');
      expect(fs.existsSync(skillPath)).toBe(true);

      const raw = fs.readFileSync(skillPath, 'utf8');
      const fm = parseFrontmatter(raw);
      expect(fm.name).toBe(skillName);
      expect(fm.description).toBeTruthy();
      expect(fm.description!.length).toBeGreaterThan(20);

      // Extract all `missionspec <subcommand>` invocations from CLI Commands Called section
      const cmdMatches = [...fm.body.matchAll(/`missionspec\s+([a-z-]+)\b/g)];
      expect(cmdMatches.length).toBeGreaterThan(0);
      for (const m of cmdMatches) {
        const subcmd = m[1]!;
        expect(KNOWN_CLI_SUBCOMMANDS.has(subcmd)).toBe(true);
      }
    }
  });

  it('forbids any agent skill from invoking missionspec approve and requires Review to stop for developer terminal approval', () => {
    for (const skillName of CANONICAL_SKILL_NAMES) {
      const skillPath = path.join(skillsRoot, skillName, 'SKILL.md');
      const raw = fs.readFileSync(skillPath, 'utf8').replace(/\r\n/g, '\n');

      // Extract the "## CLI Commands Called" section
      const cliSectionMatch = /## CLI Commands Called\n([\s\S]*?)\n## /.exec(raw);
      expect(cliSectionMatch).not.toBeNull();
      const cliSection = cliSectionMatch![1]!;
      expect(cliSection).not.toContain('missionspec approve');
    }

    const reviewRaw = fs.readFileSync(
      path.join(skillsRoot, 'missionspec-review', 'SKILL.md'),
      'utf8',
    );
    expect(reviewRaw).toMatch(/Never executes `missionspec approve`/i);
    expect(reviewRaw).toMatch(/never writes `approval\.json`/i);
    expect(reviewRaw).toContain('missionspec approve <id> --revision <sha256-digest>');
    expect(reviewRaw).toContain('--from-checkpoint <checkpoint-id>');
  });

  it('enforces read-only defaults for Router and Discovery (A4, A41)', () => {
    const routerRaw = fs.readFileSync(path.join(skillsRoot, 'missionspec', 'SKILL.md'), 'utf8');
    expect(routerRaw).toMatch(/Zero writes/i);
    expect(routerRaw).toMatch(/read-only/i);

    const discoveryRaw = fs.readFileSync(
      path.join(skillsRoot, 'missionspec-discovery', 'SKILL.md'),
      'utf8',
    );
    expect(discoveryRaw).toMatch(/Read-only by default \(`A4`\)/);
    expect(discoveryRaw).toContain('A41');
  });

  it('enforces A42 (first developer outcome), A43 (worked examples), and A44 (pinned versioned security rules)', () => {
    const draftRaw = fs.readFileSync(
      path.join(skillsRoot, 'missionspec-draft', 'SKILL.md'),
      'utf8',
    );
    const breakdownRaw = fs.readFileSync(
      path.join(skillsRoot, 'missionspec-task-breakdown', 'SKILL.md'),
      'utf8',
    );
    const reviewRaw = fs.readFileSync(
      path.join(skillsRoot, 'missionspec-review', 'SKILL.md'),
      'utf8',
    );
    const discoveryRaw = fs.readFileSync(
      path.join(skillsRoot, 'missionspec-discovery', 'SKILL.md'),
      'utf8',
    );

    // A42: First developer outcome prioritized in Draft, Task Breakdown, and Review
    expect(draftRaw).toContain('A42');
    expect(draftRaw).toMatch(/First Developer Outcome/i);
    expect(breakdownRaw).toContain('A42');
    expect(breakdownRaw).toMatch(/first developer outcome/i);
    expect(reviewRaw).toContain('A42');

    // A43: Worked examples (initial state, action, expected result) in Discovery, Draft, and Review
    expect(discoveryRaw).toContain('A43');
    expect(draftRaw).toContain('A43');
    expect(reviewRaw).toContain('A43');
    expect(reviewRaw).toMatch(/worked example/i);

    // A44: Versioned security rules & flagging moving "latest" links in Draft and Review
    expect(draftRaw).toContain('A44');
    expect(draftRaw).toMatch(/never use a moving `"latest"` reference/i);
    expect(reviewRaw).toContain('A44');
    expect(reviewRaw).toMatch(/flag any moving `"latest"` references/i);
  });
});
