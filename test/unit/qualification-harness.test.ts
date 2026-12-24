import { execFileSync, spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import fsDefault from 'node:fs';
import * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- qualification harness is an ESM script without a declaration file
import * as qualificationHarness from '../../scripts/run-qualification.mjs';
// @ts-expect-error -- qualification verifier is an ESM script without a declaration file
import * as qualificationVerifier from '../../scripts/verify-qualification-bundle.mjs';
import { canonicalizeJsonRfc8785, computeChangeDigests } from '../../src/core/digest.js';
import { OBSERVATIONAL_GIT_CONFIG_ARGS, createObservationalGitEnv } from '../../src/core/git-observer.js';
import { resolveSafeWorktreePath } from '../../src/core/root-resolver.js';

const {
  applyQualificationSignatureWithTestKey,
  isAllowedReadOnlyGitBookkeepingArgs,
  isAnonymousQualificationFd3,
  journalWriteForTest,
  compareQualificationSnapshotsForTest,
  readLockedWorkspaceIdentitySync,
  recoverPlanJournalForTest,
  recoverQualificationSignatureWithTestKey,
  resolveQualificationNpm,
  resolveQualificationWorkspace,
  runQualificationNpm,
  validateSignatureRequest,
} = qualificationHarness;
const { canonicalizeJcs, createSyntheticQualificationBundle, createTestOnlyQualificationBundleVerifier, createUnsignedQualificationSigningRequest } = qualificationVerifier;

const requestRel = '.missionspec/.runtime/unsigned-qualification-signing-request.json';
const bundleRel = 'docs/qualification/v1-qualification-bundle.json';
const completedRequestRel = (requestSha: string) => `.missionspec/.runtime/completed-qualification-signing-requests/${requestSha}.json`;
const completedReceiptRel = (requestSha: string) => `.missionspec/.runtime/completed-qualification-signing-receipts/${requestSha}.json`;
const harnessRel = 'scripts/run-qualification.mjs';
const packageRel = 'package.json';
const planId = 'demo';
const planDir = `.missionspec/changes/${planId}`;
const planProposal = `${planDir}/proposal.md`;
const planRequirements = `${planDir}/requirements.json`;
const planTasks = `${planDir}/tasks.json`;
const planNotes = '.missionspec/specs/notes.json';
const worktreeId = '11111111-1111-4111-8111-111111111111';
const tempDirs: string[] = [];
const disposableRepos: string[] = [];
const sha = (value: string | Buffer) => crypto.hash('sha256', value, 'hex');
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function temporary(name: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  tempDirs.push(dir);
  return dir;
}

function put(root: string, rel: string, bytes: string): string {
  const file = resolveSafeWorktreePath(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes);
  return file;
}

function remove(root: string, rel: string): void {
  fs.rmSync(resolveSafeWorktreePath(root, rel), { force: true });
}

function read(root: string, rel: string): string {
  return fs.readFileSync(resolveSafeWorktreePath(root, rel), 'utf8');
}

function exists(root: string, rel: string): boolean {
  return fs.existsSync(resolveSafeWorktreePath(root, rel));
}

function unsafeFixturePath(root: string, rel: string): string {
  return path.join(root, ...rel.split('/'));
}

async function fixture(allocated = true) {
  const root: string = allocated ? qualificationHarness.mkOutsideTempDir('missionspec-qual-harness-') : temporary('missionspec-qual-harness-');
  if (allocated) disposableRepos.push(root);
  git(root, ['init', '--template=', '-b', 'main']);
  git(root, ['config', 'user.email', 'qualifier@example.test']);
  git(root, ['config', 'user.name', 'Qualifier']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  put(root, '.missionspec/config.json', pretty({ schemaVersion: 1, repositoryFormatVersion: 1, hosts: ['copilot'] }));
  put(root, packageRel, pretty({ name: '@msn-control/missionspec', version: '0.1.0' }));
  put(root, harnessRel, '// qualification test harness\n');
  git(root, ['add', '.missionspec/config.json', packageRel, harnessRel]);
  git(root, ['commit', '-m', 'fixture']);
  const gitDir = git(root, ['rev-parse', '--path-format=absolute', '--git-dir']);
  fs.mkdirSync(path.join(gitDir, 'missionspec', 'journals'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(gitDir, 'missionspec', 'worktree-id.json'), pretty({ schemaVersion: 1, sourceWorktreeId: worktreeId }));
  const ws = await resolveQualificationWorkspace(root);
  const harnessSha = sha(read(root, harnessRel));
  const base = JSON.parse(JSON.stringify(createSyntheticQualificationBundle(), (key, value) => (key === 'isSyntheticSelfTest' ? undefined : value)).replace(/([0-9a-f])\1{63}/g, (match: string) => sha(match[0]!)));
  Object.assign(base, {
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: ws.sourceCheckout,
    headOid: ws.headOid,
    packageJsonSha256: sha(read(root, packageRel)),
  });
  const request = createUnsignedQualificationSigningRequest(base, {
    harnessScriptSha256: harnessSha,
  });
  const pair = crypto.generateKeyPairSync('ed25519');
  const key = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const verifier = createTestOnlyQualificationBundleVerifier(key);
  const sign = (req: typeof request) => crypto.sign(null, Buffer.from(canonicalizeJcs(req.qualificationAttestation)), pair.privateKey).toString('base64');
  const signed = (req = request, expectedHarnessScriptSha256 = harnessSha) => verifier.incorporateSignature(req, sign(req), { expectedHarnessScriptSha256 });
  const alternate = createUnsignedQualificationSigningRequest({ ...base, packageTarballSha256: sha('different package') }, { harnessScriptSha256: harnessSha });
  return { root, ws, harnessSha, key, request, sign, signed, alternate, gitDir };
}

function stage(f: Awaited<ReturnType<typeof fixture>>, options: { raw?: string; next?: string; prior?: string; priorFormat?: 'signed' | 'legacy-unsigned'; priorHarness?: string; live?: string; canonical?: boolean; operation?: 'request' | 'signature'; phase?: 'prepared' | 'committing' } = {}) {
  const isRequest = options.operation === 'request';
  const raw = options.raw ?? pretty(f.request);
  const next = options.next ?? (isRequest ? raw : pretty(f.signed()));
  const prior = options.prior ?? null;
  const priorFormat = prior === null ? 'none' : options.priorFormat ?? 'signed';
  const rel = isRequest ? requestRel : bundleRel;
  const tx = crypto.randomUUID();
  const staging = `.missionspec/.runtime/populate-staging/${tx}`;
  const stagedRel = `${staging}/next-${path.posix.basename(rel)}`;
  const backupRel = prior === null ? null : `${staging}/backup-${path.posix.basename(rel)}`;
  const journal = {
    schemaVersion: 1,
    transactionFormatVersion: 1,
    transactionId: tx,
    operation: isRequest ? 'write-signing-request' : 'apply-signature',
    changeId: 'qual-bundle',
    phase: options.phase ?? 'committing',
    sourceWorktreeId: f.ws.sourceWorktreeId,
    sourceCheckout: f.ws.sourceCheckout,
    headOid: f.ws.headOid,
    packageJsonSha256: sha(read(f.root, packageRel)),
    nextSha256: sha(next),
    priorSha256: prior === null ? null : sha(prior),
    stagingRelDir: staging,
    ...(isRequest ? { harnessScriptSha256: f.harnessSha } : {
      requestSha256: sha(raw),
      priorBundleFormat: priorFormat,
      priorHarnessScriptSha256: priorFormat === 'signed' ? options.priorHarness ?? f.harnessSha : null,
      ...(options.canonical ? { requestCanonicalSha256: sha(canonicalizeJcs(f.request)) } : {}),
    }),
    entries: [
      {
        path: rel,
        priorSha256: prior === null ? null : sha(prior),
        nextSha256: sha(next),
        stagingRelPath: stagedRel,
        backupRelPath: backupRel,
      },
    ],
  };
  const journalRel = `journals/${tx}.json`;
  const mirrorRel = `.missionspec/.runtime/${journalRel}`;
  const journalPath = path.join(f.gitDir, 'missionspec', journalRel);
  fs.mkdirSync(path.dirname(journalPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(journalPath, pretty(journal));
  put(f.root, mirrorRel, pretty(journal));
  put(f.root, stagedRel, next);
  if (backupRel !== null && prior !== null) put(f.root, backupRel, prior);
  if (options.live !== undefined) put(f.root, rel, options.live);
  if (!isRequest) put(f.root, requestRel, raw);
  return { tx, journal, stagedRel, mirrorRel, journalPath, raw, next };
}

type PlanOperation = 'pop' | 'amend' | 'seed';
type PlanState = 'replacement' | 'installed' | 'installed-no-staging' | 'removal' | 'absent';

function planFixture(f: Awaited<ReturnType<typeof fixture>>, operation: PlanOperation, phase: 'prepared' | 'committing', state: PlanState, target = operation === 'pop' ? planRequirements : operation === 'amend' ? planProposal : planNotes) {
  const tx = crypto.randomUUID(), staging = `.missionspec/.runtime/populate-staging/${tx}`;
  const change = pretty({ schemaVersion: 1, id: planId, title: 'Recovery', createdAt: '2026-01-01T00:00:00.000Z' });
  const requirements = pretty({ schemaVersion: 1, edits: [] }), tasks = pretty({ schemaVersion: 1, tasks: [], checks: [] });
  const proposal = '# Recovery\n', nextProposal = '# Recovery\n\nUpdated.\n';
  const changeRel = `${planDir}/change.json`;
  const entries: Array<{ path: string; prior: string | null; next: string; live?: string }> = [];
  const extra: Record<string, unknown> = {};
  let owner: Record<string, unknown> | null = null, revision: string | null = null;
  if (operation !== 'seed') {
    put(f.root, changeRel, change);
    put(f.root, planProposal, proposal);
    put(f.root, planRequirements, requirements);
    put(f.root, planTasks, tasks);
  }
  if (operation === 'pop') {
    const prior = phase === 'committing' ? JSON.stringify({ schemaVersion: 1, edits: [] }) : null;
    const live = phase === 'prepared' ? (state === 'removal' ? requirements : undefined) : state === 'replacement' ? prior! : requirements;
    if (live === undefined) remove(f.root, planRequirements);
    entries.push({ path: planRequirements, prior, next: requirements, live }, { path: planTasks, prior: tasks, next: tasks, live: tasks });
    extra.stateDigest = sha(canonicalizeJsonRfc8785([sha(change), null, sha(proposal)]));
  } else if (operation === 'amend') {
    revision = computeChangeDigests(resolveSafeWorktreePath(f.root, planDir)).revision;
    if (revision === null) throw Error('Incomplete amend fixture');
    owner = { changeId: planId, sessionId: crypto.randomUUID(), host: 'copilot', revision, sourceCheckout: f.ws.sourceCheckout, editState: 'active', acquiredAt: '2026-01-01T00:00:00.000Z' };
    put(f.root, `${planDir}/approval.json`, pretty({ schemaVersion: 1, changeId: planId, revision, approvedAt: '2026-01-01T00:00:00.000Z', actorLabel: 'Qualifier' }));
    const manifest = computeChangeDigests(resolveSafeWorktreePath(f.root, planDir)).manifest;
    Object.assign(extra, { approvedRev: revision, owner, gen: 1, priorProposal: proposal, stateDigest: sha(canonicalizeJsonRfc8785([revision, null, owner, 1, null, manifest.filter((e) => e.path !== 'proposal.md')])) });
    const live = state === 'replacement' ? (phase === 'prepared' ? nextProposal : proposal) : (phase === 'prepared' ? proposal : nextProposal);
    entries.push({ path: planProposal, prior: proposal, next: nextProposal, live });
  } else {
    extra.mode = 'aft';
    const seedChange = pretty({ schemaVersion: 1, id: planId, title: 'Damaged', createdAt: '2026-01-01T00:00:00.000Z' });
    const damagedTasks = pretty({ schemaVersion: 1, tasks: [{ id: 'T-bad', title: 'B', criteria: [], dependsOn: [] }], checks: [] });
    const live = phase === 'prepared' ? (state === 'removal' ? true : false) : state !== 'replacement';
    for (const [rel, next] of [[planNotes, pretty({ schemaVersion: 1, capability: 'bad-cap', requirements: [] })], [changeRel, seedChange], [planRequirements, requirements], [planTasks, damagedTasks]]) {
      entries.push({ path: rel!, prior: null, next: next!, ...(live ? { live: next! } : {}) });
    }
    if (state === 'absent') fs.mkdirSync(path.dirname(resolveSafeWorktreePath(f.root, target)), { recursive: true });
  }
  const writer = pretty({ schemaVersion: 1, sourceWorktreeId: f.ws.sourceWorktreeId, generation: owner === null ? 0 : 1, owner });
  put(f.root, '.missionspec/.runtime/writer.json', writer);
  fs.writeFileSync(path.join(f.gitDir, 'missionspec', 'writer.json'), writer);
  const journalEntries = entries.map(({ path: rel, prior, next, live }) => {
    const name = path.posix.basename(rel), staged = `${staging}/next-${name}`, backup = prior === null ? null : `${staging}/backup-${name}`;
    put(f.root, staged, next);
    if (backup !== null && prior !== null) put(f.root, backup, prior);
    if (live === undefined) remove(f.root, rel);
    else put(f.root, rel, live);
    if (state === 'installed-no-staging' && rel === target) remove(f.root, staged);
    return { path: rel, priorSha256: prior === null ? null : sha(prior), nextSha256: sha(next), stagingRelPath: staged, backupRelPath: backup };
  });
  const journal = { schemaVersion: 1, transactionFormatVersion: 1, transactionId: tx, operation, changeId: planId, phase, sourceWorktreeId: f.ws.sourceWorktreeId, sourceCheckout: f.ws.sourceCheckout, headOid: f.ws.headOid, stagingRelDir: staging, ...extra, entries: journalEntries };
  const journalPath = path.join(f.gitDir, 'missionspec', 'journals', `${tx}.json`), mirrorRel = `.missionspec/.runtime/journals/${tx}.json`;
  fs.writeFileSync(journalPath, pretty(journal));
  put(f.root, mirrorRel, pretty(journal));
  const entry = entries.find((e) => e.path === target);
  if (!entry) throw Error(`Missing target ${target}`);
  return { tx, journal, journalPath, mirrorRel, staging, entries, target: entry, staged: journalEntries.find((e) => e.path === target)!, recover: () => recoverPlanJournalForTest(f.root, f.ws, operation, planId) };
}

function qualificationReceipt(f: Awaited<ReturnType<typeof fixture>>, raw: string, next: string): string {
  return pretty({ schemaVersion: 1, requestSha256: sha(raw), requestCanonicalSha256: sha(canonicalizeJcs(f.request)), bundleSha256: sha(next) });
}

function activeQualificationJournal(f: Awaited<ReturnType<typeof fixture>>) {
  const dir = path.join(f.gitDir, 'missionspec', 'journals'),
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  expect(names).toHaveLength(1);
  const name = names[0]!, journalPath = path.join(dir, name), journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  expect(journal).toMatchObject({ operation: 'apply-signature', phase: 'committing' });
  return { journalPath, mirrorRel: `.missionspec/.runtime/journals/${name}`, journal };
}

function failFsync(match: (fd: number) => boolean, persistent = false) {
  const real = fsDefault.fsyncSync;
  let failures = 0;
  const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
    if ((persistent || failures === 0) && match(fd)) {
      failures++;
      throw Object.assign(Error('EBADF'), { code: 'EBADF' });
    }
    return real(fd);
  });
  syncBuiltinESMExports();
  return { failed: () => failures > 0, failures: () => failures, restore: () => { sync.mockRestore(); syncBuiltinESMExports(); } };
}

function directoryFd(fd: number, directory: string): boolean {
  const stat = fs.fstatSync(fd);
  if (!stat.isDirectory() || !fs.existsSync(directory)) return false;
  const expected = fs.statSync(directory);
  return stat.dev === expected.dev && stat.ino === expected.ino;
}

function fileFd(fd: number, file: string): boolean {
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || !fs.existsSync(file)) return false;
  const expected = fs.statSync(file);
  return stat.dev === expected.dev && stat.ino === expected.ino;
}

function legacyBundle(f: Awaited<ReturnType<typeof fixture>>): string {
  const { executionMode: _mode, packageName: _name, reapprovalAndArchiveRecovery: _reapproval, qualificationAttestation: _attestation, ...legacy } = f.request;
  return pretty(legacy);
}

function fdStat(kind: 'socket' | 'fifo' | 'file' | 'char', nlink = 1, ino = 42, uid = 1000) {
  return {
    isFIFO: () => kind === 'fifo',
    isSocket: () => kind === 'socket',
    isCharacterDevice: () => kind === 'char',
    isFile: () => kind === 'file',
    nlink,
    ino,
    uid,
  };
}

const harnessUrl = pathToFileURL(path.resolve('scripts/run-qualification.mjs')).href;
async function fd3Child(payload: unknown, token: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const wrong = 'f'.repeat(64);
  const code = `import(${JSON.stringify(harnessUrl)}).then(async m=>{const good=await m.readQualificationFd3Manifest();let bad;try{await m.readQualificationFd3Manifest(4,${JSON.stringify(wrong)});bad="accepted";}catch(e){bad=e.message;}process.stdout.write(JSON.stringify({good,bad}));}).catch(e=>{console.error(e.message);process.exitCode=1;});`;
  const child = spawn(process.execPath, ['-e', code], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
    shell: false,
    env: { ...process.env, COPILOT_QUALIFICATION_FD3_TOKEN: token },
  });
  let stdout = '',
    stderr = '';
  child.stdout?.on('data', (data) => {
    stdout += data.toString();
  });
  child.stderr?.on('data', (data) => {
    stderr += data.toString();
  });
  for (const fd of [3, 4]) {
    const stream = child.stdio[fd] as Writable;
    stream.on('error', () => undefined);
    stream.end(JSON.stringify(payload), () => stream.destroy());
  }
  return new Promise((resolve, reject) => {
    const streams = [child.stdout, child.stderr].filter((stream): stream is NonNullable<typeof stream> => stream !== null);
    let remaining = streams.length;
    let status: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    const finish = () => {
      if (status && remaining === 0) resolve({ code: status.code, stdout, stderr });
    };
    for (const stream of streams) {
      stream.once('end', () => {
        remaining--;
        finish();
      });
      stream.once('error', reject);
    }
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      status = { code, signal };
      finish();
    });
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  qualificationHarness.cleanupTempDirsSync(...disposableRepos.splice(0));
});

