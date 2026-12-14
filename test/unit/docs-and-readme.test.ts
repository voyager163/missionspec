import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('README, Documentation Skeleton & Governance Files (P0-T4)', () => {
  const rootDir = path.resolve(import.meta.dirname, '../..');

  it('includes all required sections and picture embeds in README.md', () => {
    const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
    expect(readme).toContain('<picture>');
    expect(readme).toContain('./assets/missionspec-hero-dark.png');
    expect(readme).toContain('./assets/missionspec-hero-light.png');
    expect(readme).toContain(
      'Agree on behavior, approve the exact revision, and keep verification honest—inside your Git repository.',
    );
    expect(readme).toContain('## Philosophy');
    expect(readme).toContain('## See It in Action');
    expect(readme).toContain('## What the Records Look Like');
    expect(readme).toContain('## Quick Start');
    expect(readme).toContain('## How It Works');
    expect(readme).toContain('./assets/missionspec-lifecycle-dark.png');
    expect(readme).toContain('## Supported Clients');
    expect(readme).toContain('docs/qualification/v1-qualification-bundle.json');
    expect(readme).toContain('## CLI at a Glance');
    expect(readme).toContain('## Why MissionSpec');
    expect(readme).toContain('## Documentation, Contributing, Acknowledgements & License');
  });

  it('provides all required docs and governance files', () => {
    const requiredPaths = [
      'AGENTS.md',
      '.github/copilot-instructions.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CHANGELOG.md',
      'LICENSE',
      '.github/ISSUE_TEMPLATE/bug_report.yml',
      '.github/ISSUE_TEMPLATE/feature_request.yml',
      '.github/pull_request_template.md',
      'docs/getting-started.md',
      'docs/concepts.md',
      'docs/cli.md',
      'docs/skills.md',
      'docs/clients.md',
      'docs/design/missionspec-v1-technical-design-v0.32.md',
      'docs/plan/v1-implementation-plan.md',
      'docs/plan/acceptance-matrix.md',
    ];
    for (const rel of requiredPaths) {
      expect(fs.existsSync(path.join(rootDir, rel)), `Missing ${rel}`).toBe(true);
    }
  });
});
