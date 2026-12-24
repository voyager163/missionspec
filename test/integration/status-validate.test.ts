import childProcessDefault, { execFileSync } from 'node:child_process';
import fsDefault from 'node:fs';
import * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FakePromptAdapter,
  captureGitTwoLayerSnapshot,
  compareGitTwoLayerSnapshot,
  computeRequirementDigest,
  getDirtyApplicationPaths,
  resolveSafeWorktreePath,
  runCli,
  writeJsonAtomicSync,
} from '../../src/index.js';
import {
  computeApplicationTreeDigest,
  detectSubmoduleGitlinkDrift,
  findCleanLfsWorkingPaths,
  indexHasSplitLinkExtension,
  parseAndAssertSupportedGitVersion,
  parseSystemAutoCrlfFromConfigText,
  partitionGitPathArgs,
  partitionGitStdinPaths,
  readPinnedRegularFileInRootSync,
  readGlobalGitAutoCrlfPureFsSync,
  readGlobalGitUserNamePureFsSync,
  readWin32SystemAutoCrlfPureFsSync,
  resetWin32SystemAutoCrlfCacheForTest,
  resolveGitUserName,
  resolveHeadSha,
  resolveSourceCheckout,
  runGit,
  withGitObservationScope,
} from '../../src/core/git-observer.js';
import { relevantStatus } from '../../src/core/git-snapshot.js';
import type { CanonicalRequirement } from '../../src/core/types.js';

const tempDirs: string[] = [];
const realSpawn = childProcessDefault.spawn;
const realExecFile = childProcessDefault.execFile;
const samePath = (a: unknown, b: string) => {
  if (typeof a !== 'string') return false;
  try { return process.platform === 'win32' ? fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase() : fs.realpathSync.native(a) === fs.realpathSync.native(b); }
  catch { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); }
};

function makeInitializedRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-status-validate-'));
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
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('Pure Validation Engine (validate) & Read-Only status (P1-T6, A5, A6)', () => {
  const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
  const critA = 'AC-11111111-1111-4111-8111-111111111111';
  const critB = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
  const task1 = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

  it('validates a complete change, enforces A5 criterion removal rules, and keeps revision stable under CRLF/key reorder', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Seed canonical requirement with criteria A and B (A5 fixture)
    const canonicalReq: CanonicalRequirement = {
      id: reqId,
      title: 'Installer preservation',
      statement: 'Repeating init preserves edited skills.',
      criteria: [
        { id: critA, description: 'Criterion A', evidenceMode: 'runnable' },
        { id: critB, description: 'Criterion B to be removed', evidenceMode: 'none' },
      ],
    };
    const expectedDigest = computeRequirementDigest(canonicalReq);
    writeJsonAtomicSync('canonical-spec', path.join(repo, '.missionspec/specs/installer.json'), {
      schemaVersion: 1,
      capability: 'installer',
      requirements: [canonicalReq],
    });

    await runCli(
      [
        'node',
        'missionspec',
        'change',
        'new',
        'repeat-init',
        '--title',
        'Repeat init',
        '--json',
      ],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    // Replace canonical requirement with A alone WITHOUT declaring removedCriteria -> must fail with CRITERION_REMOVAL_UNDECLARED (exit 1)
    writeJsonAtomicSync(
      'requirements',
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      {
        schemaVersion: 1,
        edits: [
          {
            op: 'replace',
            capability: 'installer',
            requirementId: reqId,
            expectedDigest,
            requirement: {
              id: reqId,
              title: 'Installer preservation',
              statement: 'Repeating init preserves edited skills.',
              criteria: [
                {
                  id: critA,
                  description: 'Criterion A',
                  evidenceMode: 'runnable',
                  checkIds: ['repeat-init'],
                },
              ],
            },
          },
        ],
      },
    );
    writeJsonAtomicSync(
      'tasks',
      path.join(repo, '.missionspec/changes/repeat-init/tasks.json'),
      {
        schemaVersion: 1,
        tasks: [
          {
            id: task1,
            title: 'Verify criterion A',
            criteria: [critA],
            dependsOn: [],
          },
        ],
        checks: [
          {
            id: 'repeat-init',
            runner: 'local',
            argv: ['npm', 'test'],
            cwd: '.',
            timeoutSeconds: 60,
          },
        ],
      },
    );

    const ioFail = createBufferStreams();
    const codeFail = await runCli(
      ['node', 'missionspec', 'validate', 'repeat-init', '--json'],
      { cwd: repo, streams: ioFail.streams },
    );
    expect(codeFail).toBe(1);
    const failJson = JSON.parse(ioFail.getStdout());
    expect(failJson.ok).toBe(false);
    expect(failJson.errors[0]?.code).toBe('CRITERION_REMOVAL_UNDECLARED');
    expect(failJson.errors[0]?.relatedIds).toContain(critB);

    // Now declare removedCriteria for B with a reason -> validate passes (exit 0)!
    writeJsonAtomicSync(
      'requirements',
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      {
        schemaVersion: 1,
        edits: [
          {
            op: 'replace',
            capability: 'installer',
            requirementId: reqId,
            expectedDigest,
            removedCriteria: [
              {
                criterionId: critB,
                reason: 'The deprecated text-only warning is being retired.',
              },
            ],
            requirement: {
              id: reqId,
              title: 'Installer preservation',
              statement: 'Repeating init preserves edited skills.',
              criteria: [
                {
                  id: critA,
                  description: 'Criterion A',
                  evidenceMode: 'runnable',
                  checkIds: ['repeat-init'],
                },
              ],
            },
          },
        ],
      },
    );

    const ioPass = createBufferStreams();
    const codePass = await runCli(
      ['node', 'missionspec', 'validate', 'repeat-init', '--json'],
      { cwd: repo, streams: ioPass.streams },
    );
    expect(codePass).toBe(0);
    expect(JSON.parse(ioPass.getStdout()).data.valid).toBe(true);

    // Check status detail and verify revision digest stability when proposal.md uses CRLF
    const ioStatus1 = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatus1.streams,
    });
    const status1 = JSON.parse(ioStatus1.getStdout()).data;
    expect(status1.state).toBe('draft');
    expect(status1.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(status1.nextSteps[0]).toEqual({
      action: 'review_and_approve',
      actor: 'developer',
      changeId: 'repeat-init',
      revision: status1.revision,
      message: 'Review the repeat-init plan and approve this revision.',
    });

    const proposalPath = path.join(repo, '.missionspec/changes/repeat-init/proposal.md');
    const lfProposal = fs.readFileSync(proposalPath, 'utf8');
    fs.writeFileSync(proposalPath, lfProposal.replace(/\n/g, '\r\n'), 'utf8');

    const ioStatus2 = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', 'repeat-init', '--json'], {
      cwd: repo,
      streams: ioStatus2.streams,
    });
    const status2 = JSON.parse(ioStatus2.getStdout()).data;
    expect(status2.revision).toBe(status1.revision);
  });

  it('preserves two active changes on status read and produces diagnostics without crashing list mode on a malformed record', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    // Zero active changes -> start_discovery
    const ioZero = createBufferStreams();
    await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioZero.streams,
    });
    expect(JSON.parse(ioZero.getStdout()).data.nextSteps[0]?.action).toBe('start_discovery');

    // Create two changes: alpha and beta
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'alpha', '--title', 'Alpha change', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );
    await runCli(
      ['node', 'missionspec', 'change', 'new', 'beta', '--title', 'Beta change', '--json'],
      { cwd: repo, streams: createBufferStreams().streams },
    );

    // Corrupt beta/requirements.json with invalid JSON
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/beta/requirements.json'),
      '{broken json',
      'utf8',
    );

    // List mode must still exit 0, list both changes, surface diagnostics on beta, and offer select_change
    const ioList = createBufferStreams();
    const listCode = await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioList.streams,
    });
    expect(listCode).toBe(0);
    const listData = JSON.parse(ioList.getStdout()).data;
    expect(listData.changes.map((c: { id: string }) => c.id)).toEqual(['alpha', 'beta']);
    const betaEntry = listData.changes.find((c: { id: string }) => c.id === 'beta');
    expect(betaEntry.diagnostics.length).toBeGreaterThan(0);
    expect(listData.nextSteps[0]?.action).toBe('select_change');
  });

  it('prevents global Trace2 and repository-configured Git filters from running or writing during read-only observations', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    const isolatedHome = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-isolated-home-')),
    );
    tempDirs.push(isolatedHome);
    const filterBinDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-filter-bin-')),
    );
    tempDirs.push(filterBinDir);

    const homeTraceFile = resolveSafeWorktreePath(repo, 'home-trace2-output.event');
    const repoTraceFile = resolveSafeWorktreePath(repo, 'repo-trace2-output.event');
    const filterMarkerFile = path.join(filterBinDir, 'filter-invoked.marker');
    const filterScriptPath = path.join(filterBinDir, 'record-filter.mjs');
    fs.writeFileSync(
      filterScriptPath,
      `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(filterMarkerFile)}, 'invoked');\nprocess.stdin.pipe(process.stdout);\n`,
      'utf8',
    );
    const filterCmd = `"${process.execPath.replace(/\\/g, '/')}" "${filterScriptPath.replace(/\\/g, '/')}"`;

    fs.writeFileSync(resolveSafeWorktreePath(repo, '.gitattributes'), '*.txt filter=rec\n', 'utf8');
    const trackedTxt = resolveSafeWorktreePath(repo, 'tracked-filter-target.txt');
    fs.writeFileSync(trackedTxt, 'alpha\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed tracked filter target'], { cwd: repo });
    execFileSync('git', ['config', 'filter.rec.clean', filterCmd], { cwd: repo });
    execFileSync('git', ['config', 'filter.rec.required', 'true'], { cwd: repo });

    fs.writeFileSync(
      path.join(isolatedHome, '.gitconfig'),
      `[trace2]\n\teventTarget = ${homeTraceFile.replace(/\\/g, '/')}\n\tnormalTarget = ${homeTraceFile.replace(/\\/g, '/')}\n`,
      'utf8',
    );
    execFileSync('git', ['config', 'trace2.eventTarget', repoTraceFile], { cwd: repo });

    // Positive control: stale tracked file + raw git status invokes both HOME Trace2 and repo clean filter
    const bump1 = new Date(Date.now() + 5000);
    fs.utimesSync(trackedTxt, bump1, bump1);
    execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status'], {
      cwd: repo,
      env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
    });
    expect(fs.existsSync(homeTraceFile)).toBe(true);
    expect(fs.existsSync(filterMarkerFile)).toBe(true);
    fs.unlinkSync(homeTraceFile);
    fs.unlinkSync(filterMarkerFile);

    // Bump tracked file mtime again so .git/index stat entry is stale during MissionSpec observations
    const bump2 = new Date(Date.now() + 10000);
    fs.utimesSync(trackedTxt, bump2, bump2);

    const snapshotTree = (rootDir: string): string => {
      const out: string[] = [];
      const walk = (cur: string, rel: string) => {
        for (const ent of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          const childRel = rel ? `${rel}/${ent.name}` : ent.name;
          const childAbs = resolveSafeWorktreePath(rootDir, childRel);
          const st = fs.lstatSync(childAbs, { bigint: true });
          if (st.isDirectory()) {
            out.push(`d:${childRel}:${st.mtimeNs}`);
            walk(childAbs, childRel);
          } else if (st.isFile()) {
            out.push(`f:${childRel}:${st.size}:${st.mtimeNs}`);
          }
        }
      };
      walk(rootDir, '');
      return out.join('\n');
    };

    const beforeTree = snapshotTree(repo);
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    try {
      process.env.HOME = isolatedHome;
      process.env.USERPROFILE = isolatedHome;
      const dirtyPaths = await getDirtyApplicationPaths(repo);
      expect(dirtyPaths).toEqual([]);
      const io = createBufferStreams();
      const code = await runCli(['node', 'missionspec', 'status', '--json'], {
        cwd: repo,
        streams: io.streams,
      });
      expect(code).toBe(0);
      expect(fs.existsSync(homeTraceFile)).toBe(false);
      expect(fs.existsSync(repoTraceFile)).toBe(false);
      expect(fs.existsSync(filterMarkerFile)).toBe(false);
      expect(snapshotTree(repo)).toBe(beforeTree);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
    }
  });

  it('neutralizes filters declared via [include] and linked-worktree config.worktree, and fails closed on invalid config or .git bindings', async () => {
    const repo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: repo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });

    const filterBinDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-inc-filter-')),
    );
    tempDirs.push(filterBinDir);
    const incMarker = path.join(filterBinDir, 'inc-filter.marker');
    const wtMarker = path.join(filterBinDir, 'wt-filter.marker');
    const incScript = path.join(filterBinDir, 'inc-filter.mjs');
    const wtScript = path.join(filterBinDir, 'wt-filter.mjs');
    fs.writeFileSync(
      incScript,
      `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(incMarker)}, 'inc');\nprocess.stdin.pipe(process.stdout);\n`,
      'utf8',
    );
    fs.writeFileSync(
      wtScript,
      `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(wtMarker)}, 'wt');\nprocess.stdin.pipe(process.stdout);\n`,
      'utf8',
    );
    const incCmd = `"${process.execPath.replace(/\\/g, '/')}" "${incScript.replace(/\\/g, '/')}"`;
    const wtCmd = `"${process.execPath.replace(/\\/g, '/')}" "${wtScript.replace(/\\/g, '/')}"`;

    fs.writeFileSync(
      resolveSafeWorktreePath(repo, '.gitattributes'),
      '*.inc filter=incdrv\n*.wt filter=wtdrv\n',
      'utf8',
    );
    const trackedInc = resolveSafeWorktreePath(repo, 'sample.inc');
    const trackedWt = resolveSafeWorktreePath(repo, 'sample.wt');
    fs.writeFileSync(trackedInc, 'inc-v1\n', 'utf8');
    fs.writeFileSync(trackedWt, 'wt-v1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed included & worktree filter targets'], { cwd: repo });

    const linkedParent = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-linked-wt-')),
    );
    tempDirs.push(linkedParent);
    const linkedWt = path.join(linkedParent, 'wt');
    execFileSync('git', ['worktree', 'add', '--detach', linkedWt, 'HEAD'], { cwd: repo });

    // Configure [include] inside .git/included-filters.cfg + inactive [includeIf] + worktreeConfig
    const repoGitConfigPath = resolveSafeWorktreePath(repo, '.git/config', '.git');
    const repoIncludedCfgPath = resolveSafeWorktreePath(repo, '.git/included-filters.cfg', '.git');
    const repoCondCfgPath = resolveSafeWorktreePath(repo, '.git/cond-other.cfg', '.git');
    fs.writeFileSync(
      repoIncludedCfgPath,
      `[filter "incdrv"]\n\tclean = \\\n\t\t${incCmd}\n\trequired = true\n`,
      'utf8',
    );
    fs.writeFileSync(repoCondCfgPath, `[user]\n\tname = Inactive Branch User\n`, 'utf8');
    fs.appendFileSync(
      repoGitConfigPath,
      `\n[diff]\n\talgorithm = patience\n[include]\n\tpath = ./included-filters.cfg\n[includeIf "onbranch:never-active-branch"]\n\tpath = ./cond-other.cfg\n[extensions]\n\tworktreeConfig = true\n`,
      'utf8',
    );
    expect(await resolveGitUserName(repo)).toBe('Tester');
    execFileSync('git', ['config', '--worktree', 'filter.wtdrv.clean', wtCmd], { cwd: linkedWt });
    execFileSync('git', ['config', '--worktree', 'filter.wtdrv.required', 'true'], {
      cwd: linkedWt,
    });

    // Positive control: raw git status in linked worktree invokes both [include] and config.worktree filters
    const bump0 = new Date(Date.now() + 5000);
    fs.utimesSync(resolveSafeWorktreePath(linkedWt, 'sample.inc'), bump0, bump0);
    fs.utimesSync(resolveSafeWorktreePath(linkedWt, 'sample.wt'), bump0, bump0);
    execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status'], {
      cwd: linkedWt,
    });
    expect(fs.existsSync(incMarker)).toBe(true);
    expect(fs.existsSync(wtMarker)).toBe(true);
    fs.unlinkSync(incMarker);
    fs.unlinkSync(wtMarker);

    const bump = new Date(Date.now() + 10000);
    fs.utimesSync(resolveSafeWorktreePath(linkedWt, 'sample.inc'), bump, bump);
    fs.utimesSync(resolveSafeWorktreePath(linkedWt, 'sample.wt'), bump, bump);

    // Verify zero writes even when TMPDIR points inside the checkout
    const prevTmpDir = process.env.TMPDIR;
    try {
      process.env.TMPDIR = repo;
      expect(await getDirtyApplicationPaths(repo)).toEqual([]);
      expect(await getDirtyApplicationPaths(linkedWt)).toEqual([]);
    } finally {
      if (prevTmpDir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prevTmpDir;
    }
    expect(fs.existsSync(incMarker)).toBe(false);
    expect(fs.existsSync(wtMarker)).toBe(false);

    // Split-index layout fails closed before launching Git, preserving mtimeNs & ctimeNs of .git/index and sharedindex.*
    execFileSync('git', ['update-index', '--split-index'], { cwd: repo });
    const gitAdminPath = resolveSafeWorktreePath(repo, '.git', '.git');
    const sharedIndexName = fs.readdirSync(gitAdminPath).find((n) => n.startsWith('sharedindex.'));
    expect(sharedIndexName).toBeTruthy();
    const indexPath = resolveSafeWorktreePath(repo, '.git/index', '.git');
    const sharedPath = resolveSafeWorktreePath(repo, `.git/${sharedIndexName!}`, '.git');
    const idxBefore = fs.lstatSync(indexPath, { bigint: true });
    const sharedBefore = fs.lstatSync(sharedPath, { bigint: true });
    await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'OPERATION_FAILED' });
    const idxAfter = fs.lstatSync(indexPath, { bigint: true });
    const sharedAfter = fs.lstatSync(sharedPath, { bigint: true });
    expect(idxAfter.mtimeNs).toBe(idxBefore.mtimeNs);
    expect(idxAfter.ctimeNs).toBe(idxBefore.ctimeNs);
    expect(sharedAfter.mtimeNs).toBe(sharedBefore.mtimeNs);
    expect(sharedAfter.ctimeNs).toBe(sharedBefore.ctimeNs);
    execFileSync('git', ['update-index', '--no-split-index'], { cwd: repo });
    expect(fs.existsSync(sharedPath)).toBe(true);
    const orphanBefore = fs.lstatSync(sharedPath, { bigint: true });
    expect(await getDirtyApplicationPaths(repo)).toEqual([]);
    const orphanAfter = fs.lstatSync(sharedPath, { bigint: true });
    expect([orphanAfter.mtimeNs, orphanAfter.ctimeNs]).toEqual([orphanBefore.mtimeNs, orphanBefore.ctimeNs]);

    // Real v4 index with multiple prefix-compressed paths works cleanly without false split-index classification
    execFileSync('git', ['update-index', '--index-version', '4'], { cwd: repo });
    expect(indexHasSplitLinkExtension(fs.readFileSync(indexPath), 20)).toBe(false);
    expect(await getDirtyApplicationPaths(repo)).toEqual([]);
    execFileSync('git', ['update-index', '--index-version', '2'], { cwd: repo });

    // Symlink below .git/objects, symlink inside .git/refs, and non-UTF-8 .git/config fail closed before launching Git
    const fanoutDir = resolveSafeWorktreePath(repo, '.git/objects/zz', '.git/objects');
    fs.mkdirSync(fanoutDir, { recursive: true });
    const objSym = path.join(fanoutDir, 'badlink');
    fs.symlinkSync(path.join(filterBinDir, 'external.cfg'), objSym);
    await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'OPERATION_FAILED' });
    fs.unlinkSync(objSym);
    fs.rmdirSync(fanoutDir);

    const refSym = path.join(resolveSafeWorktreePath(repo, '.git/refs/heads', '.git/refs'), 'sym-branch');
    fs.symlinkSync(path.join(filterBinDir, 'external.cfg'), refSym);
    await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'OPERATION_FAILED' });
    fs.unlinkSync(refSym);

    const savedCfgBuf = fs.readFileSync(repoGitConfigPath);
    fs.writeFileSync(
      repoGitConfigPath,
      Buffer.concat([savedCfgBuf, Buffer.from([0x5b, 0x66, 0x69, 0x6c, 0x74, 0x65, 0x72, 0x20, 0x22, 0xff, 0xfe, 0x22, 0x5d, 0x0a])]),
    );
    await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'OPERATION_FAILED' });
    fs.writeFileSync(repoGitConfigPath, savedCfgBuf);

    // Symlinked .git/index (both external and intra-worktree) fails closed before launching Git
    const savedIndexBytes = fs.readFileSync(indexPath);
    const externalIdx = path.join(filterBinDir, 'ext.index');
    fs.writeFileSync(externalIdx, savedIndexBytes);
    fs.unlinkSync(indexPath);
    fs.symlinkSync(externalIdx, indexPath);
    await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'INVALID_PATH' });
    fs.unlinkSync(indexPath);
    fs.symlinkSync(resolveSafeWorktreePath(repo, '.git/HEAD', '.git'), indexPath);
    await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'OPERATION_FAILED' });
    fs.unlinkSync(indexPath);
    fs.writeFileSync(indexPath, savedIndexBytes);

    // Failure case 1: External [include] escaping verified roots must fail closed before invoking Git
    const externalCfg = path.join(filterBinDir, 'external.cfg');
    fs.writeFileSync(externalCfg, `[filter "ext"]\n\tclean = ${incCmd}\n`, 'utf8');
    const origConfig = fs.readFileSync(repoGitConfigPath, 'utf8');
    fs.writeFileSync(
      repoGitConfigPath,
      `${origConfig}\n[include]\n\tpath = ${externalCfg.replace(/\\/g, '/')}\n`,
      'utf8',
    );
    const ioExtFail = createBufferStreams();
    const extExit = await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioExtFail.streams,
    });
    expect(extExit).toBe(1);
    expect(JSON.parse(ioExtFail.getStdout()).errors[0].code).toBe('OPERATION_FAILED');
    fs.writeFileSync(repoGitConfigPath, origConfig, 'utf8');

    // Failure case 2: Standalone .git/commondir delegation must fail closed before invoking Git
    const commonDirLeaf = resolveSafeWorktreePath(repo, '.git/commondir', '.git');
    fs.writeFileSync(commonDirLeaf, filterBinDir, 'utf8');
    const ioCommonFail = createBufferStreams();
    const commonExit = await runCli(['node', 'missionspec', 'status', '--json'], {
      cwd: repo,
      streams: ioCommonFail.streams,
    });
    expect(commonExit).toBe(1);
    expect(JSON.parse(ioCommonFail.getStdout()).errors[0].code).toBe('OPERATION_FAILED');
    fs.unlinkSync(commonDirLeaf);

    // Failure case 3: Parent ".." include traversal, %(prefix) include, and conflicting core.worktree fail closed
    for (const badBlock of [
      `[include]\n\tpath = ../sample.inc`,
      `[include]\n\tpath = %(prefix)/etc/gitconfig`,
      `[core]\n\tworktree = ${filterBinDir.replace(/\\/g, '/')}`,
    ]) {
      fs.writeFileSync(repoGitConfigPath, `${origConfig}\n${badBlock}\n`, 'utf8');
      await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({
        code: 'OPERATION_FAILED',
      });
    }
    fs.writeFileSync(repoGitConfigPath, origConfig, 'utf8');

    // Failure case 4: Linked worktree with tampered reciprocal gitdir backlink must fail closed
    const worktreesRoot = resolveSafeWorktreePath(repo, '.git/worktrees', '.git');
    const wtNames = fs.readdirSync(worktreesRoot);
    expect(wtNames.length).toBe(1);
    const wtName = wtNames[0]!;
    expect(/^[A-Za-z0-9._-]+$/.test(wtName)).toBe(true);
    const gitdirLeaf = resolveSafeWorktreePath(
      repo,
      `.git/worktrees/${wtName}/gitdir`,
      '.git/worktrees',
    );
    const backlinkBefore = fs.readFileSync(gitdirLeaf, 'utf8').trim();
    expect(fs.realpathSync.native(path.dirname(path.resolve(path.dirname(gitdirLeaf), backlinkBefore)))).toBe(
      linkedWt,
    );
    const wtCommonLeaf = resolveSafeWorktreePath(
      repo,
      `.git/worktrees/${wtName}/commondir`,
      '.git/worktrees',
    );
    const savedWtCommon = fs.readFileSync(wtCommonLeaf, 'utf8');
    const symInsideWtAdmin = path.join(path.dirname(wtCommonLeaf), 'sym-hop');
    fs.symlinkSync(filterBinDir, symInsideWtAdmin);
    fs.writeFileSync(wtCommonLeaf, 'sym-hop/../../..\n', 'utf8');
    await expect(getDirtyApplicationPaths(linkedWt)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
    });
    fs.unlinkSync(symInsideWtAdmin);
    fs.writeFileSync(wtCommonLeaf, savedWtCommon, 'utf8');

    fs.writeFileSync(gitdirLeaf, `${resolveSafeWorktreePath(repo, '.git', '.git')}\n`, 'utf8');
    await expect(getDirtyApplicationPaths(linkedWt)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
    });
  });

  it('suppresses submodule filters while detecting submodule HEAD drift, ignores relative PATH shims, preserves global user.name, and enforces Git >= 2.46.0', async () => {
    const subOrigin = makeInitializedRepo();
    const helperDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-sub-helper-')),
    );
    tempDirs.push(helperDir);
    const subMarker = path.join(helperDir, 'sub-filter.marker');
    const subScript = path.join(helperDir, 'sub-filter.mjs');
    fs.writeFileSync(
      subScript,
      `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(subMarker)}, 'sub');\nprocess.stdin.pipe(process.stdout);\n`,
      'utf8',
    );
    fs.writeFileSync(resolveSafeWorktreePath(subOrigin, '.gitattributes'), '*.txt filter=subf\n', 'utf8');
    fs.writeFileSync(resolveSafeWorktreePath(subOrigin, 's.txt'), 'sub\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: subOrigin });
    execFileSync('git', ['commit', '-m', 'sub init'], { cwd: subOrigin });

    const parentRepo = makeInitializedRepo();
    await runCli(['node', 'missionspec', 'init', '--agents', 'copilot', '--yes', '--json'], {
      cwd: parentRepo,
      streams: createBufferStreams().streams,
      prompt: new FakePromptAdapter({ interactive: false }),
    });
    execFileSync(
      'git',
      ['-c', 'protocol.file.allow=always', 'submodule', 'add', subOrigin, 'vendor/sub'],
      { cwd: parentRepo },
    );
    execFileSync('git', ['add', '.'], { cwd: parentRepo });
    execFileSync('git', ['commit', '-m', 'add submodule'], { cwd: parentRepo });

    const subGitDir = resolveSafeWorktreePath(parentRepo, '.git/modules/vendor/sub', '.git');
    const subCmd = `"${process.execPath.replace(/\\/g, '/')}" "${subScript.replace(/\\/g, '/')}"`;
    execFileSync('git', ['--git-dir', subGitDir, 'config', 'filter.subf.clean', subCmd]);
    execFileSync('git', ['--git-dir', subGitDir, 'config', 'filter.subf.required', 'true']);
    // Explicit per-submodule ignore=none must still never allow parent status to invoke submodule filter
    execFileSync('git', ['config', 'submodule.vendor/sub.ignore', 'none'], { cwd: parentRepo });
    const subBump = new Date(Date.now() + 10000);
    fs.utimesSync(resolveSafeWorktreePath(parentRepo, 'vendor/sub/s.txt'), subBump, subBump);

    const decoyMarker = path.join(helperDir, 'decoy-git.marker');
    const decoyGitName = process.platform === 'win32' ? 'git.cmd' : 'git';
    const decoyGit = resolveSafeWorktreePath(parentRepo, decoyGitName);
    fs.writeFileSync(
      decoyGit,
      process.platform === 'win32'
        ? `@echo decoy > "${decoyMarker}"\r\n@exit /b 1\r\n`
        : `#!/bin/sh\necho decoy > "${decoyMarker}"\nexit 1\n`,
      { mode: 0o755 },
    );

    const prevPath = process.env.PATH;
    try {
      process.env.PATH = `.${path.delimiter}${parentRepo}${path.delimiter}${prevPath ?? ''}`;
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName]);
      expect(fs.existsSync(subMarker)).toBe(false);
      expect(fs.existsSync(decoyMarker)).toBe(false);

      // Handoff two-layer snapshot records submodule working-layer state and detects drift with parent index unchanged
      const snapClean = await captureGitTwoLayerSnapshot(parentRepo);
      const subCheckoutDir = resolveSafeWorktreePath(parentRepo, 'vendor/sub');
      const subTracked = resolveSafeWorktreePath(parentRepo, 'vendor/sub/s.txt');
      const subUntracked = resolveSafeWorktreePath(parentRepo, 'vendor/sub/new.txt');
      fs.writeFileSync(subTracked, 'sub-modified\n', 'utf8');
      const snapEdited = await captureGitTwoLayerSnapshot(parentRepo);
      const driftCmp = compareGitTwoLayerSnapshot(snapClean, snapEdited);
      expect(driftCmp.hasAnyDrift).toBe(true);
      expect(driftCmp.workingDriftPaths).toContain('vendor/sub');
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      expect(fs.existsSync(subMarker)).toBe(false);

      fs.writeFileSync(subTracked, 'sub\n', 'utf8');
      fs.writeFileSync(subUntracked, 'untracked\n', 'utf8');
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      expect(fs.existsSync(subMarker)).toBe(false);
      fs.unlinkSync(subUntracked);

      fs.writeFileSync(subTracked, 'sub-staged\n', 'utf8');
      execFileSync(
        'git',
        ['-c', 'filter.subf.clean=', '-c', 'filter.subf.required=false', 'add', 's.txt'],
        { cwd: subCheckoutDir, env: { ...process.env, PATH: prevPath } },
      );
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      expect(fs.existsSync(subMarker)).toBe(false);

      // Commit inside submodule AND stage new gitlink pointer in parent index: staged gitlink update must still be dirty
      execFileSync(
        'git',
        [
          '-c',
          'user.name=T',
          '-c',
          'user.email=t@e.com',
          '-c',
          'filter.subf.clean=',
          '-c',
          'filter.subf.required=false',
          'commit',
          '-m',
          'sub head drift',
        ],
        { cwd: subCheckoutDir, env: { ...process.env, PATH: prevPath } },
      );
      fs.utimesSync(subTracked, new Date(Date.now() + 20000), new Date(Date.now() + 20000));
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      expect((await captureGitTwoLayerSnapshot(parentRepo)).dirtyPaths).toContain('vendor/sub');
      execFileSync('git', ['add', 'vendor/sub'], {
        cwd: parentRepo,
        env: { ...process.env, PATH: prevPath },
      });
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      const staged = await detectSubmoduleGitlinkDrift(parentRepo);
      expect(staged.stagedPaths).toContain('vendor/sub');
      expect(staged.workingPaths).not.toContain('vendor/sub');
      expect((await captureGitTwoLayerSnapshot(parentRepo)).dirtyPaths).toContain('vendor/sub');
      expect(fs.existsSync(subMarker)).toBe(false);

      // Commit staged gitlink in parent, then replace/remove vendor/sub checkout -> must report dirty (F-004)
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e.com', 'commit', '-m', 'sync sub'], {
        cwd: parentRepo,
        env: { ...process.env, PATH: prevPath },
      });
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName]);
      fs.rmSync(subCheckoutDir, { recursive: true, force: true });
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      fs.writeFileSync(subCheckoutDir, 'replaced-by-file\n', 'utf8');
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
      fs.unlinkSync(subCheckoutDir);
      fs.mkdirSync(path.join(subCheckoutDir, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(subCheckoutDir, 'nested', 'a.txt'), 'v1\n', 'utf8');
      const snapNoGit1 = await captureGitTwoLayerSnapshot(parentRepo);
      fs.writeFileSync(path.join(subCheckoutDir, 'nested', 'a.txt'), 'v2\n', 'utf8');
      const snapNoGit2 = await captureGitTwoLayerSnapshot(parentRepo);
      expect(compareGitTwoLayerSnapshot(snapNoGit1, snapNoGit2).workingDriftPaths).toContain('vendor/sub');

      // External core.excludesFile cannot hide untracked application files (F-003)
      const extIgnore = path.join(helperDir, 'ext.ignore');
      fs.writeFileSync(extIgnore, `${decoyGitName}\n`, 'utf8');
      execFileSync('git', ['config', 'core.excludesFile', extIgnore], {
        cwd: parentRepo,
        env: { ...process.env, PATH: prevPath },
      });
      expect(await getDirtyApplicationPaths(parentRepo)).toEqual([decoyGitName, 'vendor/sub'].sort());
    } finally {
      process.env.PATH = prevPath;
    }

    // Committed SHA-256 repository with gitlink reports clean when checkout matches HEAD (F-005)
    const shaSub = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-sha256-sub-')));
    const shaMain = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-sha256-main-')));
    tempDirs.push(shaSub, shaMain);
    for (const r of [shaSub, shaMain]) {
      execFileSync('git', ['init', '--object-format=sha256', '-b', 'main'], { cwd: r });
      execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: r });
      execFileSync('git', ['config', 'user.name', 'T'], { cwd: r });
    }
    fs.writeFileSync(resolveSafeWorktreePath(shaSub, 'f.txt'), 'ok\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: shaSub });
    execFileSync('git', ['commit', '-m', 's1'], { cwd: shaSub });
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', shaSub, 'sub'], {
      cwd: shaMain,
    });
    execFileSync('git', ['commit', '-m', 'm1'], { cwd: shaMain });
    expect(await getDirtyApplicationPaths(shaMain)).toEqual([]);
    const shaCheckout = resolveSafeWorktreePath(shaMain, 'sub');
    fs.writeFileSync(resolveSafeWorktreePath(shaCheckout, '.gitattributes'), '*.bin filter=lfs\n', 'utf8');
    execFileSync('git', ['add', '.gitattributes'], { cwd: shaCheckout });
    const lfsBytes = Buffer.from([1, 2, 3]);
    const lfsHash = (await import('node:crypto')).createHash('sha256').update(lfsBytes).digest('hex');
    const lfsPointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${lfsHash}\nsize ${lfsBytes.length}\n`;
    const lfsOid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: shaCheckout, input: lfsPointer, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${lfsOid},asset.bin`], { cwd: shaCheckout });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e.com', 'commit', '-m', 'sub LFS'], { cwd: shaCheckout });
    execFileSync('git', ['add', 'sub'], { cwd: shaMain });
    execFileSync('git', ['commit', '-m', 'sync LFS gitlink'], { cwd: shaMain });
    fs.writeFileSync(resolveSafeWorktreePath(shaCheckout, 'asset.bin'), lfsBytes);
    expect(await getDirtyApplicationPaths(shaMain)).toEqual([]);
    execFileSync('git', ['update-index', '--skip-worktree', '--', 'sub'], { cwd: shaMain });
    fs.rmSync(resolveSafeWorktreePath(shaMain, 'sub'), { recursive: true, force: true });
    expect(await getDirtyApplicationPaths(shaMain)).toEqual([]);

    // Global user.name pure-fs attribution when repo user.name is unset
    execFileSync('git', ['config', '--unset', 'user.name'], { cwd: parentRepo });
    fs.writeFileSync(path.join(helperDir, 'identity.cfg'), '[user]\n\tname = Global Operator\n', 'utf8');
    fs.writeFileSync(path.join(helperDir, '.gitconfig'), '[include]\n\tpath = ./identity.cfg\n', 'utf8');
    expect(readGlobalGitUserNamePureFsSync({ HOME: helperDir, USERPROFILE: helperDir })).toBe('Global Operator');
    const prevHome = process.env.HOME;
    try {
      process.env.HOME = helperDir;
      expect(await resolveGitUserName(parentRepo)).toBe('Global Operator');
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }

    expect(parseAndAssertSupportedGitVersion('git version 2.46.0')).toEqual({ major: 2, minor: 46 });
    expect(() => parseAndAssertSupportedGitVersion('git version 2.45.0')).toThrow(/Git >= 2\.46\.0/);
  }, 60000);

  it('refuses lazy promisor fetches in partial clones so .git/objects and worktree stay untouched', async () => {
    const originRepo = makeInitializedRepo();
    execFileSync('git', ['config', 'uploadpack.allowfilter', 'true'], { cwd: originRepo });
    execFileSync('git', ['config', 'uploadpack.allowanysha1inwant', 'true'], { cwd: originRepo });
    fs.writeFileSync(resolveSafeWorktreePath(originRepo, 'app.txt'), 'hello partial\n', 'utf8');
    execFileSync('git', ['add', 'app.txt'], { cwd: originRepo });
    execFileSync('git', ['commit', '-m', 'c1'], { cwd: originRepo });
    fs.mkdirSync(resolveSafeWorktreePath(originRepo, 'sub'), { recursive: true });
    fs.writeFileSync(resolveSafeWorktreePath(originRepo, 'sub/deep.txt'), 'deep\n', 'utf8');
    execFileSync('git', ['add', 'sub/deep.txt'], { cwd: originRepo });
    execFileSync('git', ['commit', '-m', 'c2'], { cwd: originRepo });

    const cloneParent = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-partial-clone-')),
    );
    tempDirs.push(cloneParent);
    const partialRepo = path.join(cloneParent, 'partial');
    const originUrl = `file://${originRepo.replace(/\\/g, '/')}`;
    execFileSync('git', ['clone', '--filter=tree:0', '--no-checkout', originUrl, partialRepo]);

    const snapshotObjects = (rootRepo: string): string[] => {
      const entries: string[] = [];
      const walk = (rel: string) => {
        const cur = resolveSafeWorktreePath(rootRepo, rel, '.git');
        for (const ent of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          const nextRel = `${rel}/${ent.name}`;
          const nextAbs = resolveSafeWorktreePath(rootRepo, nextRel, '.git');
          if (ent.isDirectory()) walk(nextRel);
          else entries.push(`${nextRel}:${fs.statSync(nextAbs).size}`);
        }
      };
      walk('.git/objects');
      return entries;
    };

    const beforeObjects = snapshotObjects(partialRepo);
    const beforeWorktree = fs.readdirSync(partialRepo).sort();

    await expect(computeApplicationTreeDigest(partialRepo)).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
    });

    expect(snapshotObjects(partialRepo)).toEqual(beforeObjects);
    expect(fs.readdirSync(partialRepo).sort()).toEqual(beforeWorktree);
  });

  it('rejects implicit Git info symlinks and tracks exact terminal branch names', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'tracked.txt'), 'tracked\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
    const headOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const gitDir = resolveSafeWorktreePath(repo, '.git', '.git');
    const info = resolveSafeWorktreePath(repo, '.git/info', '.git');
    fs.writeFileSync(path.join(info, 'exclude'), 'hidden.txt\n', 'utf8');
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'hidden.txt'), 'hidden\n', 'utf8');
    expect(await getDirtyApplicationPaths(repo)).toEqual([]);
    fs.unlinkSync(path.join(info, 'exclude'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-info-'));
    tempDirs.push(outside);
    fs.writeFileSync(path.join(outside, 'exclude'), 'hidden.txt\n', 'utf8');
    const movedInfo = path.join(gitDir, 'saved-info');
    fs.renameSync(info, movedInfo);
    fs.symlinkSync(outside, info);
    await expect(getDirtyApplicationPaths(repo)).rejects.toThrow();
    fs.unlinkSync(info);
    fs.renameSync(movedInfo, info);
    expect(await getDirtyApplicationPaths(repo)).toContain('hidden.txt');
    execFileSync('git', ['branch', 'one', headOid], { cwd: repo });
    execFileSync('git', ['branch', 'two', headOid], { cwd: repo });
    fs.writeFileSync(path.join(gitDir, 'refs', 'heads', 'alias'), 'ref: refs/heads/one\n', 'utf8');
    fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/alias\n', 'utf8');
    expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: 'refs/heads/one' });
    fs.writeFileSync(path.join(gitDir, 'refs', 'heads', 'alias'), 'ref: refs/heads/two\n', 'utf8');
    expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: 'refs/heads/two' });
    const branch = 'topic\u00a0';
    execFileSync('git', ['branch', branch, headOid], { cwd: repo });
    execFileSync('git', ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], { cwd: repo });
    expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: `refs/heads/${branch}` });
    expect(await resolveHeadSha(repo)).toBe(headOid);
    execFileSync('git', ['pack-refs', '--all', '--prune'], { cwd: repo });
    expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: `refs/heads/${branch}` });
    expect(await resolveHeadSha(repo)).toBe(headOid);
  });

  it('does not read a tracked child through a working-tree parent replaced by a symlink', async () => {
    const repo = makeInitializedRepo();
    const dir = resolveSafeWorktreePath(repo, 'dir');
    fs.mkdirSync(dir);
    const tracked = resolveSafeWorktreePath(repo, 'dir/tracked.txt');
    fs.writeFileSync(tracked, 'tracked\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-snapshot-outside-'));
    tempDirs.push(outside);
    fs.writeFileSync(path.join(outside, 'tracked.txt'), 'outside-secret\n', 'utf8');
    fs.renameSync(dir, resolveSafeWorktreePath(repo, 'original'));
    fs.symlinkSync(outside, dir);
    const snap = await captureGitTwoLayerSnapshot(repo);
    expect(snap.workingLayer['dir/tracked.txt']).toEqual({ kind: 'absent' });
    const leaf = resolveSafeWorktreePath(repo, 'leaf');
    fs.symlinkSync(outside, leaf);
    expect((await captureGitTwoLayerSnapshot(repo)).workingLayer.leaf).toMatchObject({ kind: 'symlink' });
  });

  it('reads Windows system core.autocrlf directly from gitconfig without spawning git or activating system Trace2', () => {
    const fakeSysRoot = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-fake-sysgit-')),
    );
    tempDirs.push(fakeSysRoot);
    const cmdDir = path.join(fakeSysRoot, 'cmd');
    const etcDir = path.join(fakeSysRoot, 'etc');
    fs.mkdirSync(cmdDir, { recursive: true });
    fs.mkdirSync(etcDir, { recursive: true });
    fs.writeFileSync(path.join(cmdDir, 'git.exe'), 'placeholder', 'utf8');

    const traceTarget = path.join(fakeSysRoot, 'system-trace2.event');
    const sysGitConfig = path.join(etcDir, 'gitconfig');
    fs.writeFileSync(
      sysGitConfig,
      `[trace2]\n\teventTarget = ${traceTarget.replace(/\\/g, '/')}\n[core]\n\tautocrlf = input\n`,
      'utf8',
    );

    resetWin32SystemAutoCrlfCacheForTest();
    expect(
      readWin32SystemAutoCrlfPureFsSync({
        platform: 'win32',
        pathEnv: cmdDir,
      }),
    ).toBe('input');
    expect(fs.existsSync(traceTarget)).toBe(false);
    expect(parseSystemAutoCrlfFromConfigText('[core]\n\tautocrlf = true\n')).toBe('true');
    expect(parseSystemAutoCrlfFromConfigText('[core]\n\tautocrlf = invalid\n')).toBeNull();
  });

  it('uses active conditional includes and only the linked checkout private configuration', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'seed.txt'), 'seed\n', 'utf8');
    execFileSync('git', ['add', 'seed.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
    const common = resolveSafeWorktreePath(repo, '.git', '.git');
    const config = path.join(common, 'config');
    fs.writeFileSync(path.join(common, 'active.cfg'), '[user]\n\tname = Active Branch User\n', 'utf8');
    fs.appendFileSync(config, '\n[includeIf "onbranch:main"]\n\tpath = ./active.cfg\n[extensions]\n\tworktreeConfig = true\n', 'utf8');
    expect(await resolveGitUserName(repo)).toBe('Active Branch User');
    const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-private-config-')));
    tempDirs.push(parent);
    const linked = path.join(parent, 'linked');
    execFileSync('git', ['worktree', 'add', '--detach', linked, 'HEAD'], { cwd: repo });
    const linkedAdmin = path.resolve(linked, execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir'], { cwd: linked, encoding: 'utf8' }).trim());
    fs.writeFileSync(path.join(linkedAdmin, 'config'), '[user]\nname = Private Admin\n[core]\nbare = true\n');
    expect(execFileSync('git', ['config', '--get', 'user.name'], { cwd: linked, encoding: 'utf8' }).trim()).toBe('Tester');
    expect(await resolveGitUserName(linked)).toBe('Tester');
    const relative = path.relative(linkedAdmin, linked).split(path.sep).join('/');
    execFileSync('git', ['config', '--worktree', 'core.worktree', relative], { cwd: linked });
    expect(path.resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: linked, encoding: 'utf8' }).trim())).toBe(path.resolve(linked));
    expect(await getDirtyApplicationPaths(linked)).toEqual([]);
    execFileSync('git', ['config', '--worktree', 'user.name', 'Main Only'], { cwd: repo });
    execFileSync('git', ['config', '--worktree', 'core.worktree', repo], { cwd: repo });
    expect(await resolveGitUserName(repo)).toBe('Main Only');

    expect(await resolveGitUserName(linked)).toBe('Tester');
    expect(await getDirtyApplicationPaths(linked)).toEqual([]);
    execFileSync('git', ['config', '--worktree', 'user.name', 'Linked Only'], { cwd: linked });
    expect(await resolveGitUserName(linked)).toBe('Linked Only');
    expect(await resolveGitUserName(repo)).toBe('Main Only');
    execFileSync('git', ['config', '--worktree', '--unset', 'user.name'], { cwd: repo });
    fs.writeFileSync(path.join(common, 'glob.cfg'), '[user]\n\tname = Glob User\n', 'utf8');
    fs.appendFileSync(config, '\n[includeIf "onbranch:feature/**/review"]\n\tpath = ./glob.cfg\n', 'utf8');
    execFileSync('git', ['switch', '-c', 'feature/review'], { cwd: repo });
    expect(await resolveGitUserName(repo)).toBe('Glob User');
    fs.writeFileSync(path.join(common, 'gitdir.cfg'), '[user]\n\tname = Gitdir User\n', 'utf8');
    fs.appendFileSync(config, '\n[includeIf "gitdir:.git"]\n\tpath = ./gitdir.cfg\n', 'utf8');
    expect(await resolveGitUserName(repo)).toBe('Gitdir User');
    fs.writeFileSync(path.join(common, 'inactive.cfg'), '[core]\n\tbare = true\n[extensions]\n\trefStorage = reftable\n', 'utf8');
    fs.appendFileSync(config, '\n[includeIf "onbranch:never-active"]\n\tpath = ./inactive.cfg\n', 'utf8');
    expect(await getDirtyApplicationPaths(repo)).toEqual([]);
    execFileSync('git', ['pack-refs', '--all', '--prune'], { cwd: repo });
    execFileSync('git', ['commit', '--allow-empty', '-m', 'advance packed branch'], { cwd: repo });
    expect(await resolveHeadSha(repo)).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
    fs.mkdirSync(path.join(linkedAdmin, 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(linkedAdmin, 'refs', 'heads', 'main'), `${'f'.repeat(40)}\n`);
    fs.writeFileSync(path.join(linkedAdmin, 'HEAD'), 'ref: refs/heads/main\n');
    expect(await resolveHeadSha(linked)).toBe(execFileSync('git', ['rev-parse', 'main'], { cwd: repo, encoding: 'utf8' }).trim());
    fs.writeFileSync(path.join(linkedAdmin, 'refs', 'heads', 'private-only'), `${'e'.repeat(40)}\n`);
    fs.writeFileSync(path.join(linkedAdmin, 'HEAD'), 'ref: refs/heads/private-only\n');
    expect(await resolveHeadSha(linked)).toBeNull();
    expect(() => execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: linked, stdio: 'ignore' })).toThrow();
  });

  it('accepts submodule administrative directories registered under a linked worktree', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n', 'utf8');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const holder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-linked-submodule-')));
    tempDirs.push(holder);
    const linked = path.join(holder, 'linked');
    execFileSync('git', ['worktree', 'add', '--detach', linked, 'HEAD'], { cwd: parent });
    const admin = path.resolve(linked, execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir'], { cwd: linked, encoding: 'utf8' }).trim());
    const sub = resolveSafeWorktreePath(linked, 'vendor/sub');
    fs.rmSync(sub, { recursive: true, force: true });
    const subAdmin = path.join(admin, 'modules', 'vendor', 'sub');
    fs.mkdirSync(path.dirname(subAdmin), { recursive: true });
    execFileSync('git', ['clone', `--separate-git-dir=${subAdmin}`, origin, sub], { cwd: linked });
    expect(await getDirtyApplicationPaths(linked)).toEqual([]);
    const original = realSpawn;
    let launches = 0;
    const spy = vi.spyOn(childProcessDefault, 'spawn').mockImplementation((...args) => {
      if (Array.isArray(args[1]) && args[1].some((arg) => arg === 'ls-files' || arg === 'ls-tree')) launches++;
      return Reflect.apply(original, childProcessDefault, args);
    });

    syncBuiltinESMExports();
    try {
      await withGitObservationScope(async () => {
        const [a, b] = await Promise.all([captureGitTwoLayerSnapshot(linked), captureGitTwoLayerSnapshot(linked)]);
        expect(a.workingLayer['vendor/sub']).toMatchObject({ kind: 'regular', mode: '160000' });
        expect(b.workingLayer['vendor/sub']).toEqual(a.workingLayer['vendor/sub']);
        expect(launches).toBe(4);
        let release = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const held = withGitObservationScope(async () => { await getDirtyApplicationPaths(origin); await gate; }, origin);
        try {
          expect(await getDirtyApplicationPaths(linked)).toEqual([]);
          fs.writeFileSync(path.join(sub, 'seed.txt'), 'dirty\n');
          expect(await getDirtyApplicationPaths(linked)).toEqual(['vendor/sub']);
        } finally { release(); await held; }
      }, linked);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    fs.writeFileSync(path.join(sub, 'seed.txt'), 'seed\n');
    let release!: () => void, reached!: () => void, delayed = false;
    const gate = new Promise<void>((r) => { release = r; }), ready = new Promise<void>((r) => { reached = r; });
    const delay = vi.spyOn(childProcessDefault, 'spawn').mockImplementation((...args) => {
      const child = Reflect.apply(original, childProcessDefault, args);
      if (!delayed && samePath(args[2]?.cwd, linked) && Array.isArray(args[1]) && args[1].includes('ls-files')) {
        delayed = true;
        child.on = new Proxy(child.on, { apply(target, self, values) {
          if (values[0] === 'close') { reached(); return Reflect.apply(target, self, ['close', (...event: unknown[]) => gate.then(() => values[1](...event))]); }
          return Reflect.apply(target, self, values);
        } });
      }
      return child;
    });
    syncBuiltinESMExports();
    try {
      await withGitObservationScope(async () => {
        const older = getDirtyApplicationPaths(linked);
        await ready;
        fs.writeFileSync(path.join(sub, 'seed.txt'), 'dirty\n');
        expect(await getDirtyApplicationPaths(linked)).toEqual(['vendor/sub']);
        release(); await older;
      });
    } finally { release(); delay.mockRestore(); syncBuiltinESMExports(); }
    fs.rmSync(sub, { recursive: true, force: true });
    fs.symlinkSync(origin, sub);
    expect((await captureGitTwoLayerSnapshot(linked)).workingLayer['vendor/sub']).toMatchObject({ kind: 'symlink' });
    fs.unlinkSync(sub);
    fs.mkdirSync(sub);
    fs.symlinkSync(origin, path.join(sub, 'leaf'));
    expect((await captureGitTwoLayerSnapshot(linked)).workingLayer['vendor/sub']).toMatchObject({ mode: '160000' });
    fs.rmSync(path.dirname(sub), { recursive: true, force: true });
    execFileSync('git', ['update-index', '--skip-worktree', '--', 'vendor/sub'], { cwd: linked });
    expect(await getDirtyApplicationPaths(linked)).toEqual([]);
    expect((await captureGitTwoLayerSnapshot(linked)).dirtyPaths).toEqual([]);
  }, 60000);

  it('accepts a populated linked worktree backed by a bare repository', async () => {
    const origin = makeInitializedRepo(), holder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-bare-linked-')));
    tempDirs.push(holder);
    fs.writeFileSync(path.join(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: origin });
    const bare = path.join(holder, 'bare.git'), linked = path.join(holder, 'linked');
    execFileSync('git', ['clone', '--bare', origin, bare], { cwd: holder });
    execFileSync('git', ['--git-dir', bare, 'worktree', 'add', linked, 'main'], { cwd: holder });
    expect(await getDirtyApplicationPaths(linked)).toEqual([]);
    expect((await captureGitTwoLayerSnapshot(linked)).headSha).toBe(await resolveHeadSha(linked));
  });

  it('rejects working-tree drift while a snapshot is collecting', async () => {
    const repo = makeInitializedRepo();
    const file = path.join(repo, 'seed.txt');
    fs.writeFileSync(file, 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
    const original = fsDefault.openSync;
    let changed = false;
    const spy = vi.spyOn(fsDefault, 'openSync').mockImplementation((...args) => {
      if (!changed && samePath(args[0], file)) { changed = true; fs.writeFileSync(file, 'changed\n'); }
      return Reflect.apply(original, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(captureGitTwoLayerSnapshot(repo)).rejects.toThrow(/working tree changed/);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it('derives submodule dirtiness from the recursive snapshot when a file changes after drift detection', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub');
    const dotGit = path.join(sub, '.git'), file = path.join(sub, 'seed.txt');
    const baseline = await captureGitTwoLayerSnapshot(parent);
    expect(baseline.dirtyPaths).toEqual([]);
    const real = fsDefault.lstatSync;
    let sawDrift = false, changed = false;
    const spy = vi.spyOn(fsDefault, 'lstatSync').mockImplementation((...args) => {
      if (samePath(args[0], dotGit)) {
        const stack = new Error().stack ?? '';
        if (stack.includes('detectSubmoduleGitlinkDriftWithinScope')) sawDrift = true;
        else if (sawDrift && !changed && stack.includes('captureGitTwoLayerSnapshotWithinScope')) {
          changed = true;
          fs.writeFileSync(file, 'dirty\n');
        }
      }
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      const snapshot = await captureGitTwoLayerSnapshot(parent);
      expect(sawDrift).toBe(true);
      expect(changed).toBe(true);
      expect(snapshot.dirtyPaths).toEqual(['vendor/sub']);
      expect(snapshot.workingLayer['vendor/sub']).not.toEqual(baseline.workingLayer['vendor/sub']);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it('marks populated submodule replacements dirty when they occur after drift detection', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    for (const kind of ['missing', 'file', 'directory']) {
      const parent = makeInitializedRepo();
      execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
      execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
      const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), real = fsDefault.lstatSync;
      let sawDrift = false, changed = false;
      const spy = vi.spyOn(fsDefault, 'lstatSync').mockImplementation((...args) => {
        if (samePath(args[0], sub)) {
          const stack = new Error().stack ?? '';
          if (stack.includes('detectSubmoduleGitlinkDriftWithinScope')) sawDrift = true;
          else if (sawDrift && !changed && stack.includes('captureGitTwoLayerSnapshotWithinScope')) {
            changed = true;
            fs.rmSync(sub, { recursive: true, force: true });
            if (kind === 'file') fs.writeFileSync(sub, 'replacement\n');
            if (kind === 'directory') fs.mkdirSync(sub);
          }
        }
        return Reflect.apply(real, fsDefault, args);
      });
      syncBuiltinESMExports();
      try {
        const snapshot = await captureGitTwoLayerSnapshot(parent);
        expect(changed).toBe(true);
        expect(snapshot.dirtyPaths).toContain('vendor/sub');
        expect(snapshot.workingLayer['vendor/sub']?.kind).toBe(kind === 'missing' ? 'absent' : 'regular');
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    }
  });

  it('rechecks nested index, checkout, and status after recursive capture completes', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    fs.writeFileSync(resolveSafeWorktreePath(parent, 'z.txt'), 'parent\n');
    execFileSync('git', ['add', 'z.txt'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), parentFile = resolveSafeWorktreePath(parent, 'z.txt');
    execFileSync('git', ['branch', 'sibling'], { cwd: sub });
    const mutations = [
      {
        apply: () => execFileSync('git', ['update-index', '--assume-unchanged', 'seed.txt'], { cwd: sub }),
        restore: () => execFileSync('git', ['update-index', '--no-assume-unchanged', 'seed.txt'], { cwd: sub }),
      },
      {
        apply: () => execFileSync('git', ['switch', 'sibling'], { cwd: sub }),
        restore: () => execFileSync('git', ['switch', 'main'], { cwd: sub }),
      },
      {
        apply: () => fs.writeFileSync(path.join(sub, 'new.txt'), 'new\n'),
        restore: () => fs.unlinkSync(path.join(sub, 'new.txt')),
      },
    ];
    for (const mutation of mutations) {
      const real = fsDefault.openSync;
      let changed = false;
      const spy = vi.spyOn(fsDefault, 'openSync').mockImplementation((...args) => {
        if (!changed && samePath(args[0], parentFile)) { changed = true; mutation.apply(); }
        return Reflect.apply(real, fsDefault, args);
      });
      syncBuiltinESMExports();
      try {
        await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/Git (checkout or index|working tree) changed during snapshot/);
        expect(changed).toBe(true);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); mutation.restore(); }
    }
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
  });

  it('revalidates empty and missing non-Git submodule directory membership', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    fs.writeFileSync(resolveSafeWorktreePath(parent, 'z.txt'), 'parent\n');
    execFileSync('git', ['add', 'z.txt'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), parentFile = resolveSafeWorktreePath(parent, 'z.txt');
    fs.rmSync(sub, { recursive: true, force: true });
    fs.mkdirSync(sub);
    expect((await captureGitTwoLayerSnapshot(parent)).workingLayer['vendor/sub']).toMatchObject({ mode: '160000' });
    const mutateAfterEnumeration = async (mutate: () => void): Promise<void> => {
      const real = fsDefault.openSync;
      let changed = false;
      const spy = vi.spyOn(fsDefault, 'openSync').mockImplementation((...args) => {
        if (!changed && samePath(args[0], parentFile)) { changed = true; mutate(); }
        return Reflect.apply(real, fsDefault, args);
      });
      syncBuiltinESMExports();
      try {
        await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/submodule directory changed/);
        expect(changed).toBe(true);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    };
    await mutateAfterEnumeration(() => fs.writeFileSync(path.join(sub, 'new.txt'), 'new\n'));
    fs.unlinkSync(path.join(sub, 'new.txt'));
    fs.rmSync(sub, { recursive: true, force: true });
    execFileSync('git', ['update-index', '--skip-worktree', '--', 'vendor/sub'], { cwd: parent });
    expect((await captureGitTwoLayerSnapshot(parent)).workingLayer['vendor/sub']).toEqual({ kind: 'absent' });
    await mutateAfterEnumeration(() => fs.mkdirSync(sub));
    if (process.platform !== 'win32') {
      try { fs.writeFileSync(Buffer.concat([Buffer.from(`${sub}${path.sep}`), Buffer.from([0x80])]), 'bad'); }
      catch (err) { if ((err as NodeJS.ErrnoException).code === 'EILSEQ') return; throw err; }
      await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/non-UTF-8 Git pathname/);
    }
  });

  it('retains inherited-property filenames in snapshot layers and recursive digests', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, '__proto__'), 'one\n');
    execFileSync('git', ['add', '__proto__'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'property filename'], { cwd: origin });
    const direct = await captureGitTwoLayerSnapshot(origin);
    expect(Object.hasOwn(direct.indexLayer, '__proto__')).toBe(true);
    expect(Object.hasOwn(direct.workingLayer, '__proto__')).toBe(true);
    expect(JSON.stringify(direct.workingLayer)).toContain('"__proto__"');
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const baseline = await captureGitTwoLayerSnapshot(parent);
    fs.writeFileSync(resolveSafeWorktreePath(parent, 'vendor/sub/__proto__'), 'two\n');
    expect(compareGitTwoLayerSnapshot(baseline, await captureGitTwoLayerSnapshot(parent)).workingDriftPaths).toContain('vendor/sub');
  });

  it('refreshes completed drift observations for sequential direct queries in one scope', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub');
    await withGitObservationScope(async () => {
      expect((await detectSubmoduleGitlinkDrift(parent)).dirtyPaths).toEqual([]);
      fs.writeFileSync(path.join(sub, 'seed.txt'), 'dirty\n');
      const drift = await detectSubmoduleGitlinkDrift(parent);
      expect(drift.stagedPaths).toEqual([]);
      expect(drift.workingPaths).toEqual(['vendor/sub']);
      expect(drift.dirtyPaths).toEqual(['vendor/sub']);
    }, parent);
  });

  it('excludes nested MissionSpec metadata from submodule dirtiness and snapshots', async () => {
    const origin = makeInitializedRepo();
    const deep = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(deep, 'seed.txt'), 'deep\n');
    execFileSync('git', ['add', '.'], { cwd: deep });
    execFileSync('git', ['commit', '-m', 'deep'], { cwd: deep });
    fs.mkdirSync(resolveSafeWorktreePath(origin, '.missionspec'));
    fs.writeFileSync(resolveSafeWorktreePath(origin, '.missionspec/state.txt'), 'one\n');
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', deep, '.missionspec/deep'], { cwd: origin });
    execFileSync('git', ['add', '.'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub');
    const nested = resolveSafeWorktreePath(sub, '.missionspec/state.txt');
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive'], { cwd: sub });
    const baseline = await captureGitTwoLayerSnapshot(parent);
    fs.writeFileSync(nested, 'two\n');
    const first = await captureGitTwoLayerSnapshot(parent);
    expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    expect(compareGitTwoLayerSnapshot(baseline, first).workingDriftPaths).toEqual([]);
    execFileSync('git', ['add', '.missionspec/state.txt'], { cwd: sub });
    fs.writeFileSync(nested, 'three\n');
    fs.writeFileSync(resolveSafeWorktreePath(sub, '.missionspec/new.txt'), 'new\n');
    const second = await captureGitTwoLayerSnapshot(parent);
    expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    expect(compareGitTwoLayerSnapshot(first, second).workingDriftPaths).toEqual([]);
    fs.writeFileSync(resolveSafeWorktreePath(sub, '.missionspec/deep/seed.txt'), 'deep dirty\n');
    expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, '.missionspec/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register metadata gitlink'], { cwd: parent });
    fs.writeFileSync(resolveSafeWorktreePath(parent, '.missionspec/sub/seed.txt'), 'metadata dirty\n');
    expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
    fs.writeFileSync(resolveSafeWorktreePath(sub, 'seed.txt'), 'dirty\n');
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
    expect(compareGitTwoLayerSnapshot(second, await captureGitTwoLayerSnapshot(parent)).workingDriftPaths).toContain('vendor/sub');
  }, 120000);

  it('snapshots untracked embedded Git repositories without trailing directory markers', async () => {
    const repo = makeInitializedRepo();
    const nested = resolveSafeWorktreePath(repo, 'nested');
    fs.mkdirSync(nested);
    execFileSync('git', ['init', '-b', 'main'], { cwd: nested });
    execFileSync('git', ['config', 'user.name', 'Nested'], { cwd: nested });
    execFileSync('git', ['config', 'user.email', 'nested@example.com'], { cwd: nested });
    fs.writeFileSync(resolveSafeWorktreePath(nested, 'file.txt'), 'one\n');
    execFileSync('git', ['add', '.'], { cwd: nested });
    execFileSync('git', ['commit', '-m', 'nested'], { cwd: nested });
    expect(await getDirtyApplicationPaths(repo)).toEqual(['nested']);
    const first = await captureGitTwoLayerSnapshot(repo);
    expect(first.workingLayer.nested).toMatchObject({ kind: 'regular', mode: '160000' });
    fs.writeFileSync(resolveSafeWorktreePath(nested, 'file.txt'), 'two\n');
    const second = await captureGitTwoLayerSnapshot(repo);
    expect(compareGitTwoLayerSnapshot(first, second).workingDriftPaths).toEqual(['nested']);
  });

  it('applies global includes in position order for user.name and core.autocrlf', () => {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-global-order-')));
    tempDirs.push(home);
    const config = path.join(home, '.gitconfig');
    const shared = path.join(home, 'shared.cfg');
    const nested = path.join(home, 'nested.cfg');
    fs.writeFileSync(nested, '[user]\nname = Nested\n[core]\nautocrlf = input\n');
    fs.writeFileSync(shared, '[include]\npath = nested.cfg\n');
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home };
    const values = () => [readGlobalGitUserNamePureFsSync(env), readGlobalGitAutoCrlfPureFsSync(env)];
    fs.writeFileSync(config, '[user]\nname = Before\n[core]\nautocrlf = false\n[include]\npath = shared.cfg\n');
    expect(values()).toEqual(['Nested', 'input']);
    fs.writeFileSync(config, '[include]\npath = shared.cfg\n[user]\nname = After\n[core]\nautocrlf = true\n');
    expect(values()).toEqual(['After', 'true']);
    fs.writeFileSync(config, '[user]\nname = First\n[include]\npath = shared.cfg\n[core]\nautocrlf = false\n');
    expect(values()).toEqual(['Nested', 'false']);
    fs.writeFileSync(config, '[include]\npath = shared.cfg\n[user]\nname =\n[core]\nautocrlf = invalid\n');
    expect(values()).toEqual([null, null]);
    for (const value of ['yes', 'on', '1', 'TRUE']) expect(parseSystemAutoCrlfFromConfigText(`[core]\nautocrlf = ${value}\n`)).toBe('true');
    for (const value of ['no', 'off', '0', 'FALSE']) expect(parseSystemAutoCrlfFromConfigText(`[core]\nautocrlf = ${value}\n`)).toBe('false');
    const repo = makeInitializedRepo();
    execFileSync('git', ['remote', 'add', 'origin', 'https://example.com/team/repo.git'], { cwd: repo });
    execFileSync('git', ['config', '--unset', 'user.name'], { cwd: repo });
    fs.writeFileSync(config, '[includeIf "hasconfig:remote.*.url:https://example.com/**"]\npath = shared.cfg\n');
    const context = { gitDir: path.join(repo, '.git') };
    expect(readGlobalGitUserNamePureFsSync(env, context)).toBe('Nested');
    expect(readGlobalGitAutoCrlfPureFsSync(env, context)).toBe('input');
    expect(execFileSync('git', ['config', '--get', 'user.name'], { cwd: repo, env: { ...process.env, ...env }, encoding: 'utf8' }).trim()).toBe('Nested');
    expect(execFileSync('git', ['config', '--get', 'core.autocrlf'], { cwd: repo, env: { ...process.env, ...env }, encoding: 'utf8' }).trim()).toBe('input');
    execFileSync('git', ['remote', 'remove', 'origin'], { cwd: repo });
    fs.writeFileSync(path.join(repo, '.git', 'remote.cfg'), '[remote "origin"]\nurl = https://example.com/team/repo.git\n');
    fs.appendFileSync(path.join(repo, '.git', 'config'), '\n[include]\npath = ./remote.cfg\n');
    expect(readGlobalGitUserNamePureFsSync(env, context)).toBe('Nested');
    fs.writeFileSync(path.join(repo, '.git', 'remote.cfg'), '');
    execFileSync('git', ['config', 'extensions.worktreeConfig', 'true'], { cwd: repo });
    execFileSync('git', ['config', '--worktree', 'remote.origin.url', 'https://example.com/team/repo.git'], { cwd: repo });
    expect(readGlobalGitAutoCrlfPureFsSync(env, context)).toBe('input');
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@e.com', 'commit', '--allow-empty', '-m', 'seed linked'], { cwd: repo });
    const holder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-remote-linked-')));
    tempDirs.push(holder);
    const linked = path.join(holder, 'linked');
    execFileSync('git', ['worktree', 'add', '--detach', linked, 'HEAD'], { cwd: repo });
    const admin = path.resolve(linked, execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir'], { cwd: linked, encoding: 'utf8' }).trim());
    fs.writeFileSync(path.join(admin, 'config'), '[remote "private"]\nurl = https://private.example/repo.git\n');
    fs.writeFileSync(config, '[includeIf "hasconfig:remote.*.url:https://private.example/**"]\npath = shared.cfg\n');
    expect(readGlobalGitUserNamePureFsSync(env, { gitDir: admin, gitCommonDir: path.join(repo, '.git') })).toBeNull();
  });

  it('preserves global core.autocrlf without loading global Git configuration into child processes', async () => {
    const repo = makeInitializedRepo();
    const file = resolveSafeWorktreePath(repo, 'line-endings.txt');
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-global-crlf-')));
    tempDirs.push(home);
    fs.writeFileSync(path.join(home, 'crlf.cfg'), '[core]\n\tautocrlf = on\n', 'utf8');
    fs.writeFileSync(path.join(home, '.gitconfig'), '[include]\n\tpath = ./crlf.cfg\n', 'utf8');
    expect(readGlobalGitAutoCrlfPureFsSync({ HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home })).toBe('true');
    const old = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    try {
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      process.env.XDG_CONFIG_HOME = home;
      fs.writeFileSync(file, 'one\r\ntwo\r\n', 'utf8');
      execFileSync('git', ['add', 'line-endings.txt'], { cwd: repo });
      execFileSync('git', ['commit', '-m', 'seed line endings'], { cwd: repo });
      fs.writeFileSync(file, 'one\r\ntwo\r\n', 'utf8');
      const bump = new Date(Date.now() + 5000);
      fs.utimesSync(file, bump, bump);
      expect(execFileSync('git', ['-c', 'core.autocrlf=true', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' })).toBe('');
      expect((await runGit(repo, ['config', '--get', 'core.autocrlf'])).stdout.trim()).toBe('true');
      expect(await getDirtyApplicationPaths(repo)).toEqual([]);
      expect(await captureGitTwoLayerSnapshot(repo)).toMatchObject({ dirtyPaths: [] });
    } finally {
      for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('observes and snapshots without changing process cwd, including worker-thread operation', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'seed.txt'), 'seed\n', 'utf8');
    execFileSync('git', ['add', 'seed.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
    const cwd = process.cwd();
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {
      throw Object.assign(new Error('Worker threads cannot change cwd'), { code: 'ERR_WORKER_UNSUPPORTED_OPERATION' });
    });
    try {
      expect(await getDirtyApplicationPaths(repo)).toEqual([]);
      expect((await captureGitTwoLayerSnapshot(repo)).workingLayer['seed.txt']).toMatchObject({ kind: 'regular' });
      expect(process.cwd()).toBe(cwd);
      expect(chdir).not.toHaveBeenCalled();
    } finally {
      chdir.mockRestore();
    }
  });

  it('recognizes unchanged Git LFS working bytes without invoking clean filters', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8');
    execFileSync('git', ['add', '.gitattributes'], { cwd: repo });
    const asset = Buffer.from([0, 1, 2, 3, 255]);
    const hash = (await import('node:crypto')).createHash('sha256').update(asset).digest('hex');
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${asset.length}\n`;
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: pointer, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${oid},asset.bin`], { cwd: repo });
    const second = Buffer.from([7, 8, 9]);
    const secondHash = (await import('node:crypto')).createHash('sha256').update(second).digest('hex');
    const secondPointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${secondHash}\nsize ${second.length}\n`;
    const secondOid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: secondPointer, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${secondOid},second asset.bin`], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed LFS pointer'], { cwd: repo });
    const marker = resolveSafeWorktreePath(repo, 'filter.marker');
    execFileSync('git', ['config', 'filter.lfs.clean', `"${process.execPath}" -e "require('fs').writeFileSync('${marker.replace(/\\/g, '/')}', 'ran')"`], { cwd: repo });
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'asset.bin'), asset);
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'second asset.bin'), second);
    expect(await getDirtyApplicationPaths(repo)).toEqual([]);
    const inode = fs.statSync(resolveSafeWorktreePath(repo, 'asset.bin')).ino;
    const readFile = fsDefault.readFileSync;
    const spy = vi.spyOn(fsDefault, 'readFileSync').mockImplementation((...args) => {
      if (typeof args[0] === 'number' && fs.fstatSync(args[0]).ino === inode) throw new Error('Snapshot buffered the LFS asset');
      return Reflect.apply(readFile, fsDefault, args);
    });
    syncBuiltinESMExports();
    let baseline: Awaited<ReturnType<typeof captureGitTwoLayerSnapshot>>;
    try { baseline = await captureGitTwoLayerSnapshot(repo); } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(baseline.dirtyPaths).toEqual([]);
    expect(baseline.workingLayer['asset.bin']).toEqual({ kind: 'regular', mode: '100644', sha256: hash });
    expect(fs.existsSync(marker)).toBe(false);
    for (const bad of [pointer.replace('size 5', 'size 05'), pointer.replace(`oid sha256:${hash}\nsize 5`, `size 5\noid sha256:${hash}`), `${pointer}extra field\n`, pointer.slice(0, -1), pointer.replace(/\n/g, '\r\n')]) {
      const badOid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: bad, encoding: 'utf8' }).trim();
      execFileSync('git', ['update-index', '--cacheinfo', `100644,${badOid},asset.bin`], { cwd: repo });
      execFileSync('git', ['commit', '-m', 'malformed LFS pointer'], { cwd: repo });
      expect(await getDirtyApplicationPaths(repo)).toContain('asset.bin');
    }
    execFileSync('git', ['update-index', '--cacheinfo', `100644,${oid},asset.bin`], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'restore LFS pointer'], { cwd: repo });
    if (process.platform !== 'win32') {
      fs.chmodSync(resolveSafeWorktreePath(repo, 'asset.bin'), 0o755);
      expect(await getDirtyApplicationPaths(repo)).toEqual(['asset.bin']);
      expect((await captureGitTwoLayerSnapshot(repo)).dirtyPaths).toEqual(['asset.bin']);
      fs.chmodSync(resolveSafeWorktreePath(repo, 'asset.bin'), 0o644);
      fs.chmodSync(resolveSafeWorktreePath(repo, 'asset.bin'), 0o654);
      expect(await getDirtyApplicationPaths(repo)).toEqual([]);
      const groupBits = await captureGitTwoLayerSnapshot(repo);
      expect(groupBits.workingLayer['asset.bin']).toEqual(baseline.workingLayer['asset.bin']);
      expect(compareGitTwoLayerSnapshot(baseline, groupBits).workingDriftPaths).toEqual([]);
      fs.chmodSync(resolveSafeWorktreePath(repo, 'asset.bin'), 0o644);
    }
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'asset.bin'), Buffer.from([9, 8, 7, 6, 5]));
    expect(await getDirtyApplicationPaths(repo)).toEqual(['asset.bin']);
    expect((await captureGitTwoLayerSnapshot(repo)).dirtyPaths).toEqual(['asset.bin']);
    expect(fs.existsSync(marker)).toBe(false);
    const binary = Buffer.from([0, 255, 1]);
    const binaryOid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: binary, encoding: 'utf8' }).trim();
    expect((await runGit(repo, ['cat-file', 'blob', binaryOid], { binary: true })).stdout).toEqual(binary);
    expect((await runGit(repo, ['cat-file', '--batch'], { input: '' })).stdout).toBe('');
    const bom = '\uFEFFasset.bin';
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${oid},${bom}`], { cwd: repo });
    fs.writeFileSync(path.join(repo, bom), asset);
    expect(await findCleanLfsWorkingPaths(repo, [bom])).toEqual(new Set([bom]));
  });

  it('rejects a same-size LFS change between classification and working-layer capture', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, '.gitattributes'), '*.bin filter=lfs\n');
    execFileSync('git', ['add', '.gitattributes'], { cwd: repo });
    const asset = Buffer.from([1, 2, 3, 4]);
    const hash = (await import('node:crypto')).createHash('sha256').update(asset).digest('hex');
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${asset.length}\n`;
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: pointer, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${oid},asset.bin`], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed LFS pointer'], { cwd: repo });
    const file = resolveSafeWorktreePath(repo, 'asset.bin');
    fs.writeFileSync(file, asset);
    const real = fsDefault.openSync;
    let opens = 0, changed = false;
    const spy = vi.spyOn(fsDefault, 'openSync').mockImplementation((...args) => {
      if (samePath(args[0], file) && ++opens === 2 && !changed) {
        changed = true;
        fs.writeFileSync(file, Buffer.from([9, 8, 7, 6]));
      }
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(captureGitTwoLayerSnapshot(repo)).rejects.toThrow(/LFS working tree changed/);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(repo)).toEqual(['asset.bin']);
  });

  it('rejects an index change during LFS dirty-path classification', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, '.gitattributes'), '*.bin filter=lfs\n');
    execFileSync('git', ['add', '.gitattributes'], { cwd: repo });
    const asset = Buffer.from([1, 2, 3, 4]), changed = Buffer.from([9, 8, 7, 6]);
    const crypto = await import('node:crypto');
    const pointer = (bytes: Buffer): string => `version https://git-lfs.github.com/spec/v1\noid sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}\nsize ${bytes.length}\n`;
    const oid = (bytes: Buffer): string => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: pointer(bytes), encoding: 'utf8' }).trim();
    const oldOid = oid(asset), newOid = oid(changed);
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${oldOid},asset.bin`], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed LFS pointer'], { cwd: repo });
    const file = resolveSafeWorktreePath(repo, 'asset.bin');
    fs.writeFileSync(file, changed);
    const real = fsDefault.openSync;
    let staged = false;
    const spy = vi.spyOn(fsDefault, 'openSync').mockImplementation((...args) => {
      if (!staged && samePath(args[0], file)) {
        staged = true;
        execFileSync('git', ['update-index', '--cacheinfo', `100644,${newOid},asset.bin`], { cwd: repo });
      }
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(repo)).rejects.toThrow(/index or working tree changed/);
      expect(staged).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it('rejects a same-size LFS mutation after dirty-path classification', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, '.gitattributes'), '*.bin filter=lfs\n');
    execFileSync('git', ['add', '.gitattributes'], { cwd: repo });
    const asset = Buffer.from([1, 2, 3, 4]);
    const hash = (await import('node:crypto')).createHash('sha256').update(asset).digest('hex');
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${asset.length}\n`;
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: pointer, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${oid},asset.bin`], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed LFS pointer'], { cwd: repo });
    const file = resolveSafeWorktreePath(repo, 'asset.bin'), index = resolveSafeWorktreePath(repo, '.git/index', '.git');
    fs.writeFileSync(file, asset);
    const real = fsDefault.lstatSync;
    let indexStamps = 0, changed = false;
    const spy = vi.spyOn(fsDefault, 'lstatSync').mockImplementation((...args) => {
      if (samePath(args[0], index) && (new Error().stack ?? '').includes('gitIndexStampSync') && ++indexStamps === 2 && !changed) {
        changed = true;
        fs.writeFileSync(file, Buffer.from([9, 8, 7, 6]));
        const future = new Date(Date.now() + 5000);
        fs.utimesSync(file, future, future);
      }
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(repo)).rejects.toThrow(/LFS working tree changed/);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(repo)).toEqual(['asset.bin']);
  });

  it('rejects a nested submodule change after the initial dirty-path traversal', async () => {
    const deep = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(deep, 'seed.txt'), 'deep\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: deep });
    execFileSync('git', ['commit', '-m', 'deep seed'], { cwd: deep });
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', deep, 'vendor/deep'], { cwd: origin });
    execFileSync('git', ['add', '.'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), real = realExecFile;
    let traversals = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, sub) && Array.isArray(args[1]) && args[1].includes('status') && ++traversals === 2 && !changed) {
        changed = true;
        fs.writeFileSync(path.join(sub, 'vendor/deep/seed.txt'), 'dirty\n');
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/submodule (state|working tree) changed/);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
  });

  it('detects parent application drift during the final submodule traversal', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    const file = resolveSafeWorktreePath(parent, 'seed.txt');
    fs.writeFileSync(file, 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), real = realExecFile;
    let traversals = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, sub) && Array.isArray(args[1]) && args[1].includes('status') && ++traversals === 2 && !changed) {
        changed = true;
        fs.writeFileSync(file, 'dirty\n');
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/index or working tree changed/);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(parent)).toEqual(['seed.txt']);
  });

  it('revalidates nested working files after the final parent status', async () => {
    const deep = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(deep, 'seed.txt'), 'deep\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: deep });
    execFileSync('git', ['commit', '-m', 'deep seed'], { cwd: deep });
    const origin = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', deep, 'vendor/deep'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive'], { cwd: parent });
    const file = resolveSafeWorktreePath(parent, 'vendor/sub/vendor/deep/seed.txt'), real = realExecFile;
    let statuses = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ++statuses === 2 && !changed) {
        changed = true;
        fs.writeFileSync(file, 'dirty\n');
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/submodule.*changed|working tree changed/i);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
  });

  it('rechecks parent application state after asynchronous nested membership verification', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, '.gitignore'), '*.log\n');
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', '.'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    const file = resolveSafeWorktreePath(parent, 'seed.txt');
    fs.writeFileSync(file, 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), real = realExecFile;
    let parentStatuses = 0, ignoredQueries = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ++parentStatuses === 2) {
        fs.writeFileSync(path.join(sub, 'ignored.log'), 'ignored\n');
      }
      if (samePath(args[2]?.cwd, sub) && Array.isArray(args[1]) && args[1].includes('--ignored') && ++ignoredQueries === 3 && !changed) {
        changed = true;
        fs.writeFileSync(file, 'dirty\n');
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/index or working tree changed/);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it('retains the earliest nested tracked-path baseline across repeated registrations', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), file = path.join(sub, 'seed.txt'), real = realExecFile;
    let statuses = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, sub) && Array.isArray(args[1]) && args[1].includes('status') && ++statuses === 2 && typeof args[3] === 'function') {
        const callback = args[3];
        args[3] = (...values: unknown[]) => {
          if (!changed) { changed = true; fs.writeFileSync(file, 'dirty\n'); }
          return Reflect.apply(callback, undefined, values);
        };
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/submodule.*changed/i);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it('revalidates empty submodule directory membership without treating ignored files as dirty', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, '.gitignore'), '*.log\n');
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', '.'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const empty = resolveSafeWorktreePath(parent, 'vendor/sub/empty');
    fs.mkdirSync(empty);
    for (const name of ['new.txt', 'ignored.log']) {
      const real = realExecFile;
      let statuses = 0, changed = false;
      const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
        if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ++statuses === 2 && !changed) {
          changed = true;
          fs.writeFileSync(path.join(empty, name), 'new\n');
        }
        return Reflect.apply(real, childProcessDefault, args);
      });
      syncBuiltinESMExports();
      try {
        if (name === 'new.txt') await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/submodule.*changed/i);
        else expect(await getDirtyApplicationPaths(parent)).toEqual([]);
        expect(changed).toBe(true);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
      if (name === 'new.txt') expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
      fs.unlinkSync(path.join(empty, name));
    }
  });

  it('retains snapshot renames across the MissionSpec metadata boundary in both directions', () => {
    const oid = 'a'.repeat(40);
    const rename = (current: string, original: string) => `2 R. N... 100644 100644 100644 ${oid} ${oid} R100 ${current}\0${original}\0`;
    expect(relevantStatus(rename('app.txt', '.missionspec/old.txt'))).toContain('app.txt');
    expect(relevantStatus(rename('.missionspec/new.txt', 'app.txt'))).toContain('app.txt');
    expect(relevantStatus(rename('.missionspec/new.txt', '.missionspec/old.txt'))).toBe('');
  });

  it('revalidates managed skill contents and manifests for dirty paths and snapshots', async () => {
    for (const operation of ['dirty', 'snapshot']) for (const target of ['skill', 'manifest']) {
      const repo = makeInitializedRepo();
      fs.writeFileSync(resolveSafeWorktreePath(repo, 'seed.txt'), 'seed\n');
      execFileSync('git', ['add', 'seed.txt'], { cwd: repo });
      execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
      const skill = '.github/skills/missionspec/SKILL.md';
      fs.mkdirSync(path.dirname(resolveSafeWorktreePath(repo, skill)), { recursive: true });
      fs.writeFileSync(resolveSafeWorktreePath(repo, skill), 'one\n');
      const hash = (await import('node:crypto')).createHash('sha256').update('one\n').digest('hex');
      const manifest = resolveSafeWorktreePath(repo, '.missionspec/managed-skills.json');
      const writeManifest = (files: Array<{ path: string; sha256: string }>) => writeJsonAtomicSync('managed-skills', manifest, { schemaVersion: 1, packageVersion: '1.0.0', files });
      writeManifest([{ path: skill, sha256: hash }]);
      const dirty = async () => operation === 'dirty' ? getDirtyApplicationPaths(repo) : (await captureGitTwoLayerSnapshot(repo)).dirtyPaths;
      expect(await dirty()).toEqual([]);
      const index = resolveSafeWorktreePath(repo, '.git/index', '.git'), real = fsDefault.lstatSync;
      let indexStamps = 0, changed = false;
      const spy = vi.spyOn(fsDefault, 'lstatSync').mockImplementation((...args) => {
        if (samePath(args[0], index) && (new Error().stack ?? '').includes('gitIndexStampSync') && ++indexStamps === (operation === 'snapshot' ? 3 : 2) && !changed) {
          changed = true;
          if (target === 'skill') fs.writeFileSync(resolveSafeWorktreePath(repo, skill), 'two\n');
          else writeManifest([]);
        }
        return Reflect.apply(real, fsDefault, args);
      });
      syncBuiltinESMExports();
      try {
        await expect(dirty()).rejects.toThrow(/managed.*changed/i);
        expect(changed).toBe(true);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
      expect(await dirty()).toEqual([skill]);
    }
  });

  it('reports staged managed skill changes when working bytes match the manifest', async () => {
    const repo = makeInitializedRepo(), skill = '.github/skills/missionspec/SKILL.md';
    fs.mkdirSync(path.dirname(resolveSafeWorktreePath(repo, skill)), { recursive: true });
    fs.writeFileSync(resolveSafeWorktreePath(repo, skill), 'one\n');
    execFileSync('git', ['add', skill], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed skill'], { cwd: repo });
    const hash = (await import('node:crypto')).createHash('sha256').update('one\n').digest('hex');
    writeJsonAtomicSync('managed-skills', resolveSafeWorktreePath(repo, '.missionspec/managed-skills.json'), { schemaVersion: 1, packageVersion: '1.0.0', files: [{ path: skill, sha256: hash }] });
    fs.writeFileSync(resolveSafeWorktreePath(repo, skill), 'two\n');
    execFileSync('git', ['add', skill], { cwd: repo });
    fs.writeFileSync(resolveSafeWorktreePath(repo, skill), 'one\n');
    expect(await getDirtyApplicationPaths(repo)).toEqual([skill]);
    expect((await captureGitTwoLayerSnapshot(repo)).dirtyPaths).toEqual([skill]);
  });

  it('revalidates nested managed manifests at final snapshot verification', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    const file = resolveSafeWorktreePath(parent, 'z.txt');
    fs.writeFileSync(file, 'parent\n');
    execFileSync('git', ['add', 'z.txt'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), skill = '.github/skills/missionspec/SKILL.md';
    fs.mkdirSync(path.dirname(resolveSafeWorktreePath(sub, skill)), { recursive: true });
    fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'one\n');
    const hash = (await import('node:crypto')).createHash('sha256').update('one\n').digest('hex');
    const manifest = resolveSafeWorktreePath(sub, '.missionspec/managed-skills.json');
    const writeManifest = (files: Array<{ path: string; sha256: string }>) => writeJsonAtomicSync('managed-skills', manifest, { schemaVersion: 1, packageVersion: '1.0.0', files });
    writeManifest([{ path: skill, sha256: hash }]);
    expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
    const real = fsDefault.openSync;
    let changed = false;
    const spy = vi.spyOn(fsDefault, 'openSync').mockImplementation((...args) => {
      if (!changed && samePath(args[0], file)) { changed = true; writeManifest([]); }
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/managed.*changed/i);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual(['vendor/sub']);
    writeManifest([{ path: skill, sha256: hash }]);
    fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'two\n');
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual(['vendor/sub']);
  });

  it('revalidates nested managed files and manifests after the final parent status', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), skill = '.github/skills/missionspec/SKILL.md';
    fs.mkdirSync(path.dirname(resolveSafeWorktreePath(sub, skill)), { recursive: true });
    fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'one\n');
    const hash = (await import('node:crypto')).createHash('sha256').update('one\n').digest('hex');
    const manifest = resolveSafeWorktreePath(sub, '.missionspec/managed-skills.json');
    const writeManifest = (files: Array<{ path: string; sha256: string }>) => writeJsonAtomicSync('managed-skills', manifest, { schemaVersion: 1, packageVersion: '1.0.0', files });
    writeManifest([{ path: skill, sha256: hash }]);
    for (const target of ['skill', 'manifest']) {
      const real = realExecFile;
      let statuses = 0, changed = false;
      const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
        if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ++statuses === 2 && !changed) {
          changed = true;
          if (target === 'skill') fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'two\n');
          else writeManifest([]);
        }
        return Reflect.apply(real, childProcessDefault, args);
      });
      syncBuiltinESMExports();
      try {
        await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/managed.*changed/i);
        expect(changed).toBe(true);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
      if (target === 'skill') fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'one\n');
      else writeManifest([{ path: skill, sha256: hash }]);
      expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    }
  });

  it('revalidates an empty uninitialized gitlink after the final parent status', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub');
    fs.rmSync(sub, { recursive: true, force: true });
    fs.mkdirSync(sub);
    expect(await getDirtyApplicationPaths(parent)).toEqual([]);
    const real = realExecFile;
    let statuses = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ++statuses === 2 && !changed) {
        changed = true;
        fs.writeFileSync(path.join(sub, 'new.txt'), 'new\n');
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(getDirtyApplicationPaths(parent)).rejects.toThrow(/submodule.*changed/i);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
  });

  it('revalidates new recursive snapshot files after earlier submodule verification', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub');
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
    const real = realExecFile;
    let statuses = 0, changed = false;
    const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
      if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ++statuses === 2 && !changed) {
        changed = true;
        fs.writeFileSync(path.join(sub, 'new.txt'), 'new\n');
      }
      return Reflect.apply(real, childProcessDefault, args);
    });
    syncBuiltinESMExports();
    try {
      await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/submodule.*changed|working tree changed/i);
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual(['vendor/sub']);
  });

  it('rechecks nested administration, managed paths, and membership after the final parent snapshot status', async () => {
    for (const target of ['index', 'checkout', 'untracked', 'ignored', 'ignored-repeated', 'managed', 'managed-file']) {
      const origin = makeInitializedRepo();
      fs.writeFileSync(resolveSafeWorktreePath(origin, '.gitignore'), '*.log\n');
      fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
      execFileSync('git', ['add', '.'], { cwd: origin });
      execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
      const parent = makeInitializedRepo();
      execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
      execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
      const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), skill = '.github/skills/missionspec/SKILL.md';
      const manifest = resolveSafeWorktreePath(sub, '.missionspec/managed-skills.json');
      if (target === 'checkout') execFileSync('git', ['branch', 'sibling'], { cwd: sub });
      if (target.startsWith('managed')) {
        fs.mkdirSync(path.dirname(resolveSafeWorktreePath(sub, skill)), { recursive: true });
        fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'one\n');
        const hash = (await import('node:crypto')).createHash('sha256').update('one\n').digest('hex');
        writeJsonAtomicSync('managed-skills', manifest, { schemaVersion: 1, packageVersion: '1.0.0', files: [{ path: skill, sha256: hash }] });
      }
      expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
      const real = realExecFile;
      let ignoredQueries = 0, changed = false, lastMutationQuery = 0;
      const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
        if (samePath(args[2]?.cwd, sub) && Array.isArray(args[1]) && args[1].includes('--ignored')) ignoredQueries++;
        if (samePath(args[2]?.cwd, parent) && Array.isArray(args[1]) && args[1].includes('status') && ignoredQueries >= 3 &&
          (target === 'ignored-repeated' ? ignoredQueries % 2 === 1 && lastMutationQuery !== ignoredQueries : !changed)) {
          changed = true;
          lastMutationQuery = ignoredQueries;
          if (target === 'index') execFileSync('git', ['update-index', '--assume-unchanged', 'seed.txt'], { cwd: sub });
          if (target === 'checkout') execFileSync('git', ['switch', 'sibling'], { cwd: sub });
          if (target === 'untracked') fs.writeFileSync(path.join(sub, 'new.txt'), 'new\n');
          if (target === 'ignored') fs.writeFileSync(path.join(sub, 'ignored.log'), 'ignored\n');
          if (target === 'ignored-repeated') fs.writeFileSync(path.join(sub, `ignored-${ignoredQueries}.log`), 'ignored\n');
          if (target === 'managed') writeJsonAtomicSync('managed-skills', manifest, { schemaVersion: 1, packageVersion: '1.0.0', files: [] });
          if (target === 'managed-file') fs.writeFileSync(resolveSafeWorktreePath(sub, skill), 'two\n');
        }
        return Reflect.apply(real, childProcessDefault, args);
      });
      syncBuiltinESMExports();
      try {
        if (target === 'ignored') expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
        else await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/submodule.*changed|checkout or index|working tree changed|managed.*changed/i);
        expect(changed).toBe(true);
        if (target === 'ignored-repeated') expect(lastMutationQuery).toBe(7);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
      if (target === 'untracked') expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual(['vendor/sub']);
    }
  }, 120000);

  it('rechecks parent index and untracked membership after nested snapshot verification', async () => {
    for (const target of ['index', 'untracked']) {
      const origin = makeInitializedRepo();
      fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
      execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
      execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
      const parent = makeInitializedRepo();
      execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
      const file = resolveSafeWorktreePath(parent, 'seed.txt');
      fs.writeFileSync(file, 'seed\n');
      execFileSync('git', ['add', 'seed.txt'], { cwd: parent });
      execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
      const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), real = realExecFile;
      let ignoredQueries = 0, changed = false;
      const spy = vi.spyOn(childProcessDefault, 'execFile').mockImplementation((...args) => {
        if (samePath(args[2]?.cwd, sub) && Array.isArray(args[1]) && args[1].includes('--ignored') && ++ignoredQueries === 2 && !changed) {
          changed = true;
          if (target === 'index') execFileSync('git', ['update-index', '--assume-unchanged', 'seed.txt'], { cwd: parent });
          else fs.writeFileSync(resolveSafeWorktreePath(parent, 'new.txt'), 'new\n');
        }
        return Reflect.apply(real, childProcessDefault, args);
      });
      syncBuiltinESMExports();
      try {
        await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/checkout or index|working tree changed/i);
        expect(changed).toBe(true);
      } finally { spy.mockRestore(); syncBuiltinESMExports(); }
    }
  });

  it('does not enumerate ignored submodule directory contents', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, '.gitignore'), 'ignored/\n');
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', '.'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const ignored = resolveSafeWorktreePath(parent, 'vendor/sub/ignored');
    fs.mkdirSync(ignored);
    for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(ignored, `${i}.txt`), 'ignored\n');
    const real = fsDefault.readdirSync;
    const spy = vi.spyOn(fsDefault, 'readdirSync').mockImplementation((...args) => {
      if (samePath(args[0], ignored)) throw Object.assign(new Error('ignored directory enumerated'), { code: 'EACCES' });
      return Reflect.apply(real, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      expect(await getDirtyApplicationPaths(parent)).toEqual([]);
      expect((await captureGitTwoLayerSnapshot(parent)).dirtyPaths).toEqual([]);
    } finally { spy.mockRestore(); syncBuiltinESMExports(); }
  });

  it('rejects recursive snapshots that would fall back to the enclosing repository', async () => {
    const origin = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(origin, 'seed.txt'), 'seed\n');
    execFileSync('git', ['add', 'seed.txt'], { cwd: origin });
    execFileSync('git', ['commit', '-m', 'submodule seed'], { cwd: origin });
    const parent = makeInitializedRepo();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'vendor/sub'], { cwd: parent });
    execFileSync('git', ['commit', '-m', 'register submodule'], { cwd: parent });
    const sub = resolveSafeWorktreePath(parent, 'vendor/sub'), dotGit = path.join(sub, '.git');
    fs.unlinkSync(dotGit);
    fs.mkdirSync(dotGit);
    fs.writeFileSync(path.join(dotGit, 'config'), '[core]\n\tbare = false\n');
    fs.writeFileSync(path.join(dotGit, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(sub, 'seed.txt'), 'dirty\n');
    expect(await getDirtyApplicationPaths(parent)).toEqual(['vendor/sub']);
    await expect(captureGitTwoLayerSnapshot(parent)).rejects.toThrow(/submodule.*worktree|incomplete.*git/i);
  });

  it('bounds Windows Git path batches including executable and configuration arguments', () => {
    const paths = Array.from({ length: 300 }, (_, i) => `long path ${i} ${'x'.repeat(120)}.bin`);
    const groups = partitionGitPathArgs(paths, ['--git-dir=C:\\repo with space', '-c', 'filter.x.clean=tool', 'ls-files', '--'], 'C:\\Program Files\\Git\\bin\\git.exe', true);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.flat()).toEqual(paths);
    expect(groups.every((g) => g.length <= 128)).toBe(true);
    expect(partitionGitStdinPaths(Array.from({ length: 12800 }, (_, i) => `file-${i}`))).toHaveLength(7);
    expect(partitionGitStdinPaths(Array.from({ length: 32768 }, (_, i) => `${i}`))).toHaveLength(16);
  });

  it('rejects in-place file changes during streaming and non-UTF-8 Git paths', async () => {
    const repo = makeInitializedRepo(), file = resolveSafeWorktreePath(repo, 'large.bin');
    fs.writeFileSync(file, Buffer.alloc(128 * 1024, 1));
    const inode = fs.statSync(file).ino, real = fsDefault.readSync;
    let changed = false;
    const spy = vi.spyOn(fsDefault, 'readSync').mockImplementation((...args) => {
      const n = Reflect.apply(real, fsDefault, args);
      if (!changed && typeof args[0] === 'number' && fs.fstatSync(args[0]).ino === inode) { changed = true; fs.appendFileSync(file, Buffer.from([2])); }
      return n;
    });
    syncBuiltinESMExports();
    try { expect(() => readPinnedRegularFileInRootSync(repo, 'large.bin', { required: true, hashOnly: true })).toThrow(/changed while reading/i); }
    finally { spy.mockRestore(); syncBuiltinESMExports(); }
    if (process.platform !== 'win32') {
      try { fs.writeFileSync(Buffer.concat([Buffer.from(`${repo}${path.sep}`), Buffer.from([0x80])]), 'bad'); }
      catch (err) { if ((err as NodeJS.ErrnoException).code === 'EILSEQ') return; throw err; }
      await expect(getDirtyApplicationPaths(repo)).rejects.toMatchObject({ code: 'OPERATION_FAILED' });
    }
  });

  it('scans each object store once before and once after a single observation scope', async () => {
    const repo = makeInitializedRepo();
    fs.writeFileSync(resolveSafeWorktreePath(repo, 'seed.txt'), 'seed\n', 'utf8');
    execFileSync('git', ['add', 'seed.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed'], { cwd: repo });
    const objects = path.join(repo, '.git', 'objects');
    const original = fsDefault.readdirSync;
    let scans = 0;
    const spy = vi.spyOn(fsDefault, 'readdirSync').mockImplementation((...args) => {
      if (String(args[0]) === objects) scans++;
      return Reflect.apply(original, fsDefault, args);
    });
    syncBuiltinESMExports();
    try {
      expect(await resolveHeadSha(repo)).toBeTruthy();
      expect(await resolveSourceCheckout(repo)).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
      expect(scans).toBe(0);
      expect(await getDirtyApplicationPaths(repo)).toEqual([]);
      expect([2, 3]).toContain(scans);
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

});