describe('qualification signature recovery', () => {
  it('routes ordinary fixture paths through worktree safety and confines invalid paths to negative fixtures', async () => {
    const f = await fixture(), outside = temporary('missionspec-qual-outside-');
    const traversal = `${path.relative(f.root, outside).split(path.sep).join('/')}/sentinel.txt`;
    expect(traversal).toMatch(/^\.\.\//);
    fs.writeFileSync(unsafeFixturePath(f.root, traversal), 'keep');
    fs.symlinkSync(outside, resolveSafeWorktreePath(f.root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const rel of [traversal, 'escape/sentinel.txt', 'nested/../sentinel.txt', 'nested//sentinel.txt', 'nested\\sentinel.txt', '/absolute', 'C:/absolute']) {
      for (const operation of [() => put(f.root, rel, 'changed'), () => read(f.root, rel), () => exists(f.root, rel), () => remove(f.root, rel)]) {
        expect(operation).toThrow(/invalid segment|relative POSIX path|escapes the Git worktree root/);
      }
    }
    expect(read(outside, 'sentinel.txt')).toBe('keep');
    expect(exists(f.root, 'ordinary.txt')).toBe(false);
    put(f.root, 'ordinary.txt', 'safe');
    expect(read(f.root, 'ordinary.txt')).toBe('safe');
    remove(f.root, 'ordinary.txt');
    expect(exists(f.root, 'ordinary.txt')).toBe(false);
  });

  it('normalizes restrictive file modes while preserving executable differences', () => {
    const entry = (mode: number) => new Map([['x', { kind: 'file', mode, sz: 1, sha256: 'x' }]]);
    expect(compareQualificationSnapshotsForTest(entry(0o600), entry(0o644), { compareMtime: false, compareMode: 'executable' })).toBe(0);
    expect(compareQualificationSnapshotsForTest(entry(0o600), entry(0o755), { compareMtime: false, compareMode: 'executable' })).toBe(1);
  });

  it('acquires all ordered journal locks in the test wrapper and releases them on success and failure', async () => {
    const f = await fixture(), tx = crypto.randomUUID();
    const lockDir = path.join(f.gitDir, 'missionspec', 'locks');
    const lockFiles = [
      ['archive.lock', 'archive', undefined],
      ['writer.lock', 'writer', undefined],
      ['changes/qual-bundle.lock', 'change', 'qual-bundle'],
      [`transactions/${tx}.lock`, 'transaction', tx],
    ] as const;
    const locks = () => lockFiles.map(([rel]) => fs.existsSync(path.join(lockDir, rel)));
    const assertLocks = () => {
      expect(locks()).toEqual([true, true, true, true]);
      for (const [rel, kind, targetId] of lockFiles) {
        const file = path.join(lockDir, rel);
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid, kind, ...(targetId === undefined ? {} : { targetId }) });
      }
    };
    expect('journalWrite' in qualificationHarness).toBe(false);
    expect(locks()).toEqual([false, false, false, false]);
    await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'new']], undefined, {
      onPrep: assertLocks,
      onCom: assertLocks,
      onFirst: assertLocks,
      onDone: assertLocks,
    })).resolves.toBe(sha('new'));
    expect(read(f.root, bundleRel)).toBe('new');
    expect(locks()).toEqual([false, false, false, false]);
    const failedTx = crypto.randomUUID();
    await expect(journalWriteForTest(f.root, f.ws, failedTx, 'apply-signature', 'qual-bundle', [[bundleRel, 'again']], 'docs/qualification', {
      onPrep: () => { throw Error('locked failure'); },
    })).rejects.toThrow(/locked failure/);
    expect(locks()).toEqual([false, false, false, false]);
    expect(fs.existsSync(path.join(lockDir, 'transactions', `${failedTx}.lock`))).toBe(false);
    await expect(journalWriteForTest(f.root, f.ws, crypto.randomUUID(), 'apply-signature', 'qual-bundle', [[bundleRel, 'again']])).rejects.toThrow(/Conflicting pending journal/);
    expect(read(f.root, bundleRel)).toBe('new');
  });

  it('restricts generic journal writes to the operation target and rejects unallocated repositories and plan mutations', async () => {
    const f = await fixture();
    const approval = '.missionspec/changes/demo/approval.json';
    const proposal = '.missionspec/changes/demo/proposal.md';
    put(f.root, approval, 'keep approval');
    put(f.root, proposal, 'keep proposal');
    for (const [op, tid, pairs, prefix] of [
      ['apply-signature', 'qual-bundle', [['target.txt', 'bad']], undefined],
      ['apply-signature', 'qual-bundle', [[bundleRel, 'bad']], 'docs'],
      ['apply-signature', 'qual-bundle', [[requestRel, 'bad']], '.missionspec/.runtime'],
      ['write-signing-request', 'qual-bundle', [[bundleRel, 'bad']], 'docs/qualification'],
      ['apply-signature', 'qual-bundle', [[bundleRel, 'bad'], [requestRel, 'bad']], undefined],
      ['apply-signature', 'qual-bundle', [[bundleRel, 'bad'], [bundleRel, 'bad']], undefined],
      ['apply-signature', 'qual-bundle', [[approval, 'bad']], '.missionspec/changes/demo'],
      ['apply-signature', 'other-change', [[bundleRel, 'bad']], undefined],
      ['write-signing-request', 'other-change', [[requestRel, 'bad']], undefined],
      ['amend', 'demo', [[proposal, 'bad']], '.missionspec/changes/demo'],
      ['pop', 'demo', [[proposal, 'bad']], '.missionspec/changes/demo'],
      ['seed', 'demo', [[proposal, 'bad']], '.missionspec/changes/demo'],
      ['approve', 'demo', [[approval, 'bad']], '.missionspec/changes/demo'],
    ] as const) {
      const tx = crypto.randomUUID();
      await expect(journalWriteForTest(f.root, f.ws, tx, op, tid, pairs, prefix, { extra: () => ({ approvedRev: '0'.repeat(64) }) })).rejects.toThrow(/qualification|journal targets|journal prefix|journal change|approval\.json|revision-aware/i);
      expect(fs.existsSync(path.join(f.gitDir, 'missionspec', 'journals', `${tx}.json`))).toBe(false);
    }
    expect(exists(f.root, 'target.txt')).toBe(false);
    expect(exists(f.root, bundleRel)).toBe(false);
    expect(exists(f.root, requestRel)).toBe(false);
    expect(read(f.root, approval)).toBe('keep approval');
    expect(read(f.root, proposal)).toBe('keep proposal');

    for (const extra of [{ operation: 'amend' }, { changeId: 'demo' }, { entries: [{ path: proposal }] }]) {
      const tx = crypto.randomUUID();
      await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'bad']], undefined, { extra: () => extra })).rejects.toThrow(/cannot override transaction identity or targets/);
      expect(fs.existsSync(path.join(f.gitDir, 'missionspec', 'journals', `${tx}.json`))).toBe(false);
      expect(exists(f.root, '.missionspec/.runtime/populate-staging')).toBe(false);
    }

    const unallocated = await fixture(false), tx = crypto.randomUUID();
    await expect(journalWriteForTest(unallocated.root, unallocated.ws, tx, 'write-signing-request', 'qual-bundle', [[requestRel, 'bad']])).rejects.toThrow(/harness-allocated disposable Git repository/);
    expect(exists(unallocated.root, requestRel)).toBe(false);
    expect(fs.existsSync(path.join(unallocated.gitDir, 'missionspec', 'journals', `${tx}.json`))).toBe(false);
    await expect(journalWriteForTest(f.root, unallocated.ws, tx, 'write-signing-request', 'qual-bundle', [[requestRel, 'bad']])).rejects.toThrow(/workspace mismatch/);
    expect(exists(f.root, requestRel)).toBe(false);
    await expect(journalWriteForTest(f.root, f.ws, tx, 'write-signing-request', 'qual-bundle', [[requestRel, 'request']], '.missionspec/.runtime')).resolves.toBe(sha('request'));
    expect(read(f.root, requestRel)).toBe('request');
  });

  it('fails prepared and committing WAL directory flushes before replacing targets', async () => {
    for (const phase of ['prepared', 'committing']) {
      const f = await fixture(), tx = crypto.randomUUID(), dir = path.join(f.gitDir, 'missionspec', 'journals');
      put(f.root, bundleRel, 'old');
      const realSync = fsDefault.fsyncSync, journal = path.join(dir, `${tx}.json`);
      let armed = false;
      const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
        if (armed) throw Object.assign(Error('EINVAL'), { code: 'EINVAL' });
        if (fs.existsSync(journal) && JSON.parse(fs.readFileSync(journal, 'utf8')).phase === phase) { armed = true; throw Object.assign(Error('EINVAL'), { code: 'EINVAL' }); }
        return realSync(fd);
      });
      syncBuiltinESMExports();
      try {
        await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'new']])).rejects.toThrow(/EINVAL/);
        expect(read(f.root, bundleRel)).toBe('old');
        expect(JSON.parse(fs.readFileSync(journal, 'utf8')).phase).toBe(phase);
        expect(fs.existsSync(path.join(f.gitDir, 'missionspec', 'locks', 'transactions', `${tx}.lock`))).toBe(false);
      } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    }
    const f = await fixture(), staged = stage(f), real = fsDefault.fsyncSync;
    let armed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (armed || (fs.fstatSync(fd).isDirectory() && fs.existsSync(staged.journalPath))) { armed = true; throw Object.assign(Error('EINVAL'), { code: 'EINVAL' }); }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EINVAL/);
      expect(exists(f.root, bundleRel)).toBe(false);
      expect(fs.existsSync(staged.journalPath)).toBe(true);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
  });

  it.each(['runtime', 'staging-root', 'transaction', 'authoritative-journals', 'mirror-journals', 'target'] as const)('strictly flushes the parent of a first-transaction %s directory', async (created) => {
    const f = await fixture(), tx = crypto.randomUUID(), journal = path.join(f.gitDir, 'missionspec', 'journals', `${tx}.json`);
    const staging = `.missionspec/.runtime/populate-staging/${tx}`;
    const runtime = resolveSafeWorktreePath(f.root, '.missionspec/.runtime');
    const stagingRoot = resolveSafeWorktreePath(f.root, '.missionspec/.runtime/populate-staging');
    const mirrorDir = resolveSafeWorktreePath(f.root, '.missionspec/.runtime/journals');
    const authoritativeDir = path.dirname(journal);
    const targetDir = resolveSafeWorktreePath(f.root, 'docs/qualification');
    if (created === 'authoritative-journals') fs.rmdirSync(authoritativeDir);
    if (created === 'staging-root' || created === 'transaction' || created === 'mirror-journals') fs.mkdirSync(runtime, { recursive: true });
    if (created === 'transaction' || created === 'mirror-journals') fs.mkdirSync(stagingRoot, { recursive: true });
    const directory = created === 'runtime' ? runtime : created === 'staging-root' ? stagingRoot : created === 'transaction' ? resolveSafeWorktreePath(f.root, staging) : created === 'authoritative-journals' ? authoritativeDir : created === 'mirror-journals' ? mirrorDir : targetDir;
    const parent = path.dirname(directory);
    const fault = failFsync((fd) => process.cwd() === directory && fs.existsSync(directory) && directoryFd(fd, parent), true);
    try {
      await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'new']])).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(fs.existsSync(directory)).toBe(true);
      expect(exists(f.root, bundleRel)).toBe(false);
      expect(fs.existsSync(journal)).toBe(created === 'mirror-journals' || created === 'target');
      expect(exists(f.root, `.missionspec/.runtime/journals/${tx}.json`)).toBe(created === 'target');
      if (created === 'authoritative-journals' || created === 'mirror-journals' || created === 'target') {
        expect(read(f.root, `${staging}/next-v1-qualification-bundle.json`)).toBe('new');
      }
      if (created === 'runtime' || created === 'staging-root' || created === 'transaction' || created === 'authoritative-journals') {
        await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'new']])).rejects.toThrow(/EBADF/);
        expect(fault.failures()).toBe(2);
        expect(exists(f.root, bundleRel)).toBe(false);
        expect(fs.existsSync(journal)).toBe(false);
      }
    } finally { fault.restore(); }
    if (created === 'runtime' || created === 'staging-root' || created === 'transaction' || created === 'authoritative-journals') {
      await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'new']])).resolves.toBe(sha('new'));
      expect(read(f.root, bundleRel)).toBe('new');
      expect(fs.existsSync(journal)).toBe(false);
      expect(exists(f.root, `.missionspec/.runtime/journals/${tx}.json`)).toBe(false);
      expect(exists(f.root, staging)).toBe(false);
      expect(exists(f.root, '.missionspec/.runtime/populate-staging')).toBe(false);
    }
  });

  it('blocks bundle replacement on retry until the existing target directory parent is successfully flushed', async () => {
    const f = await fixture(), raw = pretty(f.request), next = pretty(f.signed()), targetDir = resolveSafeWorktreePath(f.root, 'docs/qualification');
    put(f.root, requestRel, raw);
    expect(fs.existsSync(targetDir)).toBe(false);
    const fault = failFsync((fd) => process.cwd() === targetDir && fs.existsSync(targetDir) && directoryFd(fd, path.dirname(targetDir)), true);
    const run = () => applyQualificationSignatureWithTestKey(f.key, f.root, f.sign(f.request), sha(raw));
    let journal: ReturnType<typeof activeQualificationJournal>;
    try {
      await expect(run()).rejects.toThrow(/EBADF/);
      journal = activeQualificationJournal(f);
      expect(fs.existsSync(targetDir)).toBe(true);
      expect(exists(f.root, bundleRel)).toBe(false);
      expect(read(f.root, requestRel)).toBe(raw);
      expect(read(f.root, journal.journal.stagingRelDir + '/next-v1-qualification-bundle.json')).toBe(next);

      await expect(run()).rejects.toThrow(/EBADF/);
      expect(fault.failures()).toBe(2);
      expect(exists(f.root, bundleRel)).toBe(false);
      expect(read(f.root, requestRel)).toBe(raw);
      expect(fs.readFileSync(journal.journalPath, 'utf8')).toBe(pretty(journal.journal));
      expect(read(f.root, journal.mirrorRel)).toBe(pretty(journal.journal));
      expect(read(f.root, journal.journal.stagingRelDir + '/next-v1-qualification-bundle.json')).toBe(next);
    } finally { fault.restore(); }
    await expect(run()).resolves.toEqual(f.signed());
    expect(read(f.root, bundleRel)).toBe(next);
    expect(read(f.root, completedRequestRel(sha(raw)))).toBe(raw);
    expect(read(f.root, completedReceiptRel(sha(raw)))).toBe(qualificationReceipt(f, raw, next));
    expect(exists(f.root, requestRel)).toBe(false);
    expect(fs.existsSync(journal!.journalPath)).toBe(false);
    expect(exists(f.root, journal!.mirrorRel)).toBe(false);
    expect(exists(f.root, journal!.journal.stagingRelDir)).toBe(false);
    expect(exists(f.root, '.missionspec/.runtime/populate-staging')).toBe(false);
  });

  it.each(['directory', 'identity'] as const)('strictly flushes the Git parent when bootstrapping the first authoritative journal %s', async (which) => {
    const f = await fixture(), raw = pretty(f.request), mission = path.join(f.gitDir, 'missionspec');
    const id = path.join(mission, 'worktree-id.json');
    put(f.root, requestRel, raw);
    if (which === 'directory') fs.rmdirSync(path.join(mission, 'journals'));
    fs.unlinkSync(id);
    if (which === 'directory') fs.rmdirSync(mission);
    const fault = failFsync((fd) => which === 'directory' ? fs.existsSync(mission) && directoryFd(fd, f.gitDir) : fs.existsSync(id) && directoryFd(fd, mission));
    try {
      await expect(applyQualificationSignatureWithTestKey(f.key, f.root, f.sign(f.request), sha(raw))).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(fs.existsSync(mission)).toBe(true);
      expect(fs.existsSync(id)).toBe(which === 'identity');
      expect(read(f.root, requestRel)).toBe(raw);
      expect(exists(f.root, bundleRel)).toBe(false);
    } finally { fault.restore(); }
  });

  it.each(['mirror', 'authoritative'] as const)('preserves recovery staging when retiring the %s journal cannot flush its parent', async (which) => {
    const f = await fixture(), next = pretty(f.signed()), prior = pretty(f.signed(f.alternate));
    const staged = stage(f, { next, prior, live: prior });
    const removed = which === 'mirror' ? resolveSafeWorktreePath(f.root, staged.mirrorRel) : staged.journalPath;
    const parent = path.dirname(removed);
    const fault = failFsync((fd) => !fs.existsSync(removed) && directoryFd(fd, parent));
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(fs.existsSync(removed)).toBe(false);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(read(f.root, staged.stagedRel)).toBe(next);
      expect(read(f.root, staged.journal.entries[0]!.backupRelPath!)).toBe(prior);
      expect(fs.existsSync(staged.journalPath)).toBe(which === 'mirror');
    } finally { fault.restore(); }
    await recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it('flushes an already-absent authoritative journal parent before retiring recovery staging', async () => {
    const f = await fixture(), tx = crypto.randomUUID(), journal = path.join(f.gitDir, 'missionspec', 'journals', `${tx}.json`);
    const staging = `.missionspec/.runtime/populate-staging/${tx}`;
    const parent = path.dirname(journal);
    let removed = false;
    const fault = failFsync((fd) => removed && !fs.existsSync(journal) && directoryFd(fd, parent));
    try {
      await expect(journalWriteForTest(f.root, f.ws, tx, 'apply-signature', 'qual-bundle', [[bundleRel, 'new']], undefined, {
        onDone: () => { fs.unlinkSync(journal); removed = true; },
      })).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(read(f.root, bundleRel)).toBe('new');
      expect(read(f.root, `${staging}/next-v1-qualification-bundle.json`)).toBe('new');
    } finally { fault.restore(); }
  });

  it.each(['recover', 'cleanup'] as const)('flushes the absent authoritative journal parent before %s deletes orphan staging', async (operation) => {
    const f = await fixture(), staged = stage(f), parent = path.dirname(staged.journalPath);
    fs.unlinkSync(staged.journalPath);
    remove(f.root, staged.mirrorRel);
    const run = () => operation === 'recover' ? recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws) : qualificationHarness.cleanupStagingDir(f.root, staged.journal.stagingRelDir);
    const fault = failFsync((fd) => directoryFd(fd, parent));
    try {
      await expect(run()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(read(f.root, staged.stagedRel)).toBe(staged.next);
    } finally { fault.restore(); }
    await run();
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it.each(['absent', 'replacement', 'installed', 'installed-no-staging'] as const)('recovers a committing signing request with an %s target', async (state) => {
    const f = await fixture(), next = pretty(f.request), prior = JSON.stringify(f.request);
    const live = state.startsWith('installed') ? next : state === 'replacement' ? prior : undefined;
    const staged = stage(f, { operation: 'request', next, prior: state === 'replacement' ? prior : undefined, live });
    if (state === 'installed-no-staging') remove(f.root, staged.stagedRel);
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, requestRel)).toBe(next);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.mirrorRel)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it.each([
    ['absent', 'file'],
    ['replacement', 'file'],
    ['installed', 'file'],
    ['installed-no-staging', 'file'],
    ['absent', 'directory'],
    ['replacement', 'directory'],
    ['installed', 'directory'],
    ['installed-no-staging', 'directory'],
  ] as const)('preserves the signing request journal when the %s target fails its %s flush', async (state, failure) => {
    const f = await fixture(), next = pretty(f.request), prior = JSON.stringify(f.request);
    const live = state.startsWith('installed') ? next : state === 'replacement' ? prior : undefined;
    const staged = stage(f, { operation: 'request', next, prior: state === 'replacement' ? prior : undefined, live });
    if (state === 'installed-no-staging') remove(f.root, staged.stagedRel);
    const target = resolveSafeWorktreePath(f.root, requestRel), parent = path.dirname(target), real = fsDefault.fsyncSync;
    let failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (failed) throw Object.assign(Error('EINVAL'), { code: 'EINVAL' });
      const stat = fs.fstatSync(fd);
      if (process.cwd() === parent && fs.existsSync(target)) {
        const targetStat = fs.statSync(target);
        if ((failure === 'file' && stat.isFile() && stat.dev === targetStat.dev && stat.ino === targetStat.ino) ||
          (failure === 'directory' && stat.isDirectory() && fs.readFileSync(target, 'utf8') === next)) {
          failed = true;
          throw Object.assign(Error('EINVAL'), { code: 'EINVAL' });
        }
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EINVAL/);
      expect(failed).toBe(true);
      expect(read(f.root, requestRel)).toBe(next);
      expect(fs.readFileSync(staged.journalPath, 'utf8')).toBe(pretty(staged.journal));
      expect(read(f.root, staged.mirrorRel)).toBe(pretty(staged.journal));
      if (state === 'installed-no-staging') expect(exists(f.root, staged.stagedRel)).toBe(false);
      else expect(read(f.root, staged.stagedRel)).toBe(next);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, requestRel)).toBe(next);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
  });

  it('preserves the journal when the first strict directory flush fails after request replacement', async () => {
    const f = await fixture(), next = pretty(f.request), prior = JSON.stringify(f.request);
    const staged = stage(f, { operation: 'request', next, prior, live: prior });
    const target = resolveSafeWorktreePath(f.root, requestRel), parent = path.dirname(target), real = fsDefault.fsyncSync;
    const failure = process.platform === 'win32' ? 'EIO' : 'EINVAL';
    let failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (!failed && process.cwd() === parent && fs.fstatSync(fd).isDirectory() && fs.existsSync(target) && fs.readFileSync(target, 'utf8') === next) {
        failed = true;
        throw Object.assign(Error(failure), { code: failure });
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(failure);
      expect(failed).toBe(true);
      expect(read(f.root, requestRel)).toBe(next);
      expect(fs.existsSync(staged.journalPath)).toBe(true);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
  });

  it('strictly flushes a prepared signing request restored from backup before retirement', async () => {
    const f = await fixture(), next = pretty(f.request), prior = JSON.stringify(f.request);
    const staged = stage(f, { operation: 'request', phase: 'prepared', next, prior, live: next });
    const target = resolveSafeWorktreePath(f.root, requestRel), parent = path.dirname(target), real = fsDefault.fsyncSync;
    let failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (failed) throw Object.assign(Error('EINVAL'), { code: 'EINVAL' });
      if (process.cwd() === parent && fs.fstatSync(fd).isDirectory() && fs.existsSync(target) && fs.readFileSync(target, 'utf8') === prior) {
        failed = true;
        throw Object.assign(Error('EINVAL'), { code: 'EINVAL' });
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EINVAL/);
      expect(failed).toBe(true);
      expect(read(f.root, requestRel)).toBe(prior);
      expect(fs.existsSync(staged.journalPath)).toBe(true);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, requestRel)).toBe(prior);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
  });

  it.each([
    ['request', 'deleted', 1],
    ['request', 'deleted', 2],
    ['request', 'already-absent', 1],
    ['signature', 'deleted', 1],
    ['signature', 'deleted', 2],
    ['signature', 'already-absent', 1],
  ] as const)('preserves a prepared null-prior %s journal when the %s target parent fails flush %i', async (operation, state, failureIndex) => {
    const f = await fixture(), rel = operation === 'request' ? requestRel : bundleRel,
      next = operation === 'request' ? pretty(f.request) : pretty(f.signed()),
      target = resolveSafeWorktreePath(f.root, rel), parent = path.dirname(target);
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    const staged = stage(f, { operation, phase: 'prepared', next, ...(state === 'deleted' ? { live: next } : {}) });
    const real = fsDefault.fsyncSync;
    let flushes = 0, failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (process.cwd() === parent && fs.fstatSync(fd).isDirectory() && !fs.existsSync(target)) {
        flushes++;
        if (flushes === failureIndex) {
          failed = true;
          throw Object.assign(Error('EBADF'), { code: 'EBADF' });
        }
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EBADF/);
      expect(failed).toBe(true);
      expect(flushes).toBe(failureIndex);
      expect(exists(f.root, rel)).toBe(false);
      expect(fs.existsSync(parent)).toBe(true);
      expect(fs.readFileSync(staged.journalPath, 'utf8')).toBe(pretty(staged.journal));
      expect(read(f.root, staged.mirrorRel)).toBe(pretty(staged.journal));
      expect(read(f.root, staged.stagedRel)).toBe(next);
      expect(staged.journal.entries[0]!.backupRelPath).toBeNull();
      if (operation === 'signature') expect(read(f.root, requestRel)).toBe(staged.raw);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(exists(f.root, rel)).toBe(false);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.mirrorRel)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it.each([
    ['signed', 'file', 'restore'],
    ['signed', 'directory', 'restore'],
    ['signed', 'file', 'installed'],
    ['signed', 'directory', 'installed'],
    ['legacy-unsigned', 'file', 'restore'],
    ['legacy-unsigned', 'directory', 'restore'],
  ] as const)('preserves a prepared %s bundle when its %s flush fails in the %s state', async (format, failure, state) => {
    const f = await fixture(), next = pretty(f.signed()), priorHarness = sha('prior harness');
    const prior = format === 'signed' ? pretty(f.signed(createUnsignedQualificationSigningRequest(f.alternate, { harnessScriptSha256: priorHarness }), priorHarness)) : legacyBundle(f);
    const staged = stage(f, { phase: 'prepared', next, prior, priorFormat: format, priorHarness, live: state === 'restore' ? next : prior });
    const target = resolveSafeWorktreePath(f.root, bundleRel), parent = path.dirname(target), real = fsDefault.fsyncSync;
    const code = failure === 'directory' && process.platform === 'win32' ? 'EBADF' : 'EINVAL';
    let failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (!failed && process.cwd() === parent && fs.existsSync(target) && fs.readFileSync(target, 'utf8') === prior) {
        const stat = fs.fstatSync(fd), targetStat = fs.statSync(target);
        if ((failure === 'file' && stat.isFile() && stat.dev === targetStat.dev && stat.ino === targetStat.ino) ||
          (failure === 'directory' && stat.isDirectory())) {
          failed = true;
          throw Object.assign(Error(code), { code });
        }
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(code);
      expect(failed).toBe(true);
      expect(read(f.root, bundleRel)).toBe(prior);
      expect(read(f.root, requestRel)).toBe(staged.raw);
      expect(fs.readFileSync(staged.journalPath, 'utf8')).toBe(pretty(staged.journal));
      expect(read(f.root, staged.mirrorRel)).toBe(pretty(staged.journal));
      expect(read(f.root, staged.stagedRel)).toBe(next);
      expect(read(f.root, staged.journal.entries[0]!.backupRelPath!)).toBe(prior);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, bundleRel)).toBe(prior);
    expect(read(f.root, requestRel)).toBe(staged.raw);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.mirrorRel)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it.each(['deleted', 'already-absent'] as const)('preserves a prepared signature journal when the %s bundle parent cannot be strictly flushed', async (state) => {
    const f = await fixture(), next = pretty(f.signed()), target = resolveSafeWorktreePath(f.root, bundleRel), parent = path.dirname(target);
    fs.mkdirSync(parent, { recursive: true });
    const staged = stage(f, { phase: 'prepared', next, ...(state === 'deleted' ? { live: next } : {}) });
    const real = fsDefault.fsyncSync;
    let failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (!failed && process.cwd() === parent && fs.fstatSync(fd).isDirectory() && !fs.existsSync(target)) {
        failed = true;
        throw Object.assign(Error('EBADF'), { code: 'EBADF' });
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EBADF/);
      expect(failed).toBe(true);
      expect(exists(f.root, bundleRel)).toBe(false);
      expect(read(f.root, requestRel)).toBe(staged.raw);
      expect(fs.readFileSync(staged.journalPath, 'utf8')).toBe(pretty(staged.journal));
      expect(read(f.root, staged.mirrorRel)).toBe(pretty(staged.journal));
      expect(read(f.root, staged.stagedRel)).toBe(next);
      expect(staged.journal.entries[0]!.backupRelPath).toBeNull();
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(exists(f.root, bundleRel)).toBe(false);
    expect(read(f.root, requestRel)).toBe(staged.raw);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.mirrorRel)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it('retires a prepared absent bundle without creating its missing parent', async () => {
    const f = await fixture(), staged = stage(f, { phase: 'prepared' });
    expect(exists(f.root, 'docs/qualification')).toBe(false);
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(exists(f.root, 'docs/qualification')).toBe(false);
    expect(exists(f.root, bundleRel)).toBe(false);
    expect(read(f.root, requestRel)).toBe(staged.raw);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it.each(['file', 'directory'] as const)('preserves a committing signature journal when the replacement bundle fails its %s flush', async (failure) => {
    const f = await fixture(), next = pretty(f.signed()), prior = pretty(f.signed(f.alternate));
    const staged = stage(f, { next, prior, live: prior });
    const target = resolveSafeWorktreePath(f.root, bundleRel), parent = path.dirname(target), real = fsDefault.fsyncSync;
    const code = failure === 'directory' && process.platform === 'win32' ? 'EBADF' : 'ENOTSUP';
    let failed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (!failed && process.cwd() === parent && fs.existsSync(target) && fs.readFileSync(target, 'utf8') === next) {
        const stat = fs.fstatSync(fd), targetStat = fs.statSync(target);
        if ((failure === 'file' && stat.isFile() && stat.dev === targetStat.dev && stat.ino === targetStat.ino) ||
          (failure === 'directory' && stat.isDirectory())) {
          failed = true;
          throw Object.assign(Error(code), { code });
        }
      }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(code);
      expect(failed).toBe(true);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(read(f.root, requestRel)).toBe(staged.raw);
      expect(fs.readFileSync(staged.journalPath, 'utf8')).toBe(pretty(staged.journal));
      expect(read(f.root, staged.mirrorRel)).toBe(pretty(staged.journal));
      expect(read(f.root, staged.stagedRel)).toBe(next);
      expect(read(f.root, staged.journal.entries[0]!.backupRelPath!)).toBe(prior);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, bundleRel)).toBe(next);
    expect(exists(f.root, requestRel)).toBe(false);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.journal.stagingRelDir)).toBe(false);
  });

  it('flushes an installed bundle directory before retiring a committing journal', async () => {
    const f = await fixture(), next = pretty(f.signed()), staged = stage(f, { next, live: next }), target = resolveSafeWorktreePath(f.root, 'docs/qualification');
    const real = fsDefault.fsyncSync;
    let armed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (armed || (process.cwd() === target && fs.fstatSync(fd).isDirectory())) { armed = true; throw Object.assign(Error('EINVAL'), { code: 'EINVAL' }); }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/EINVAL/);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(fs.existsSync(staged.journalPath)).toBe(true);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
  });

  it('requires target-directory durability during normal signature installation', async () => {
    const f = await fixture(), raw = pretty(f.request), target = resolveSafeWorktreePath(f.root, 'docs/qualification');
    put(f.root, requestRel, raw);
    const real = fsDefault.fsyncSync;
    let armed = false;
    const sync = vi.spyOn(fsDefault, 'fsyncSync').mockImplementation((fd) => {
      if (armed || (process.cwd() === target && fs.fstatSync(fd).isDirectory())) { armed = true; throw Object.assign(Error('EINVAL'), { code: 'EINVAL' }); }
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      await expect(applyQualificationSignatureWithTestKey(f.key, f.root, f.sign(f.request), sha(raw))).rejects.toThrow(/EINVAL/);
      expect(exists(f.root, requestRel)).toBe(true);
    } finally { sync.mockRestore(); syncBuiltinESMExports(); }
  });

  it.each([
    ['install', 'request', 'file'],
    ['install', 'request', 'published-file'],
    ['install', 'request', 'directory'],
    ['install', 'request', 'ancestor'],
    ['install', 'receipt', 'file'],
    ['install', 'receipt', 'published-file'],
    ['install', 'receipt', 'directory'],
    ['install', 'receipt', 'ancestor'],
    ['recover', 'request', 'file'],
    ['recover', 'request', 'published-file'],
    ['recover', 'request', 'directory'],
    ['recover', 'request', 'ancestor'],
    ['recover', 'receipt', 'file'],
    ['recover', 'receipt', 'published-file'],
    ['recover', 'receipt', 'directory'],
    ['recover', 'receipt', 'ancestor'],
  ] as const)('preserves the journal when %s cannot flush the new completed %s %s', async (operation, record, failure) => {
    const f = await fixture(), raw = `  ${JSON.stringify(f.request)}\t`, next = pretty(f.signed());
    const rel = record === 'request' ? completedRequestRel(sha(raw)) : completedReceiptRel(sha(raw)),
      target = resolveSafeWorktreePath(f.root, rel), parent = path.dirname(target), runtime = resolveSafeWorktreePath(f.root, '.missionspec/.runtime');
    const staged = operation === 'recover' ? stage(f, { raw, next, canonical: true }) : (put(f.root, requestRel, raw), undefined);
    const run = () => operation === 'recover' ? recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws) : applyQualificationSignatureWithTestKey(f.key, f.root, f.sign(f.request), sha(raw));
    let journalPath = staged?.journalPath;
    const fault = failFsync((fd) => {
      const stat = fs.fstatSync(fd);
      if (failure === 'ancestor') return process.cwd() === runtime && stat.isDirectory() && fs.existsSync(target);
      if (process.cwd() !== parent) return false;
      if (failure === 'file') return stat.isFile();
      if (failure === 'published-file' && stat.isFile() && fs.existsSync(target)) {
        const targetStat = fs.statSync(target);
        return stat.dev === targetStat.dev && stat.ino === targetStat.ino;
      }
      return failure === 'directory' && stat.isDirectory() && fs.existsSync(target);
    });
    try {
      await expect(run()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(read(f.root, requestRel)).toBe(raw);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(exists(f.root, rel)).toBe(failure !== 'file');
      if (record === 'receipt') expect(read(f.root, completedRequestRel(sha(raw)))).toBe(raw);
      const active = staged ?? activeQualificationJournal(f);
      journalPath = active.journalPath;
      expect(fs.readFileSync(active.journalPath, 'utf8')).toBe(pretty(active.journal));
      expect(read(f.root, active.mirrorRel)).toBe(pretty(active.journal));
    } finally { fault.restore(); }
    await run();
    expect(exists(f.root, requestRel)).toBe(false);
    expect(read(f.root, completedRequestRel(sha(raw)))).toBe(raw);
    expect(read(f.root, completedReceiptRel(sha(raw)))).toBe(qualificationReceipt(f, raw, next));
    expect(fs.existsSync(journalPath!)).toBe(false);
  });

  it.each([
    ['install', 'request', 'file'],
    ['install', 'request', 'directory'],
    ['install', 'request', 'ancestor'],
    ['install', 'receipt', 'file'],
    ['install', 'receipt', 'directory'],
    ['install', 'receipt', 'ancestor'],
    ['recover', 'request', 'file'],
    ['recover', 'request', 'directory'],
    ['recover', 'request', 'ancestor'],
    ['recover', 'receipt', 'file'],
    ['recover', 'receipt', 'directory'],
    ['recover', 'receipt', 'ancestor'],
  ] as const)('preserves the journal when %s cannot flush an existing completed %s %s', async (operation, record, failure) => {
    const f = await fixture(), raw = `  ${JSON.stringify(f.request)}\t`, next = pretty(f.signed());
    put(f.root, completedRequestRel(sha(raw)), raw);
    put(f.root, completedReceiptRel(sha(raw)), qualificationReceipt(f, raw, next));
    const rel = record === 'request' ? completedRequestRel(sha(raw)) : completedReceiptRel(sha(raw)),
      target = resolveSafeWorktreePath(f.root, rel), parent = path.dirname(target), runtime = resolveSafeWorktreePath(f.root, '.missionspec/.runtime');
    const staged = operation === 'recover' ? stage(f, { raw, next, canonical: true }) : (put(f.root, requestRel, raw), undefined);
    const run = () => operation === 'recover' ? recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws) : applyQualificationSignatureWithTestKey(f.key, f.root, f.sign(f.request), sha(raw));
    let journalPath = staged?.journalPath;
    let fileFlushed = false;
    const fault = failFsync((fd) => {
      const stat = fs.fstatSync(fd);
      if (process.cwd() === parent && stat.isFile()) {
        const targetStat = fs.statSync(target);
        if (stat.dev === targetStat.dev && stat.ino === targetStat.ino) {
          fileFlushed = true;
          return failure === 'file';
        }
      }
      if (failure === 'ancestor') return fileFlushed && process.cwd() === runtime && stat.isDirectory();
      return failure === 'directory' && process.cwd() === parent && stat.isDirectory();
    });
    try {
      await expect(run()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(read(f.root, requestRel)).toBe(raw);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(read(f.root, completedRequestRel(sha(raw)))).toBe(raw);
      expect(read(f.root, completedReceiptRel(sha(raw)))).toBe(qualificationReceipt(f, raw, next));
      const active = staged ?? activeQualificationJournal(f);
      journalPath = active.journalPath;
      expect(fs.readFileSync(active.journalPath, 'utf8')).toBe(pretty(active.journal));
      expect(read(f.root, active.mirrorRel)).toBe(pretty(active.journal));
    } finally { fault.restore(); }
    await run();
    expect(exists(f.root, requestRel)).toBe(false);
    expect(fs.existsSync(journalPath!)).toBe(false);
  });

  it.each(['install', 'recover-live', 'recover-absent'] as const)('preserves the journal when %s cannot strictly flush signing-request removal', async (operation) => {
    const f = await fixture(), raw = `  ${JSON.stringify(f.request)}\t`, next = pretty(f.signed());
    const request = resolveSafeWorktreePath(f.root, requestRel), runtime = path.dirname(request),
      receipt = resolveSafeWorktreePath(f.root, completedReceiptRel(sha(raw))), receiptDir = path.dirname(receipt);
    put(f.root, completedRequestRel(sha(raw)), raw);
    put(f.root, completedReceiptRel(sha(raw)), qualificationReceipt(f, raw, next));
    const staged = operation === 'install' ? (put(f.root, requestRel, raw), undefined) : stage(f, { raw, next, canonical: true, ...(operation === 'recover-absent' ? { live: next } : {}) });
    if (operation === 'recover-absent') { remove(f.root, requestRel); remove(f.root, staged!.stagedRel); }
    const run = () => operation === 'install' ? applyQualificationSignatureWithTestKey(f.key, f.root, f.sign(f.request), sha(raw)) : recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws);
    let journalPath = staged?.journalPath;
    let receiptFlushed = false;
    const fault = failFsync((fd) => {
      const stat = fs.fstatSync(fd);
      if (operation === 'recover-absent') {
        if (process.cwd() === receiptDir && stat.isFile()) {
          const target = fs.statSync(receipt);
          if (stat.dev === target.dev && stat.ino === target.ino) receiptFlushed = true;
        }
        return receiptFlushed && process.cwd() === runtime && stat.isDirectory();
      }
      return process.cwd() === runtime && stat.isDirectory() && !fs.existsSync(request);
    });
    try {
      await expect(run()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(exists(f.root, requestRel)).toBe(false);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(read(f.root, completedRequestRel(sha(raw)))).toBe(raw);
      expect(read(f.root, completedReceiptRel(sha(raw)))).toBe(qualificationReceipt(f, raw, next));
      const active = staged ?? activeQualificationJournal(f);
      journalPath = active.journalPath;
      expect(fs.readFileSync(active.journalPath, 'utf8')).toBe(pretty(active.journal));
      expect(read(f.root, active.mirrorRel)).toBe(pretty(active.journal));
    } finally { fault.restore(); }
    await run();
    expect(exists(f.root, requestRel)).toBe(false);
    expect(fs.existsSync(journalPath!)).toBe(false);
  });

  it('rejects a live request that does not match the staged signed payload and preserves the journal and bundle', async () => {
    const f = await fixture(),
      next = pretty(f.signed(f.alternate)),
      staged = stage(f, { next });
    const journalBytes = fs.readFileSync(staged.journalPath, 'utf8');
    expect(() => validateSignatureRequest(f.root, f.ws, staged.journal, f.harnessSha, f.key)).toThrow(/request payload or attestation mismatch/);
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/request payload or attestation mismatch/);
    expect(exists(f.root, bundleRel)).toBe(false);
    expect(read(f.root, requestRel)).toBe(staged.raw);
    expect(read(f.root, staged.stagedRel)).toBe(next);
    expect(fs.readFileSync(staged.journalPath, 'utf8')).toBe(journalBytes);
    expect(read(f.root, staged.mirrorRel)).toBe(journalBytes);
  });

  it('preserves an already-written mismatched bundle and rejects altered request attestation', async () => {
    const f = await fixture(),
      next = pretty(f.signed(f.alternate)),
      staged = stage(f, { next, live: next });
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/request payload or attestation mismatch/);
    expect(read(f.root, bundleRel)).toBe(next);
    expect(fs.existsSync(staged.journalPath)).toBe(true);
    expect(read(f.root, requestRel)).toBe(staged.raw);
    const altered = {
      ...f.request,
      qualificationAttestation: { ...f.request.qualificationAttestation, extra: true },
    };
    const raw = pretty(altered);
    put(f.root, requestRel, raw);
    const journal = {
      ...staged.journal,
      requestSha256: sha(raw),
      nextSha256: sha(pretty(f.signed())),
    };
    put(f.root, staged.stagedRel, pretty(f.signed()));
    expect(() => validateSignatureRequest(f.root, f.ws, journal, f.harnessSha, f.key)).toThrow(/request payload or attestation mismatch/);
  });

  it('commits the matching staged bundle and retires the journal and live request', async () => {
    const f = await fixture(),
      staged = stage(f);
    expect(() => validateSignatureRequest(f.root, f.ws, staged.journal, f.harnessSha, f.key)).not.toThrow();
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, bundleRel)).toBe(staged.next);
    expect(exists(f.root, requestRel)).toBe(false);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
    expect(exists(f.root, staged.mirrorRel)).toBe(false);
  });

  it('recovers a missing legacy request only when the completed bundle reconstructs its raw hash', async () => {
    const f = await fixture(),
      next = pretty(f.signed()),
      staged = stage(f, { next, live: next });
    remove(f.root, requestRel);
    remove(f.root, staged.stagedRel);
    expect(() => validateSignatureRequest(f.root, f.ws, staged.journal, f.harnessSha, f.key)).not.toThrow();
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
    expect(read(f.root, bundleRel)).toBe(next);
    expect(fs.existsSync(staged.journalPath)).toBe(false);

    const bad = stage(f, { next, live: next });
    remove(f.root, requestRel);
    const badJournal = { ...bad.journal, requestSha256: sha('wrong request') };
    put(f.root, bad.mirrorRel, pretty(badJournal));
    fs.writeFileSync(bad.journalPath, pretty(badJournal));
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/request SHA-256 mismatch for completed bundle/);
    expect(read(f.root, bundleRel)).toBe(next);
    expect(fs.existsSync(bad.journalPath)).toBe(true);
  });

  it('keeps recovery pending if the request is absent before bundle completion', async () => {
    const f = await fixture(),
      staged = stage(f);
    remove(f.root, requestRel);
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow(/absent before bundle completion/);
    expect(exists(f.root, bundleRel)).toBe(false);
    expect(fs.existsSync(staged.journalPath)).toBe(true);
    expect(read(f.root, staged.stagedRel)).toBe(staged.next);
  });

  it('recovers compact and CRLF requests after removal without guessing their original bytes', async () => {
    const f = await fixture();
    for (const raw of [JSON.stringify(f.request), pretty(f.request).replace(/\n/g, '\r\n'), `  ${JSON.stringify(f.request)}\t`]) {
      const next = pretty(f.signed()),
        staged = stage(f, { raw, next, live: next, canonical: true });
      remove(f.root, requestRel);
      remove(f.root, staged.stagedRel);
      await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(true);
      expect(fs.existsSync(staged.journalPath)).toBe(false);
    }
  });

  it('accepts compact and CRLF requests during signing and retries idempotently after automatic recovery', async () => {
    for (const rawFormat of [(request: unknown) => JSON.stringify(request), (request: unknown) => pretty(request).replace(/\n/g, '\r\n'), (request: unknown) => `  ${JSON.stringify(request)}\t`]) {
      const f = await fixture(),
        raw = rawFormat(f.request),
        signed = f.signed(),
        sig = f.sign(f.request),
        next = pretty(signed);
      put(f.root, requestRel, raw);
      const applied = await applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha(raw));
      expect(applied).toEqual(signed);
      expect(exists(f.root, requestRel)).toBe(false);
      await expect(applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha(raw))).resolves.toEqual(signed);
      remove(f.root, bundleRel);
      const staged = stage(f, { raw, next, canonical: true });
      await expect(applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha(raw))).resolves.toEqual(signed);
      expect(read(f.root, bundleRel)).toBe(next);
      expect(exists(f.root, requestRel)).toBe(false);
      expect(fs.existsSync(staged.journalPath)).toBe(false);
      await expect(applyQualificationSignatureWithTestKey(f.key, f.root, 'A'.repeat(86) + '==', sha(raw))).rejects.toThrow(/signature does not match recovered bundle|request SHA-256 mismatch/);
      expect(read(f.root, bundleRel)).toBe(next);
    }
  });

  it('rejects a mismatched retry hash or signature without replacing the installed bundle', async () => {
    const f = await fixture(),
      next = pretty(f.signed()),
      sig = f.sign(f.request);
    put(f.root, bundleRel, next);
    await expect(applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha('wrong'))).rejects.toThrow(/request SHA-256 mismatch/);
    await expect(applyQualificationSignatureWithTestKey(f.key, f.root, 'A'.repeat(86) + '==', sha(pretty(f.request)))).rejects.toThrow(/signature does not match recovered bundle/);
    await expect(applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha(pretty(f.request)))).resolves.toEqual(f.signed());
    const crlf = `${JSON.stringify(f.request, null, 2).replace(/\n/g, '\r\n')}\r\n`;
    await expect(applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha(crlf))).resolves.toEqual(f.signed());
    expect(read(f.root, bundleRel)).toBe(next);
  });

  it('ignores recognized orphan journal temp files without hiding invalid entries', async () => {
    const f = await fixture(),
      temp = path.join(f.gitDir, 'missionspec', 'journals', `.tmp-${process.pid}-${crypto.randomUUID()}`);
    fs.writeFileSync(temp, 'interrupted');
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).resolves.toBe(false);
    fs.writeFileSync(path.join(path.dirname(temp), 'unexpected'), 'invalid');
    await expect(recoverQualificationSignatureWithTestKey(f.key, f.root, f.ws)).rejects.toThrow();
  });

  it('rejects a mismatched hash after automatic recovery without undoing the valid journal completion', async () => {
    const f = await fixture(),
      staged = stage(f),
      sig = f.sign(f.request);
    await expect(applyQualificationSignatureWithTestKey(f.key, f.root, sig, sha('wrong'))).rejects.toThrow(/request SHA-256 mismatch/);
    expect(read(f.root, bundleRel)).toBe(staged.next);
    expect(exists(f.root, requestRel)).toBe(false);
    expect(fs.existsSync(staged.journalPath)).toBe(false);
  });
});

