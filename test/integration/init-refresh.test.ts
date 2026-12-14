import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakePromptAdapter, runCli } from '../../src/index.js';
import { SimulatedCrashError, faultInjector } from '../../src/core/fault-injection.js';
import { readJsonSync, sha256File } from '../../src/core/record-store.js';
import type { ManagedSkillsManifest, WriterRecord } from '../../src/core/types.js';
import { CANONICAL_SKILL_NAMES } from '../../src/hosts/types.js';

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-init-test-'));
  tempDirs.push(dir);
  const real = fs.realpathSync.native(dir);
  execFileSync('git', ['init', '-b', 'main'], { cwd: real });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: real });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: real });
  return real;
}

function createBufferStreams() {
  let stdout = '';
  let stderr = '';
  return {
    streams: {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

afterEach(() => {
  faultInjector.clearAll();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Recoverable init (A14), Host Adapters, MISSIONSPEC.md & skills refresh (P1-T4)', () => {
  it('installs all 8 skills for copilot, codex, and claude with identical content and produces zero diff on repeat init', async () => {
    const repo = makeTempRepo();
    const io1 = createBufferStreams();
    const code1 = await runCli(
      ['node', 'missionspec', 'init', '--agents', 'copilot,codex,claude', '--yes', '--json'],
      { cwd: repo, streams: io1.streams, prompt: new FakePromptAdapter({ interactive: false }) },
    );
    expect(code1).toBe(0);
    const res1 = JSON.parse(io1.getStdout());
    expect(res1.ok).toBe(true);
    // 1 MISSIONSPEC.md + 3 * 8 skills = 25 files
    expect(res1.data.created.length).toBe(25);
    expect(res1.data.conflicted).toEqual([]);

    // Verify all 8 skills exist in .github/skills, .agents/skills, and .claude/skills and match byte-for-byte
    for (const skill of CANONICAL_SKILL_NAMES) {
      const copilotBytes = fs.readFileSync(
        path.join(repo, `.github/skills/${skill}/SKILL.md`),
        'utf8',
      );
      const codexBytes = fs.readFileSync(
        path.join(repo, `.agents/skills/${skill}/SKILL.md`),
        'utf8',
      );
      const claudeBytes = fs.readFileSync(
        path.join(repo, `.claude/skills/${skill}/SKILL.md`),
        'utf8',
      );
      expect(copilotBytes).toBe(codexBytes);
      expect(codexBytes).toBe(claudeBytes);
      expect(copilotBytes).toContain(`name: ${skill}`);
    }

    // Commit everything and run init again -> zero git diff and exit 0
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'baseline init'], { cwd: repo });

    const io2 = createBufferStreams();
    const code2 = await runCli(
      ['node', 'missionspec', 'init', '--agents', 'copilot,codex,claude', '--yes', '--json'],
      { cwd: repo, streams: io2.streams, prompt: new FakePromptAdapter({ interactive: false }) },
    );
    expect(code2).toBe(0);
    const res2 = JSON.parse(io2.getStdout());
    expect(res2.data.created).toEqual([]);
    expect(res2.data.updated).toEqual([]);
    expect(res2.data.kept.length).toBe(25);
    expect(res2.data.sourceWorktreeId).toBe(res1.data.sourceWorktreeId);

    const gitDiff = execFileSync('git', ['status', '--porcelain'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    expect(gitDiff).toBe('');
  });

  it('preserves pre-existing unmanaged files and user-edited managed skills, returning exit 4 (FILE_CONFLICT)', async () => {
    const repo = makeTempRepo();
    // Create a user-owned MISSIONSPEC.md before init
    const customMap = '# Custom User Map\nDo not overwrite me.\n';
    fs.writeFileSync(path.join(repo, 'MISSIONSPEC.md'), customMap, 'utf8');

    const io1 = createBufferStreams();
    const code1 = await runCli(
      ['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'],
      { cwd: repo, streams: io1.streams, prompt: new FakePromptAdapter({ interactive: false }) },
    );
    expect(code1).toBe(4);
    const res1 = JSON.parse(io1.getStdout());
    expect(res1.ok).toBe(false);
    expect(res1.data.conflicted).toEqual(['MISSIONSPEC.md']);
    expect(res1.data.created.length).toBe(8);
    expect(fs.readFileSync(path.join(repo, 'MISSIONSPEC.md'), 'utf8')).toBe(customMap);

    // Now edit one of the installed managed skills and run skills refresh
    const editedSkillRel = '.github/skills/missionspec/SKILL.md';
    const editedSkillAbs = path.join(repo, editedSkillRel);
    const editedContent = `${fs.readFileSync(editedSkillAbs, 'utf8')}\n# User Local Customization\n`;
    fs.writeFileSync(editedSkillAbs, editedContent, 'utf8');

    const io2 = createBufferStreams();
    const code2 = await runCli(['node', 'missionspec', 'skills', 'refresh', '--yes', '--json'], {
      cwd: repo,
      streams: io2.streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });
    expect(code2).toBe(4);
    const res2 = JSON.parse(io2.getStdout());
    expect(res2.data.conflicted).toContain('MISSIONSPEC.md');
    expect(res2.data.conflicted).toContain(editedSkillRel);
    expect(fs.readFileSync(editedSkillAbs, 'utf8')).toBe(editedContent);
  });

  it('recovers an interrupted init when the developer edited the first installed skill (A14)', async () => {
    const repo = makeTempRepo();
    faultInjector.armCrash('init_after_first_skill_install', 1);

    // First run crashes right after installing the first skill file (.github/skills/missionspec-archive/SKILL.md)
    await expect(
      (async () => {
        const { executeInit } = await import('../../src/hosts/installer.js');
        await executeInit({
          cwd: repo,
          agents: ['copilot'],
          yes: true,
          prompt: new FakePromptAdapter({ interactive: false }),
        });
      })(),
    ).rejects.toThrowError(SimulatedCrashError);

    const firstInstalledRel = '.github/skills/missionspec-archive/SKILL.md';
    const firstInstalledAbs = path.join(repo, firstInstalledRel);
    expect(fs.existsSync(firstInstalledAbs)).toBe(true);
    expect(fs.existsSync(path.join(repo, '.missionspec/managed-skills.json'))).toBe(false);

    // Developer appends a visible marker to that first installed skill file during the interruption (A14)
    const editedBytes = `${fs.readFileSync(firstInstalledAbs, 'utf8')}\n<!-- developer-marker-a14 -->\n`;
    fs.writeFileSync(firstInstalledAbs, editedBytes, 'utf8');
    const editedHash = sha256File(firstInstalledAbs);

    // Rerun the same candidate, family, and flags
    const ioRetry = createBufferStreams();
    const retryCode = await runCli(
      ['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'],
      { cwd: repo, streams: ioRetry.streams, prompt: new FakePromptAdapter({ interactive: false }) },
    );
    expect(retryCode).toBe(4);
    const retryJson = JSON.parse(ioRetry.getStdout());
    expect(retryJson.ok).toBe(false);
    expect(retryJson.data.conflicted).toEqual([firstInstalledRel]);
    expect(retryJson.errors[0]?.path).toBe(firstInstalledRel);

    // Edited file bytes are preserved intact
    expect(sha256File(firstInstalledAbs)).toBe(editedHash);

    // Inspect final managed-skills.json: edited file is omitted from new managed ownership,
    // while MISSIONSPEC.md and the other 7 skills are present and verified
    const manifest = readJsonSync<ManagedSkillsManifest>(
      'managed-skills',
      path.join(repo, '.missionspec/managed-skills.json'),
    );
    const managedPaths = manifest.files.map((f) => f.path);
    expect(managedPaths).not.toContain(firstInstalledRel);
    expect(managedPaths).toContain('MISSIONSPEC.md');
    expect(managedPaths.length).toBe(8); // MISSIONSPEC.md + 7 unedited skills

    // Writer generation remains 0
    const writer = readJsonSync<WriterRecord>(
      'writer',
      path.join(repo, '.missionspec/.runtime/writer.json'),
    );
    expect(writer.generation).toBe(0);
  });

  it('recovers an interrupted init cleanly when no developer edit occurred and after manifest publication (A14 retry controls)', async () => {
    const repo = makeTempRepo();
    faultInjector.armCrash('init_after_first_skill_install', 1);

    await expect(
      (async () => {
        const { executeInit } = await import('../../src/hosts/installer.js');
        await executeInit({
          cwd: repo,
          agents: ['copilot'],
          yes: true,
          prompt: new FakePromptAdapter({ interactive: false }),
        });
      })(),
    ).rejects.toThrowError(SimulatedCrashError);

    // Retry without developer edit -> exit 0, all 9 files in managed-skills.json
    const io1 = createBufferStreams();
    const code1 = await runCli(
      ['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'],
      { cwd: repo, streams: io1.streams, prompt: new FakePromptAdapter({ interactive: false }) },
    );
    expect(code1).toBe(0);
    const res1 = JSON.parse(io1.getStdout());
    expect(res1.ok).toBe(true);
    expect(res1.data.conflicted).toEqual([]);

    // Interrupt after manifest publication and retry -> exit 0, zero diff
    faultInjector.armCrash('init_after_manifest_publish', 1);
    await expect(
      (async () => {
        const { executeInit } = await import('../../src/hosts/installer.js');
        await executeInit({
          cwd: repo,
          agents: ['copilot'],
          yes: true,
          prompt: new FakePromptAdapter({ interactive: false }),
        });
      })(),
    ).rejects.toThrowError(SimulatedCrashError);

    const io2 = createBufferStreams();
    const code2 = await runCli(
      ['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'],
      { cwd: repo, streams: io2.streams, prompt: new FakePromptAdapter({ interactive: false }) },
    );
    expect(code2).toBe(0);
    const res2 = JSON.parse(io2.getStdout());
    expect(res2.data.sourceWorktreeId).toBe(res1.data.sourceWorktreeId);
  });
});