describe('qualification plan recovery durability', () => {
  it.each([
    ['pop', 'committing', 'replacement', 'file'],
    ['pop', 'committing', 'replacement', 'directory'],
    ['pop', 'committing', 'installed', 'file'],
    ['pop', 'committing', 'installed', 'directory'],
    ['pop', 'committing', 'installed-no-staging', 'file'],
    ['pop', 'committing', 'installed-no-staging', 'directory'],
    ['pop', 'prepared', 'removal', 'directory'],
    ['pop', 'prepared', 'absent', 'directory'],
    ['amend', 'committing', 'replacement', 'file'],
    ['amend', 'committing', 'replacement', 'directory'],
    ['amend', 'committing', 'installed', 'file'],
    ['amend', 'committing', 'installed', 'directory'],
    ['amend', 'prepared', 'replacement', 'file'],
    ['amend', 'prepared', 'replacement', 'directory'],
    ['amend', 'prepared', 'installed', 'file'],
    ['amend', 'prepared', 'installed', 'directory'],
    ['seed', 'committing', 'replacement', 'file'],
    ['seed', 'committing', 'replacement', 'directory'],
    ['seed', 'committing', 'installed', 'file'],
    ['seed', 'committing', 'installed', 'directory'],
    ['seed', 'committing', 'installed-no-staging', 'file'],
    ['seed', 'committing', 'installed-no-staging', 'directory'],
    ['seed', 'prepared', 'removal', 'directory'],
    ['seed', 'prepared', 'absent', 'directory'],
  ] as const)('preserves %s %s recovery in the %s state when the target %s cannot be flushed', async (operation, phase, state, failure) => {
    const f = await fixture(), plan = planFixture(f, operation, phase, state);
    const target = resolveSafeWorktreePath(f.root, plan.target.path), parent = path.dirname(target);
    const expected = phase === 'committing' ? plan.target.next : operation === 'amend' ? plan.target.prior : null;
    const initial = plan.target.live ?? null;
    const fault = failFsync((fd) => {
      if (process.cwd() !== parent) return false;
      if (failure === 'directory') {
        if (!directoryFd(fd, parent)) return false;
        if (state === 'replacement' && phase === 'committing' || operation === 'amend' && state === 'replacement' && phase === 'prepared') return fs.existsSync(target) && fs.readFileSync(target, 'utf8') === expected;
        return expected === null ? !fs.existsSync(target) : fs.existsSync(target) && fs.readFileSync(target, 'utf8') === expected;
      }
      if (!fs.fstatSync(fd).isFile()) return false;
      return state === 'replacement' ? !fileFd(fd, target) : fileFd(fd, target);
    });
    try {
      await expect(plan.recover()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(fs.readFileSync(plan.journalPath, 'utf8')).toBe(pretty(plan.journal));
      expect(read(f.root, plan.mirrorRel)).toBe(pretty(plan.journal));
      expect(exists(f.root, plan.staging)).toBe(true);
      if (state === 'installed-no-staging') expect(exists(f.root, plan.staged.stagingRelPath)).toBe(false);
      else expect(read(f.root, plan.staged.stagingRelPath)).toBe(plan.target.next);
      if (plan.staged.backupRelPath !== null) expect(read(f.root, plan.staged.backupRelPath)).toBe(plan.target.prior);
      const after = state === 'replacement' && failure === 'file' ? initial : expected;
      if (after === null) expect(exists(f.root, plan.target.path)).toBe(false);
      else expect(read(f.root, plan.target.path)).toBe(after);
    } finally { fault.restore(); }
    await expect(plan.recover()).resolves.toBe(true);
    if (expected === null) expect(exists(f.root, plan.target.path)).toBe(false);
    else expect(read(f.root, plan.target.path)).toBe(expected);
    expect(fs.existsSync(plan.journalPath)).toBe(false);
    expect(exists(f.root, plan.mirrorRel)).toBe(false);
    expect(exists(f.root, plan.staging)).toBe(false);
  });

  it('strictly flushes the seed change directory as well as the specs directory', async () => {
    const f = await fixture(), plan = planFixture(f, 'seed', 'committing', 'installed', `${planDir}/change.json`);
    const target = resolveSafeWorktreePath(f.root, plan.target.path), parent = path.dirname(target);
    const fault = failFsync((fd) => process.cwd() === parent && directoryFd(fd, parent));
    try {
      await expect(plan.recover()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(fs.existsSync(plan.journalPath)).toBe(true);
      expect(exists(f.root, plan.staging)).toBe(true);
    } finally { fault.restore(); }
    await expect(plan.recover()).resolves.toBe(true);
    expect(fs.existsSync(plan.journalPath)).toBe(false);
  });

  it('flushes the nearest existing ancestor when a prepared seed target parent is already absent', async () => {
    const f = await fixture(), plan = planFixture(f, 'seed', 'prepared', 'absent');
    fs.rmdirSync(resolveSafeWorktreePath(f.root, '.missionspec/specs'));
    const parent = resolveSafeWorktreePath(f.root, '.missionspec');
    const fault = failFsync((fd) => process.cwd() === parent && directoryFd(fd, parent));
    try {
      await expect(plan.recover()).rejects.toThrow(/EBADF/);
      expect(fault.failed()).toBe(true);
      expect(fs.existsSync(plan.journalPath)).toBe(true);
      expect(exists(f.root, plan.staging)).toBe(true);
      expect(exists(f.root, '.missionspec/specs')).toBe(false);
    } finally { fault.restore(); }
    await expect(plan.recover()).resolves.toBe(true);
    expect(exists(f.root, '.missionspec/specs')).toBe(false);
    expect(fs.existsSync(plan.journalPath)).toBe(false);
  });
});

describe('qualification HEAD portability', () => {
  it('allows sparse-aware ls-files bookkeeping flags without broadening the observer allowlist', async () => {
    const f = await fixture();
    expect(typeof qualificationHarness.cleanupStagingDir).toBe('function');
    expect('cleanupStagingDirSync' in qualificationHarness).toBe(false);
    const prefix = [...OBSERVATIONAL_GIT_CONFIG_ARGS, `--git-dir=${f.gitDir}`, `--work-tree=${f.root}`];
    const env = createObservationalGitEnv();
    for (const flags of [
      ['--stage', '-z'],
      ['-z', '--stage'],
      ['--stage', '-t', '-z'],
      ['--stage', '-z', '-t'],
      ['-t', '--stage', '-z'],
      ['-t', '-z', '--stage'],
      ['-z', '--stage', '-t'],
      ['-z', '-t', '--stage'],
    ]) {
      expect(
        isAllowedReadOnlyGitBookkeepingArgs([...prefix, 'ls-files', ...flags], {
          effectiveEnv: env,
        }),
      ).toBe(true);
    }
    for (const args of [
      ['--literal-pathspecs', 'check-attr', '-z', 'filter', '--', 'asset.bin'],
      ['--literal-pathspecs', 'check-attr', '-z', '--stdin', 'filter'],
      ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', 'asset.bin'],
      ['cat-file', '--batch-check'],
      ['cat-file', '--batch'],
      ['config', '--bool', 'core.filemode'],
    ]) {
      expect(isAllowedReadOnlyGitBookkeepingArgs([...prefix, ...args], { effectiveEnv: env })).toBe(true);
    }
    expect(isAllowedReadOnlyGitBookkeepingArgs([...prefix, '--literal-pathspecs', 'check-attr', '-z', 'filter', '--', '../escape'], { effectiveEnv: env })).toBe(false);
    expect(isAllowedReadOnlyGitBookkeepingArgs([...prefix, 'ls-files', '--stage', '-t', '-z', '--others'], { effectiveEnv: env })).toBe(false);
  });

  it('uses only the owner execute bit for handoff working modes', async () => {
    if (process.platform === 'win32') return;
    const f = await fixture(),
      file = put(f.root, 'mode.bin', 'mode');
    for (const mode of [0o654, 0o645]) {
      fs.chmodSync(file, mode);
      expect(qualificationHarness.handoffWorkingBytes(f.root, 'mode.bin').mode).toBe('100644');
    }
  });

  it('follows indirect HEAD refs to the leaf branch and OID', async () => {
    const f = await fixture(),
      refDir = path.join(f.gitDir, 'refs', 'heads');
    fs.writeFileSync(path.join(refDir, 'alias'), 'ref: refs/heads/middle\n');
    fs.writeFileSync(path.join(refDir, 'middle'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(f.gitDir, 'HEAD'), 'ref: refs/heads/alias\n');
    const ws = await resolveQualificationWorkspace(f.root);
    expect(ws.sourceCheckout).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
    expect(readLockedWorkspaceIdentitySync(f.root, ws)).toMatchObject({
      headOid: f.ws.headOid,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
    });
    fs.writeFileSync(path.join(refDir, 'middle'), 'ref: refs/heads/alias\n');
    expect(() => readLockedWorkspaceIdentitySync(f.root, ws)).toThrow(/indirection limit/);
  });

  it('preserves Unicode whitespace in HEAD and indirect branch refs without trimming ref bytes', async () => {
    const f = await fixture(), alias = 'refs/heads/alias', leaf = 'refs/heads/\u00a0topic\u2003\ufeff';
    git(f.root, ['check-ref-format', leaf]);
    git(f.root, ['update-ref', leaf, f.ws.headOid]);
    git(f.root, ['symbolic-ref', 'HEAD', alias]);
    fs.writeFileSync(path.join(f.gitDir, 'refs', 'heads', 'alias'), `ref:\t  ${leaf}\r\n`);
    const ws = { ...f.ws, sourceCheckout: { kind: 'branch', ref: leaf } };
    expect(readLockedWorkspaceIdentitySync(f.root, ws)).toMatchObject({ headOid: f.ws.headOid, sourceCheckout: { kind: 'branch', ref: leaf } });
    for (const head of [`ref:\t ${leaf}\n`, `ref:  ${leaf}\r\n`, `ref: ${leaf}`]) {
      fs.writeFileSync(path.join(f.gitDir, 'HEAD'), head);
      expect(readLockedWorkspaceIdentitySync(f.root, ws).sourceCheckout).toEqual({ kind: 'branch', ref: leaf });
    }
    fs.writeFileSync(path.join(f.gitDir, 'HEAD'), `${f.ws.headOid}\n`);
    expect((await resolveQualificationWorkspace(f.root)).sourceCheckout).toEqual({ kind: 'detached', oid: f.ws.headOid });
    for (const head of [`${f.ws.headOid}\u00a0\n`, `\u2003ref: ${leaf}\n`, `ref: ${leaf} \n`]) {
      fs.writeFileSync(path.join(f.gitDir, 'HEAD'), head);
      expect(() => readLockedWorkspaceIdentitySync(f.root, f.ws)).toThrow(/Bad HEAD|Invalid symbolic ref/);
    }
  });

  it('preserves Unicode whitespace in packed refs and rejects invalid UTF-8 in Git records', async () => {
    const f = await fixture(), ref = 'refs/heads/packed\u00a0\u2003', leaf = 'refs/heads/leaf\ufeff';
    const packed = path.join(f.gitDir, 'packed-refs'), head = path.join(f.gitDir, 'HEAD'), loose = path.join(f.gitDir, 'refs', 'heads', 'alias');
    const ws = { ...f.ws, sourceCheckout: { kind: 'branch', ref } };
    fs.writeFileSync(head, `ref: ${ref}\n`);
    fs.writeFileSync(packed, `# pack-refs with: peeled\n${f.ws.headOid} ${ref}\r\n`);
    expect(readLockedWorkspaceIdentitySync(f.root, ws)).toMatchObject({ headOid: f.ws.headOid, sourceCheckout: { kind: 'branch', ref } });
    fs.writeFileSync(packed, `# pack-refs with: peeled\n${'b'.repeat(40)} ${ref} \n${f.ws.headOid} ${ref}\n`);
    expect(readLockedWorkspaceIdentitySync(f.root, ws).headOid).toBe(f.ws.headOid);
    fs.writeFileSync(packed, `# pack-refs with: peeled\n${f.ws.headOid} ${ref} \n`);
    expect(() => readLockedWorkspaceIdentitySync(f.root, ws)).toThrow();
    fs.writeFileSync(packed, '');
    const invalid = Buffer.from([0xc3, 0x28]);
    for (const [target, bytes, expected] of [
      [head, Buffer.concat([Buffer.from('ref: refs/heads/'), invalid, Buffer.from('\n')]), /encoded data|UTF-8/i],
      [loose, Buffer.concat([Buffer.from('ref: '), Buffer.from(leaf), invalid, Buffer.from('\n')]), /encoded data|UTF-8/i],
      [packed, Buffer.concat([Buffer.from(`${f.ws.headOid} ${leaf}`), invalid, Buffer.from('\n')]), /encoded data|UTF-8/i],
    ] as const) {
      fs.writeFileSync(head, `ref: refs/heads/alias\n`);
      fs.writeFileSync(loose, `ref: ${leaf}\n`);
      fs.writeFileSync(packed, '');
      fs.writeFileSync(target, bytes);
      expect(() => readLockedWorkspaceIdentitySync(f.root, f.ws)).toThrow(expected);
    }
  });

  it('follows an admin ref into a common packed ref in a linked worktree', async () => {
    const f = await fixture(),
      parent = temporary('missionspec-qual-linked-'),
      linked = path.join(parent, 'linked');
    git(f.root, ['worktree', 'add', '--detach', linked, 'HEAD']);
    const admin = git(linked, ['rev-parse', '--path-format=absolute', '--git-dir']);
    fs.mkdirSync(path.join(admin, 'missionspec'), { recursive: true });
    fs.writeFileSync(path.join(admin, 'missionspec', 'worktree-id.json'), pretty({ schemaVersion: 1, sourceWorktreeId: crypto.randomUUID() }));
    fs.mkdirSync(path.join(admin, 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(admin, 'refs', 'heads', 'alias'), 'ref: refs/heads/missing\n');
    fs.writeFileSync(path.join(f.gitDir, 'refs', 'heads', 'alias'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(admin, 'HEAD'), 'ref: refs/heads/alias\n');
    fs.writeFileSync(path.join(f.gitDir, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${f.ws.headOid} refs/heads/main\n`);
    fs.rmSync(path.join(f.gitDir, 'refs', 'heads', 'main'));
    const ws = await resolveQualificationWorkspace(linked);
    expect(ws.sourceCheckout).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
    expect(readLockedWorkspaceIdentitySync(linked, ws)).toMatchObject({
      headOid: f.ws.headOid,
      sourceCheckout: { kind: 'branch', ref: 'refs/heads/main' },
    });
    expect((await resolveQualificationWorkspace(linked)).sourceCheckout).toEqual({
      kind: 'branch',
      ref: 'refs/heads/main',
    });
    fs.rmSync(path.join(f.gitDir, 'refs', 'heads', 'alias'));
    fs.appendFileSync(path.join(f.gitDir, 'packed-refs'), `${f.ws.headOid} refs/heads/alias\n`);
    expect((await resolveQualificationWorkspace(linked)).sourceCheckout).toEqual({
      kind: 'branch',
      ref: 'refs/heads/alias',
    });
    fs.writeFileSync(path.join(admin, 'refs', 'heads', 'private-only'), `${f.ws.headOid}\n`);
    fs.writeFileSync(path.join(admin, 'HEAD'), 'ref: refs/heads/private-only\n');
    await expect(resolveQualificationWorkspace(linked)).rejects.toThrow(/HEAD object mismatch/);
  });
});

describe('qualification fd3 and npm portability', () => {
  it('does not mutate process environment or child-process methods on import', () => {
    const code = `const cp=require('node:child_process'),before=cp.spawn,proto=cp.ChildProcess.prototype.spawn;import(${JSON.stringify(harnessUrl)}).then(()=>console.log(JSON.stringify({git:process.env.GIT_QUALIFICATION_SENTINEL,mission:process.env.MISSIONSPEC_QUALIFICATION_SENTINEL,global:process.env.GIT_CONFIG_GLOBAL,spawn:cp.spawn===before,prototype:cp.ChildProcess.prototype.spawn===proto})));`;
    const output = execFileSync(process.execPath, ['-e', code], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_QUALIFICATION_SENTINEL: 'keep',
        MISSIONSPEC_QUALIFICATION_SENTINEL: 'keep',
        GIT_CONFIG_GLOBAL: 'sentinel',
      },
    });
    expect(JSON.parse(output.trim())).toEqual({
      git: 'keep',
      mission: 'keep',
      global: 'sentinel',
      spawn: true,
      prototype: true,
    });
  });

  it('accepts Linux anonymous sockets with nlink 1 and rejects named descriptors', () => {
    const missing = () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    };
    const socket = fdStat('socket');
    expect(
      isAnonymousQualificationFd3(socket, 3, {
        platform: 'linux',
        uid: 1000,
        readlink: () => 'socket:[42]',
        readFile: () => 'Num RefCount Protocol Flags Type St Inode Path\n000: 02 00000000 00000000 0001 03 42\n',
      }),
    ).toBe(true);
    expect(
      isAnonymousQualificationFd3(socket, 3, {
        platform: 'linux',
        uid: 1000,
        readlink: () => 'socket:[42]',
        readFile: () => '000: 02 00000000 00000000 0001 03 42 /tmp/named.sock\n',
      }),
    ).toBe(false);
    expect(
      isAnonymousQualificationFd3(socket, 3, {
        platform: 'linux',
        uid: 1000,
        readlink: () => 'socket:[99]',
        readFile: missing,
      }),
    ).toBe(false);
    expect(
      isAnonymousQualificationFd3(fdStat('fifo'), 3, {
        platform: 'linux',
        readlink: () => 'pipe:[42]',
        readFile: missing,
      }),
    ).toBe(true);
    expect(
      isAnonymousQualificationFd3(fdStat('fifo'), 3, {
        platform: 'linux',
        readlink: () => '/tmp/named.fifo',
        readFile: missing,
      }),
    ).toBe(false);
    expect(isAnonymousQualificationFd3(fdStat('socket', 0), 3, { platform: 'darwin', uid: 1000 })).toBe(true);
    expect(isAnonymousQualificationFd3(fdStat('socket', 2), 3, { platform: 'linux', uid: 1000 })).toBe(false);
    expect(isAnonymousQualificationFd3(fdStat('file'), 3, { platform: 'linux', uid: 1000 })).toBe(false);
    expect(isAnonymousQualificationFd3({ ...fdStat('char'), mode: 0o010000 }, 3, { platform: 'win32' })).toBe(true);
    expect(isAnonymousQualificationFd3({ ...fdStat('char'), mode: 0o020000 }, 3, { platform: 'win32' })).toBe(false);
  });

  it('reads the intended child IPC token through a real fd3 pipe or socket and rejects a wrong token', async () => {
    const token = crypto.randomBytes(32).toString('hex'),
      payload = { fd3Token: token, manifest: { version: 1 } };
    const result = await fd3Child(payload, token);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      good: { version: 1 },
      bad: expect.stringContaining('token or manifest'),
    });
  });

  it('exits the parent bootstrap after fd3 EOF instead of waiting for the extra pipe to close', async () => {
    const child = spawn(process.execPath, [path.resolve(harnessRel), '--bad'], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stderr = '';
    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });
    const result = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Qualification bootstrap waited for fd3 after child exit.'));
      }, 50000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    expect(result, stderr).toBe(2);
    expect(stderr).toContain('Usage: node');
  }, 60000);

  it('uses absolute Node and npm-cli.js on Windows without executing npm.cmd', () => {
    const node = 'C:\\Program Files\\nodejs\\node.exe',
      dir = 'C:\\Program Files\\nodejs',
      script = `${dir}\\node_modules\\npm\\bin\\npm-cli.js`;
    const files = new Set([node, script, `${dir}\\npm.cmd`]);
    const realpath = (file: string) => {
      if (files.has(file)) return file;
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    };
    const stat = (file: string) => ({ isFile: () => files.has(file) });
    const access = vi.fn(),
      outside = () => true;
    const tool = resolveQualificationNpm({
      platform: 'win32',
      node,
      envPath: dir,
      realpath,
      stat,
      access,
      outside,
    });
    expect(tool).toEqual({ bin: node, args: [script] });
    expect(access).not.toHaveBeenCalled();
    const exec = vi.fn(() => 'packed');
    expect(runQualificationNpm(['pack', '--json'], { cwd: 'C:\\work', shell: true }, tool, exec)).toBe('packed');
    expect(exec).toHaveBeenCalledWith(node, [script, 'pack', '--json'], {
      cwd: 'C:\\work',
      shell: false,
    });
  });

  it('ignores worktree-local npm shims and resolves the installed npm on this host', () => {
    const node = '/tools/node',
      decoy = '/work/node_modules/.bin/npm',
      script = '/trusted/npm-cli.js';
    const files = new Map([
      [node, node],
      [decoy, script],
    ]);
    const realpath = (file: string) => {
      const target = files.get(file);
      if (target) return target;
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    };
    const stat = (file: string) => ({ isFile: () => [...files.values()].includes(file) });
    expect(() =>
      resolveQualificationNpm({
        platform: 'linux',
        node,
        envPath: '/work/node_modules/.bin',
        realpath,
        stat,
        access: () => undefined,
        outside: (file: string) => !file.startsWith('/work/'),
      }),
    ).toThrow(/trusted npm/);
    const actual = resolveQualificationNpm();
    expect(path.isAbsolute(actual.bin)).toBe(true);
    expect(actual.bin).not.toMatch(/npm\.cmd$/i);
    expect(runQualificationNpm(['--version'], { encoding: 'utf8' }, actual).trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
