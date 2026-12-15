import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
const productionVerifyMod = (await import(
  // @ts-expect-error -- .mjs script
  '../../scripts/verify-qualification-bundle.mjs'
)) as Record<string, any>;
const {
  REQUIRED_CLIENTS, TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, canonicalizeJcs, createSyntheticQualificationBundle,
  createTestOnlyQualificationBundleVerifier, createUnsignedQualificationSigningRequest, incorporateExternalQualificationSignature,
  loadAndVerifyQualificationBundle, readRegularNonSymlinkWorktreeFile, resolveSafeWorktreePath, verifyQualificationBundle, verifyQualificationPayload,
} = productionVerifyMod;
const ephemeralKeyPair = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const TEST_PUBLIC_KEY_PEM = ephemeralKeyPair.publicKey, testOnlyVerifier = createTestOnlyQualificationBundleVerifier(TEST_PUBLIC_KEY_PEM);
vi.resetModules();
vi.doMock('../../scripts/verify-qualification-bundle.mjs', () => ({ ...productionVerifyMod, verifyQualificationBundle: testOnlyVerifier.verifyBundle, loadAndVerifyQualificationBundle: testOnlyVerifier.loadAndVerifyBundle }));
const releaseHelper = (await import(
  // @ts-expect-error -- .mjs script
  '../../scripts/release-helper.mjs'
)) as Record<string, any>;
const {
  CANONICAL_NPM_REGISTRY, acquireShortStageCommitLockSync, assertCanonicalNpmRegistryUrl, assertExternalStagePathBoundarySync, assertPrivateExternalDirSync,
  cleanStageDirSync, computeArtifactDigests, createSanitizedReleaseGitEnv, extractTarballPackageManifestSync, formatSha256ChecksumLine, gitShowSha256,
  normalizeRegistryUrl, packAndStageReleaseArtifacts, parseCanonicalGitHubRepoSlug, parseReleaseHelperArgs, prepareDownloadedStageDirSync,
  publishGitHubRelease, readStageManifestSync, runReleaseWorkflow, stagePublishNpmPackage, verifyReleaseTagAndCommit, withImmutablePublicationSnapshot,
} = releaseHelper;
type TarSpec = { name: string; content: string | Buffer; typeflag?: string; prefix?: string };
function buildUstarTarballBytes(entries: TarSpec[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = typeof e.content === 'string' ? Buffer.from(e.content, 'utf8') : e.content, hdr = Buffer.alloc(512, 0);
    hdr.write(e.name, 0, 100, 'utf8');
    hdr.write('0000644\x000000000\x000000000\x00', 100, 24, 'ascii');
    hdr.write(`${data.length.toString(8).padStart(11, '0')}\x0000000000000\x00`, 124, 24, 'ascii');
    hdr.fill(0x20, 148, 156);
    hdr.write(e.typeflag ?? '0', 156, 1, 'ascii');
    hdr.write('ustar\x0000', 257, 8, 'ascii');
    if (e.prefix) hdr.write(e.prefix, 345, 155, 'utf8');
    let sum = 0;
    for (const b of hdr) sum += b;
    hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(hdr, data, Buffer.alloc((512 - (data.length % 512)) % 512, 0));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}
function formatPaxRecord(key: string, value: string): string {
  const suffix = ` ${key}=${value}\n`, n = Buffer.byteLength(suffix, 'utf8');
  let len = n + String(n).length;
  while (String(len).length + n !== len) len = String(len).length + n;
  return `${len}${suffix}`;
}
const sha256Hex = (v: string | Buffer) => crypto.createHash('sha256').update(v).digest('hex');
const PKG_NAME = '@msn-control/missionspec', BUNDLE_NAME = 'v1-qualification-bundle.json', BUNDLE_REL = `docs/qualification/${BUNDLE_NAME}`;
const CANONICAL_REPO = 'voyager163/missionspec', ORIGIN_URL = `https://github.com/${CANONICAL_REPO}.git`, PKG_REPO_URL = `git+https://github.com/${CANONICAL_REPO}.git`;
const BASE_PKG = { name: PKG_NAME, version: '0.1.0', repository: { type: 'git', url: PKG_REPO_URL } };
const HARNESS_SRC = '// stub\n', HARNESS_SHA = sha256Hex(HARNESS_SRC);
const BASE_TGZ = buildUstarTarballBytes([{ name: 'package/package.json', content: `${JSON.stringify(BASE_PKG)}\n` }]), BASE_TGZ_SHA = sha256Hex(BASE_TGZ);
const TMP_REAL = fs.realpathSync.native(os.tmpdir()), fetch404 = (async () => new Response('Not Found', { status: 404 })) as typeof fetch;
const createSanitizedTestGitEnv = (): NodeJS.ProcessEnv => createSanitizedReleaseGitEnv();
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: createSanitizedTestGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const canonicalTestRepoRoot = fs.realpathSync.native(gitIn(path.dirname(fileURLToPath(import.meta.url)), 'rev-parse', '--show-toplevel'));
function resolveNpmCliJsPath(): string {
  const dirs = [path.dirname(process.execPath), ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)];
  try { dirs.push(...execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['npm'], { encoding: 'utf8', shell: false }).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((p) => path.dirname(p))); } catch { /* ignore */ }
  for (const d of dirs) {
    const cs = [path.join(d, 'node_modules/npm/bin/npm-cli.js'), path.resolve(d, '../lib/node_modules/npm/bin/npm-cli.js')];
    try { const r = fs.realpathSync(path.join(d, 'npm')); cs.push(r.endsWith('npm-cli.js') ? r : path.join(path.dirname(r), 'npm-cli.js')); } catch { /* ignore */ }
    for (const c of cs) { try { if (fs.statSync(c).isFile()) return c; } catch { /* next */ } }
  }
  throw new Error('Unable to locate npm-cli.js.');
}
const NPM_CLI_JS = resolveNpmCliJsPath();
const runRealNpmCliSync = (args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => execFileSync(process.execPath, [NPM_CLI_JS, ...args], { ...opts, encoding: 'utf8', shell: false });
function commitWorktreeFile(cwd: string, relFile: string, content: string, message: string): string {
  fs.writeFileSync(resolveSafeWorktreePath(cwd, relFile), content, 'utf8');
  gitIn(cwd, 'add', relFile); gitIn(cwd, 'commit', '-m', message);
  return gitIn(cwd, 'rev-parse', 'HEAD');
}
function buildUnsignedTestQualificationPayload(overrides: Record<string, unknown> = {}) {
  const base = structuredClone(createSyntheticQualificationBundle()) as Record<string, any>;
  delete base.isSyntheticSelfTest; delete base.qualificationAttestation;
  Object.assign(base, { packageTarballSha256: BASE_TGZ_SHA, nodeVersion: 'v22.0.0', os: 'darwin-arm64' }, overrides);
  const rev = sha256Hex('rev-1'), notes = sha256Hex('notes-1');
  for (const cid of REQUIRED_CLIENTS as string[]) {
    base.journeys.e2e1RepeatInit[cid].revision = rev;
    Object.assign(base.journeys.e2e2ExistingRepo[cid], { revision: rev, countNotesBaselineHash: notes, countNotesFinalHash: notes });
  }
  Object.assign(base.reapprovalAndArchiveRecovery, { initialRevision: sha256Hex('init-1'), reapprovedRevision: sha256Hex('reapp-1') });
  return base;
}
const UNSIGNED_PAYLOAD = buildUnsignedTestQualificationPayload();
const SIGN_REQ = createUnsignedQualificationSigningRequest(UNSIGNED_PAYLOAD, { harnessScriptSha256: HARNESS_SHA });
const SIG_B64 = crypto.sign(null, Buffer.from(canonicalizeJcs(SIGN_REQ.qualificationAttestation), 'utf8'), ephemeralKeyPair.privateKey).toString('base64');
const SIGNED_BUNDLE = testOnlyVerifier.incorporateSignature(SIGN_REQ, SIG_B64, { expectedHarnessScriptSha256: HARNESS_SHA });
function signTestBundlePayload(overrides: Record<string, unknown> = {}) {
  const req = createUnsignedQualificationSigningRequest(buildUnsignedTestQualificationPayload(overrides), { harnessScriptSha256: HARNESS_SHA });
  return testOnlyVerifier.incorporateSignature(req, crypto.sign(null, Buffer.from(canonicalizeJcs(req.qualificationAttestation), 'utf8'), ephemeralKeyPair.privateKey).toString('base64'), { expectedHarnessScriptSha256: HARNESS_SHA });
}
type MockCall = { args: string[]; cwd?: string; env?: Record<string, string | undefined> };
type MockExecState = { ghExists?: boolean; ghCalls?: number; ghInvocations?: MockCall[]; remoteTagCommitSha?: string; annotatedTagObjectSha?: string; packArgs?: string[]; packEnv?: Record<string, string | undefined>; publishCall?: MockCall };
const tempDirs: string[] = [];
const allocTmpPath = (prefix = 'ms') => { const d = path.join(TMP_REAL, `${prefix}-${crypto.randomUUID()}`); tempDirs.push(d); return d; };
afterEach(() => { for (const dir of tempDirs.splice(0)) { try { cleanStageDirSync(dir); } catch { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } } } });
function createTempReleaseRepo(opts?: { publishRegistry?: string; publishConfig?: Record<string, unknown>; npmrc?: string; repository?: unknown; bin?: unknown; originUrl?: string; tarballBytes?: Buffer; bundleOverride?: Record<string, unknown> }) {
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-rel-')); tempDirs.push(rawDir);
  const realRoot = fs.realpathSync.native(rawDir);
  const pkg: Record<string, unknown> = { name: PKG_NAME, version: '0.1.0', repository: opts && 'repository' in opts ? opts.repository : { type: 'git', url: PKG_REPO_URL } };
  if (opts && 'bin' in opts) pkg.bin = opts.bin;
  if (opts?.publishConfig) pkg.publishConfig = opts.publishConfig; else if (opts?.publishRegistry) pkg.publishConfig = { registry: opts.publishRegistry };
  const tarballBytes = Buffer.from(opts?.tarballBytes ?? BASE_TGZ), digests = computeArtifactDigests(tarballBytes), filename = 'msn-control-missionspec-0.1.0.tgz', checksumLine = formatSha256ChecksumLine(digests.sha256, filename);
  for (const d of ['scripts', 'docs/qualification']) fs.mkdirSync(resolveSafeWorktreePath(realRoot, d), { recursive: true });
  fs.writeFileSync(resolveSafeWorktreePath(realRoot, 'scripts/run-qualification.mjs'), HARNESS_SRC, 'utf8');
  fs.writeFileSync(resolveSafeWorktreePath(realRoot, 'package.json'), `${JSON.stringify(pkg)}\n`, 'utf8');
  if (opts?.npmrc) fs.writeFileSync(resolveSafeWorktreePath(realRoot, '.npmrc'), opts.npmrc, 'utf8');
  const bundlePath = resolveSafeWorktreePath(realRoot, BUNDLE_REL);
  fs.writeFileSync(bundlePath, `${JSON.stringify(opts?.bundleOverride ?? SIGNED_BUNDLE)}\n`, 'utf8');
  gitIn(realRoot, 'init'); fs.mkdirSync(resolveSafeWorktreePath(realRoot, '.git/empty-hooks'), { recursive: true });
  for (const a of [['config', 'core.hooksPath', '.git/empty-hooks'], ['config', 'commit.gpgsign', 'false'], ['config', 'user.email', 't@e.co'], ['config', 'user.name', 'T'], ['add', '.'], ['commit', '-m', 'v0.1.0'], ['tag', 'v0.1.0'], ['remote', 'add', 'origin', opts?.originUrl ?? ORIGIN_URL]]) gitIn(realRoot, ...a);
  const headCommit = gitIn(realRoot, 'rev-parse', 'HEAD'), tagEnv = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0', GITHUB_SHA: headCommit };
  const makeStageDir = () => {
    const sd = fs.mkdtempSync(path.join(TMP_REAL, 'ms-stage-')); fs.chmodSync(sd, 0o700); tempDirs.push(sd);
    for (const [n, c] of [[filename, tarballBytes], [`${filename}.sha256`, checksumLine], [BUNDLE_NAME, fs.readFileSync(bundlePath)]] as const) fs.writeFileSync(path.join(sd, n), c, { mode: 0o444 });
    return sd;
  };
  const makeExecMock = (state: MockExecState = {}) =>
    ((bin: string, args: string[], o?: { cwd?: string; env?: Record<string, string | undefined>; encoding?: BufferEncoding }) => {
      const argAfter = (flag: string) => args[args.indexOf(flag) + 1] ?? '';
      if (bin === 'npm' && args[0] === 'pack') { state.packArgs = args; state.packEnv = o?.env; fs.writeFileSync(path.join(argAfter('--pack-destination'), filename), tarballBytes); return JSON.stringify([{ filename }]); }
      if (bin === 'npm' && args[0] === 'stage') { state.publishCall = { args, cwd: o?.cwd, env: o?.env }; return ''; }
      if (bin === 'gh') {
        state.ghCalls = (state.ghCalls ?? 0) + 1; (state.ghInvocations ??= []).push({ args: [...args], cwd: o?.cwd, env: o?.env ? { ...o.env } : undefined });
        if (args[0] === 'api') {
          const ep = args[1] ?? '', sha = state.remoteTagCommitSha ?? headCommit;
          if (ep === `repos/${CANONICAL_REPO}/git/ref/tags/v0.1.0`) return JSON.stringify({ ref: 'refs/tags/v0.1.0', object: state.annotatedTagObjectSha ? { type: 'tag', sha: state.annotatedTagObjectSha } : { type: 'commit', sha } });
          if (state.annotatedTagObjectSha && ep === `repos/${CANONICAL_REPO}/git/tags/${state.annotatedTagObjectSha}`) return JSON.stringify({ sha: state.annotatedTagObjectSha, object: { type: 'commit', sha } });
          throw new Error(`Unexpected gh api: ${ep}`);
        }
        if (args[1] === 'view' && state.ghExists === false) throw new Error('release not found');
        if (args[1] === 'create') { state.ghExists = true; return ''; }
        if (args[1] === 'view') return JSON.stringify({ assets: [filename, `${filename}.sha256`, BUNDLE_NAME].map((name) => ({ name })) });
        if (args[1] === 'download') { const pat = argAfter('--pattern'); fs.writeFileSync(path.join(argAfter('--dir'), pat), pat === filename ? tarballBytes : pat === `${filename}.sha256` ? checksumLine : fs.readFileSync(bundlePath)); }
        return '';
      }
      const cwd = o?.cwd ?? realRoot, env = (o?.env ?? createSanitizedTestGitEnv()) as NodeJS.ProcessEnv;
      if (bin === 'git' && args[0] === 'ls-remote' && args[2] === 'origin') {
        const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, env, encoding: 'utf8' }).trim();
        if ([ORIGIN_URL, `https://github.com/${CANONICAL_REPO}`, `git@github.com:${CANONICAL_REPO}.git`].includes(origin)) { const r = [...args]; r[2] = realRoot; return execFileSync('git', r, { cwd, env, ...(o?.encoding ? { encoding: o.encoding } : {}) }); }
      }
      return execFileSync(bin, args, { cwd, env, ...(o?.encoding ? { encoding: o.encoding } : {}) });
    }) as typeof execFileSync;
  const base = { realRoot, env: tagEnv }, stageOpts = () => ({ ...base, stageDir: makeStageDir(), filename, digests, execFileImpl: makeExecMock() });
  const pack = (extra: Record<string, unknown> = {}) => packAndStageReleaseArtifacts({ ...base, packageVersion: '0.1.0', execFileImpl: makeExecMock(), ...extra });
  const stageNpm = (extra: Record<string, unknown> = {}) => stagePublishNpmPackage({ ...stageOpts(), packageName: PKG_NAME, packageVersion: '0.1.0', fetchImpl: fetch404, ...extra });
  const pubGh = (extra: Record<string, unknown> = {}) => publishGitHubRelease({ ...stageOpts(), expectedTag: 'v0.1.0', ...extra });
  const verifyTag = (extra: Record<string, unknown> = {}) => verifyReleaseTagAndCommit({ ...base, execFileImpl: makeExecMock(), ...extra });
  const snapshot = <T>(extra: Record<string, unknown>, cb: (s: any) => T) => withImmutablePublicationSnapshot({ realRoot, stageDir: makeStageDir(), filename, packageVersion: '0.1.0', digests, ...extra }, cb);
  return { root: realRoot, tarballBytes, digests, filename, checksumLine, headCommit, tagEnv, makeStageDir, makeExecMock, pack, stageNpm, pubGh, verifyTag, snapshot };
}
describe('verify-qualification-bundle & release-helper', () => {
  it('enforces pinned operator Ed25519 signature and isolates test-only verifier', () => {
    expect(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM).toBe('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAsKb3r6+jE6qUpQMFjqEvXfu7P2msiYdYuC8GjVX61LI=\n-----END PUBLIC KEY-----\n');
    for (const k of ['', TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM.trim()]) expect(() => createTestOnlyQualificationBundleVerifier(k)).toThrow(/production operator trust anchor/);
    const synth = createSyntheticQualificationBundle(), strippedSynth = structuredClone(synth);
    delete strippedSynth.isSyntheticSelfTest;
    expect(synth.isSyntheticSelfTest).toBe(true);
    expect(verifyQualificationBundle(synth, { allowSynthetic: true }).valid).toBe(true);
    for (const [b, o] of [[synth, undefined], [synth, { allowSynthetic: false }], [synth, { requireProductionAttestation: true }], [strippedSynth, undefined], [strippedSynth, { requireProductionAttestation: true }]] as const) expect(verifyQualificationBundle(b, o).valid).toBe(false);
    expect(productionVerifyMod.computeQualificationAttestation).toBeUndefined();
    expect(productionVerifyMod.signQualificationBundle).toBeUndefined();
    expect(verifyQualificationPayload(structuredClone(UNSIGNED_PAYLOAD))).toEqual({ valid: true, errors: [], payloadSha256: SIGN_REQ.qualificationAttestation.payloadSha256 });
    expect(SIGN_REQ.qualificationAttestation.signatureBase64).toBeUndefined();
    expect(() => incorporateExternalQualificationSignature(SIGN_REQ, { invalid: true } as any)).toThrow(/signatureBase64/i);
    const badReq = structuredClone(SIGN_REQ); badReq.qualificationAttestation.packageTarballSha256 = '12'.repeat(32);
    expect(() => testOnlyVerifier.incorporateSignature(badReq, SIG_B64)).toThrow(/does not match measured payload/i);
    expect(() => incorporateExternalQualificationSignature(SIGN_REQ, SIG_B64)).toThrow(/signature verification failed/i);
    const prodCheck = verifyQualificationBundle(SIGNED_BUNDLE, { expectedHarnessScriptSha256: HARNESS_SHA, publicKeyPem: TEST_PUBLIC_KEY_PEM, trustedPublicKeyPem: TEST_PUBLIC_KEY_PEM });
    expect(prodCheck.valid).toBe(false);
    expect(prodCheck.errors.join('; ')).toMatch(/does not match the trusted operator key/);
    const { root } = createTempReleaseRepo();
    expect(() => loadAndVerifyQualificationBundle(root, undefined, { publicKeyPem: TEST_PUBLIC_KEY_PEM })).toThrow(/does not match the trusted operator key/);
    expect(testOnlyVerifier.verifyBundle(SIGNED_BUNDLE, { expectedHarnessScriptSha256: HARNESS_SHA })).toEqual({ valid: true, errors: [] });
    const loaded = testOnlyVerifier.loadAndVerifyBundle(root), loadedAtt = loaded.bundle.qualificationAttestation;
    expect(loaded.verification.valid).toBe(true);
    expect(loadedAtt.interactiveTerminalVerified).toBe(true);
    expect(loadedAtt.publicKeyPem).toBe(TEST_PUBLIC_KEY_PEM);
    expect(loadedAtt.attestationDigest).toMatch(/^[0-9a-f]{64}$/);
    const cwdBefore = process.cwd();
    for (const [rel, pfx] of [['package.json', undefined], [BUNDLE_REL, 'docs/qualification']] as const) {
      const r = readRegularNonSymlinkWorktreeFile(root, rel, pfx);
      expect(process.cwd()).toBe(cwdBefore); expect('resolvedPath' in r).toBe(false); expect(r.sha256).toBe(sha256Hex(r.bytes)); expect(r.bytes.length).toBeGreaterThan(0);
    }
    if (process.platform !== 'win32') {
      const qualDir = resolveSafeWorktreePath(root, 'docs/qualification'), movedDir = allocTmpPath('moved'), realChdir = process.chdir.bind(process);
      const spy = vi.spyOn(process, 'chdir').mockImplementation(((dir: string) => {
        realChdir(dir);
        if (dir === cwdBefore && fs.existsSync(qualDir) && !fs.existsSync(movedDir)) { fs.renameSync(qualDir, movedDir); fs.mkdirSync(qualDir, { recursive: true }); fs.writeFileSync(path.join(qualDir, BUNDLE_NAME), '{"decoy":true}\n', 'utf8'); }
      }) as typeof process.chdir);
      try { expect(() => readRegularNonSymlinkWorktreeFile(root, BUNDLE_REL, 'docs/qualification')).toThrow(/Ancestor directory path changed|Leaf file path changed/i); expect(process.cwd()).toBe(cwdBefore); }
      finally { spy.mockRestore(); fs.rmSync(qualDir, { recursive: true, force: true }); if (fs.existsSync(movedDir)) fs.renameSync(movedDir, qualDir); }
    }
    expect(() => readRegularNonSymlinkWorktreeFile(root, 'package.json', 'docs/qualification')).toThrow();
    expect(process.cwd()).toBe(cwdBefore);
    for (const badRel of ['package.json', '../package.json']) expect(() => testOnlyVerifier.loadAndVerifyBundle(root, badRel)).toThrow();
    const bundlePath = resolveSafeWorktreePath(root, BUNDLE_REL), tamperedSig = structuredClone(SIGNED_BUNDLE);
    tamperedSig.qualificationAttestation.signatureBase64 = 'A'.repeat(86) + '==';
    for (const [raw, re] of [[`${JSON.stringify(strippedSynth)}\n`, undefined], [`${JSON.stringify(tamperedSig)}\n`, /signature/i], ['{"a":1,"a":1}', undefined]] as const) {
      fs.writeFileSync(bundlePath, raw, 'utf8'); expect(() => testOnlyVerifier.loadAndVerifyBundle(root)).toThrow(re);
    }
  });
  it('rejects ..stage paths, symlinks, dangling symlinks, and extra manifest keys', async () => {
    const repo = createTempReleaseRepo(), dotStage = resolveSafeWorktreePath(repo.root, '..stage'), danglingRel = 'docs/qualification/dangling.json';
    expect(resolveSafeWorktreePath(repo.root, 'docs/qualification/absent.json', 'docs/qualification')).toBe(path.join(repo.root, 'docs/qualification/absent.json'));
    fs.symlinkSync('/outside', resolveSafeWorktreePath(repo.root, danglingRel));
    for (const fn of [() => resolveSafeWorktreePath(repo.root, danglingRel, 'docs/qualification'), () => readRegularNonSymlinkWorktreeFile(repo.root, danglingRel, 'docs/qualification')]) expect(fn).toThrow(/Symlink is not permitted/i);
    expect(() => assertExternalStagePathBoundarySync(dotStage, repo.root)).toThrow(/inside worktree/i);
    await expect(repo.pack({ stageDir: dotStage })).rejects.toThrow(/inside worktree/i);
    expect(fs.existsSync(dotStage)).toBe(false);
    const extTmp = fs.mkdtempSync(path.join(TMP_REAL, 'ms-f002-')), victimDir = path.join(extTmp, 'v-dir'), symlinkStage = path.join(extTmp, 'sym');
    tempDirs.push(extTmp); fs.mkdirSync(victimDir, { mode: 0o755 }); fs.symlinkSync(victimDir, symlinkStage);
    expect(() => assertExternalStagePathBoundarySync(symlinkStage, repo.root)).toThrow(/symlink/i);
    expect(() => assertPrivateExternalDirSync(symlinkStage, repo.root)).toThrow(/symlink/i);
    if (process.platform !== 'win32') expect(fs.lstatSync(victimDir).mode & 0o777).toBe(0o755);
    const victimFile = path.join(extTmp, 'v.txt'), stageToClean = path.join(extTmp, 'clean');
    fs.writeFileSync(victimFile, 'x', { mode: 0o444 }); fs.mkdirSync(stageToClean, { mode: 0o700 }); fs.symlinkSync(victimFile, path.join(stageToClean, 'lnk'));
    cleanStageDirSync(stageToClean);
    expect(fs.existsSync(stageToClean)).toBe(false); expect(fs.existsSync(victimFile)).toBe(true);
    if (process.platform !== 'win32') expect(fs.lstatSync(victimFile).mode & 0o777).toBe(0o444);
    const manifestDir = path.join(extTmp, 'm-stage'); fs.mkdirSync(manifestDir, { mode: 0o700 });
    expect((await repo.pack({ stageDir: manifestDir })).stageDir).toBe(fs.realpathSync.native(manifestDir));
    const validManifest = readStageManifestSync(manifestDir, repo.root);
    expect(Object.keys(validManifest).sort()).toEqual(['checksumFilename', 'digests', 'expectedTag', 'filename', 'githubRepo', 'headCommit', 'packageName', 'packageVersion', 'qualificationBundleSha256', 'schemaVersion']);
    expect(validManifest.githubRepo).toBe(CANONICAL_REPO);
    const manifestFile = path.join(manifestDir, 'release-stage-manifest.json');
    fs.chmodSync(manifestFile, 0o600); fs.writeFileSync(manifestFile, `${JSON.stringify({ ...validManifest, stageDir: '/tmp/evil' })}\n`, { mode: 0o444 });
    expect(() => readStageManifestSync(manifestDir, repo.root)).toThrow(/unexpected key "stageDir"/i);
  });
  it('packs outside worktree while stripping tokens and passing --ignore-scripts', async () => {
    const repo = createTempReleaseRepo(), state: MockExecState = {};
    const stripKeys = ['GH_TOKEN', 'GITHUB_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL'];
    const packed = await repo.pack({ stageDir: allocTmpPath(), execFileImpl: repo.makeExecMock(state), env: { ...repo.tagEnv, ...Object.fromEntries(stripKeys.map((k) => [k, 'https://sec.example'])) } });
    expect(state.packArgs).toContain('--ignore-scripts');
    for (const k of stripKeys) expect(state.packEnv?.[k]).toBeUndefined();
    expect(fs.existsSync(resolveSafeWorktreePath(repo.root, 'release-dist'))).toBe(false);
    expect(gitIn(repo.root, 'status', '--porcelain')).toBe('');
    expect(packed.digests).toEqual(repo.digests);
    expect(fs.readFileSync(packed.checksumPath, 'utf8')).toBe(repo.checksumLine);
  });
  it('binds npm stage publish to canonical registry and propagates .npmrc errors', async () => {
    expect(() => assertCanonicalNpmRegistryUrl('https://evil.example.com', 'test')).toThrow();
    for (const badOpts of [{ publishRegistry: 'https://npm.pkg.github.com' }, { publishConfig: { '@msn-control:registry': 'https://evil.example' } }, { npmrc: 'registry=https://evil.example.com/\n' }, { npmrc: '@msn-control:registry=https://evil.example\n' }]) {
      expect(() => createTempReleaseRepo(badOpts).verifyTag()).toThrow(/registry/i);
    }
    expect(() => createTempReleaseRepo({ publishConfig: { customField: 'x' } }).verifyTag()).toThrow(/Unsupported publishConfig key/i);
    const badRepo = createTempReleaseRepo(), npmrcPath = resolveSafeWorktreePath(badRepo.root, '.npmrc');
    fs.mkdirSync(npmrcPath); expect(() => badRepo.verifyTag()).toThrow(/\.npmrc/i); fs.rmdirSync(npmrcPath);
    fs.symlinkSync('missing', npmrcPath); expect(() => badRepo.verifyTag()).toThrow(/\.npmrc/i); fs.unlinkSync(npmrcPath);
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      fs.writeFileSync(npmrcPath, 'registry=https://registry.npmjs.org/\n', { mode: 0o000 });
      try { expect(() => badRepo.verifyTag()).toThrow(/EACCES|permission denied/i); } finally { fs.chmodSync(npmrcPath, 0o600); fs.unlinkSync(npmrcPath); }
    }
    const repo = createTempReleaseRepo(), state: MockExecState = {};
    expect((await repo.stageNpm({ execFileImpl: repo.makeExecMock(state) })).action).toBe('staged-publish');
    const pub = state.publishCall;
    expect(pub?.cwd).not.toBe(repo.root);
    expect(pub?.args).toEqual(expect.arrayContaining(['--registry', CANONICAL_NPM_REGISTRY, `--@msn-control:registry=${CANONICAL_NPM_REGISTRY}`, '--userconfig', '--globalconfig']));
    expect(pub?.env?.npm_config_registry).toBe(CANONICAL_NPM_REGISTRY);
    expect(pub?.env?.npm_config_userconfig).toBeTruthy();
    expect(pub?.env?.npm_config_globalconfig).toBeTruthy();
    expect(pub?.env?.npm_config_globalconfig).not.toBe(pub?.env?.npm_config_userconfig);
    repo.snapshot({}, (s: { snapshotDir: string; userNpmrcPath: string; globalNpmrcPath: string }) => {
      expect(s.userNpmrcPath).not.toBe(s.globalNpmrcPath);
      expect(runRealNpmCliSync(['config', 'get', 'registry', '--userconfig', s.userNpmrcPath, '--globalconfig', s.globalNpmrcPath], { cwd: s.snapshotDir, env: { ...createSanitizedTestGitEnv(), npm_config_userconfig: s.userNpmrcPath, npm_config_globalconfig: s.globalNpmrcPath } }).trim()).toBe(`${CANONICAL_NPM_REGISTRY}/`);
    });
  });
  it('strips GIT_* env, enforces worktree boundary, and validates origin', () => {
    const repo = createTempReleaseRepo(), otherGit = resolveSafeWorktreePath(createTempReleaseRepo().root, '.git');
    vi.stubEnv('GIT_DIR', otherGit); vi.stubEnv('GIT_WORK_TREE', TMP_REAL);
    try {
      const sanitized = createSanitizedReleaseGitEnv({ ...process.env, GIT_INDEX_FILE: '/tmp/i', GIT_OBJECT_DIRECTORY: '/tmp/o' });
      for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) expect(sanitized[k]).toBeUndefined();
      expect(sanitized.GIT_CONFIG_NOSYSTEM).toBe('1'); expect(sanitized.GIT_OPTIONAL_LOCKS).toBe('0');
      expect(repo.verifyTag({ env: { ...repo.tagEnv, GIT_DIR: otherGit, GIT_WORK_TREE: TMP_REAL } }).headCommit).toBe(repo.headCommit);
    } finally { vi.unstubAllEnvs(); }
    expect(() => repo.verifyTag({ realRoot: resolveSafeWorktreePath(repo.root, 'scripts') })).toThrow(/Git worktree boundary mismatch/i);
    const marker = resolveSafeWorktreePath(repo.root, '.git/commondir');
    fs.writeFileSync(marker, '..\n', 'utf8');
    try { expect(() => repo.verifyTag()).toThrow(/Git worktree boundary mismatch/i); } finally { fs.unlinkSync(marker); }
    const badExec = ((bin: string, args: string[], o?: any) => bin === 'git' && args[0] === 'rev-parse' && args[1] === '--git-common-dir' ? `${otherGit}\n` : repo.makeExecMock()(bin, args, o)) as typeof execFileSync;
    expect(() => repo.verifyTag({ execFileImpl: badExec })).toThrow(/Git worktree boundary mismatch/i);
    gitIn(repo.root, 'remote', 'set-url', 'origin', 'https://github.com/attacker/other.git');
    expect(() => repo.verifyTag()).toThrow(/Origin remote URL/i);
    gitIn(repo.root, 'remote', 'remove', 'origin');
    expect(() => repo.verifyTag()).toThrow();
  });
  it('binds GitHub release to canonical repo and verifies remote tag commit', () => {
    expect(parseCanonicalGitHubRepoSlug({ repository: { type: 'git', url: PKG_REPO_URL } })).toBe(CANONICAL_REPO);
    expect(parseCanonicalGitHubRepoSlug({ repository: 'git@github.com:voyager163/missionspec.git' }, { GITHUB_REPOSITORY: 'Voyager163/MissionSpec' })).toBe(CANONICAL_REPO);
    for (const [pkgObj, envObj, re] of [[{}, undefined, /repository/i], [{ repository: { url: 'https://gitlab.com/voyager163/missionspec.git' } }, undefined, /github\.com/i], [{ repository: PKG_REPO_URL }, { GITHUB_REPOSITORY: 'attacker/other' }, /GITHUB_REPOSITORY/]] as const) {
      expect(() => parseCanonicalGitHubRepoSlug(pkgObj, envObj)).toThrow(re);
    }
    const repo = createTempReleaseRepo(), badRemote: MockExecState = { ghExists: false, remoteTagCommitSha: 'f'.repeat(40) };
    expect(() => repo.verifyTag({ env: { ...repo.tagEnv, GITHUB_REPOSITORY: 'attacker/other' } })).toThrow(/GITHUB_REPOSITORY/);
    expect(() => repo.pubGh({ env: { ...repo.tagEnv, GH_TOKEN: 'tok', GH_REPO: 'attacker/hijack' }, execFileImpl: repo.makeExecMock(badRemote) })).toThrow(/GitHub tag voyager163\/missionspec@v0\.1\.0/);
    expect(badRemote.ghInvocations?.some((c) => c.args[0] === 'release' && c.args[1] === 'create')).toBe(false);
    const stripped = ['GH_REPO', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GITHUB_API_URL', 'GITHUB_SERVER_URL'];
    const createState: MockExecState = { ghExists: false, annotatedTagObjectSha: '1234567890abcdef1234567890abcdef12345678' };
    expect(repo.pubGh({ env: { ...repo.tagEnv, GITHUB_REPOSITORY: CANONICAL_REPO, GH_TOKEN: 'tok', ...Object.fromEntries(stripped.map((k) => [k, 'https://ghe.evil'])) }, execFileImpl: repo.makeExecMock(createState) })).toEqual({ action: 'created', tag: 'v0.1.0' });
    const relCalls = (createState.ghInvocations ?? []).filter((c) => c.args[0] === 'release');
    expect(relCalls.length).toBeGreaterThanOrEqual(5);
    for (const c of relCalls) { const i = c.args.indexOf('--repo'); expect(i).toBeGreaterThan(1); expect(c.args[i + 1]).toBe(CANONICAL_REPO); }
    for (const c of createState.ghInvocations ?? []) {
      expect(c.env?.GH_TOKEN).toBe('tok'); expect(c.env?.GH_HOST).toBe('github.com'); expect(c.env?.GH_CONFIG_DIR).toBeTruthy();
      for (const k of ['GITHUB_REPOSITORY', ...stripped]) expect(c.env?.[k]).toBeUndefined();
    }
  });
  it('atomically stages packed and downloaded artifacts on failure/retry (F-006)', async () => {
    const repo = createTempReleaseRepo(), stageDir = allocTmpPath('retry');
    let corrupt = true;
    const flakyExec = ((bin: string, args: string[], o?: any) => {
      if (bin === 'npm' && args[0] === 'pack') { fs.writeFileSync(path.join(args[args.indexOf('--pack-destination') + 1] ?? '', repo.filename), corrupt ? 'bad' : repo.tarballBytes); return JSON.stringify([{ filename: repo.filename }]); }
      return repo.makeExecMock()(bin, args, o);
    }) as typeof execFileSync;
    await expect(repo.pack({ stageDir, execFileImpl: flakyExec })).rejects.toThrow(/Qualification bundle mismatch/i);
    expect(fs.existsSync(stageDir)).toBe(false);
    corrupt = false;
    const retried = await repo.pack({ stageDir, execFileImpl: flakyExec });
    expect(retried.stageDir).toBe(fs.realpathSync.native(stageDir)); expect(fs.existsSync(retried.tarballPath)).toBe(true);
    const badDl = allocTmpPath('bad-dl'), dlTarget = allocTmpPath('dl-dst');
    fs.mkdirSync(badDl, { mode: 0o755 }); fs.copyFileSync(retried.tarballPath, path.join(badDl, repo.filename)); fs.symlinkSync(retried.checksumPath, path.join(badDl, 'zz-bad.sha256'));
    expect(() => prepareDownloadedStageDirSync(badDl, dlTarget, repo.root)).toThrow(/Symlink is not permitted/i);
    expect(() => prepareDownloadedStageDirSync(stageDir, dlTarget, repo.root, { CANDIDATE_COMMIT_SHA: 'f'.repeat(40) })).toThrow(/CANDIDATE_COMMIT_SHA/);
    expect(fs.existsSync(dlTarget)).toBe(false); expect(fs.existsSync(`${dlTarget}.lock`)).toBe(false);
    prepareDownloadedStageDirSync(stageDir, dlTarget, undefined, { RELEASE_WORKTREE_ROOT: repo.root, CANDIDATE_COMMIT_SHA: repo.headCommit, TRUSTED_PROTECTED_BASE_SHA: repo.headCommit });
    expect(readStageManifestSync(dlTarget, repo.root).filename).toBe(repo.filename);
  });
  it('rejects tag disagreements and invalid CLI arguments before external calls', async () => {
    const repo = createTempReleaseRepo(), stageDir = repo.makeStageDir(), state: MockExecState = { ghExists: true, ghCalls: 0 }, execFileImpl = repo.makeExecMock(state);
    expect(() => repo.pubGh({ expectedTag: 'v0.9.9', stageDir, execFileImpl })).toThrow(/expectedTag/);
    expect(() => repo.pubGh({ env: { INPUT_RELEASE_TAG: 'v0.2.0', GITHUB_SHA: repo.headCommit }, stageDir, execFileImpl })).toThrow(/Release tag/);
    expect(state.ghCalls).toBe(0);
    expect(repo.pubGh({ stageDir, execFileImpl })).toEqual({ action: 'verified-existing', tag: 'v0.1.0' });
    expect(state.ghCalls).toBeGreaterThan(0);
    expect(parseReleaseHelperArgs([])).toEqual({ step: undefined });
    for (const step of ['pack', 'stage-npm', 'publish-github']) expect(parseReleaseHelperArgs(['--step', step])).toEqual({ step });
    for (const a of [['--step'], ['--step', 'invalid'], ['--step', '--foo'], ['--step', 'pack', '--step', 'stage-npm']]) expect(() => parseReleaseHelperArgs(a)).toThrow(/--step/);
    expect(() => parseReleaseHelperArgs(['--unknown'])).toThrow(/Unknown CLI arguments/);
    let calls = 0;
    const countExec = (() => { calls += 1; return ''; }) as unknown as typeof execFileSync;
    for (const argv of [['--step'], ['--step', 'invalid'], ['--unknown']]) await expect(runReleaseWorkflow({ argv, execFileImpl: countExec })).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it('executes multi-step workflow and rebinds HTTP 200 existing publish (F-011)', async () => {
    const repo = createTempReleaseRepo(), dlDir = allocTmpPath('dl'), stageDir = allocTmpPath('steps'), execFileImpl = repo.makeExecMock({ ghExists: false });
    const runStep = (step: string, env: NodeJS.ProcessEnv, extra = {}) => runReleaseWorkflow({ worktreeRoot: repo.root, env, step, execFileImpl, ...extra });
    expect((await runStep('pack', { ...repo.tagEnv, RELEASE_STAGE_DIR: dlDir })).packed?.digests).toEqual(repo.digests);
    prepareDownloadedStageDirSync(dlDir, stageDir, repo.root);
    const env = { ...repo.tagEnv, RELEASE_STAGE_DIR: stageDir };
    expect((await runStep('stage-npm', env, { fetchImpl: fetch404 })).npmResult?.action).toBe('staged-publish');
    expect((await runStep('publish-github', env)).githubResult).toEqual({ action: 'created', tag: 'v0.1.0' });
    const body = JSON.stringify({ name: PKG_NAME, version: '0.1.0', dist: { shasum: repo.digests.sha1, integrity: repo.digests.integrity } });
    const unpinned = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0' };
    expect((await repo.stageNpm({ env: unpinned, stageDir, execFileImpl, fetchImpl: (async () => new Response(body, { status: 200 })) as typeof fetch })).action).toBe('verified-existing');
    const driftFetch = (async () => { commitWorktreeFile(repo.root, 'DRIFT.md', 'x\n', 'retag'); gitIn(repo.root, 'tag', '-f', 'v0.1.0'); return new Response(body, { status: 200 }); }) as typeof fetch;
    await expect(repo.stageNpm({ env: unpinned, stageDir, execFileImpl, fetchImpl: driftFetch })).rejects.toThrow(/drifted/i);
  });
  it('enforces worktree root, exact protected base/provenance SHA equality, bundle digest, redaction, and binary gitShowSha256 (F-008, F-012)', async () => {
    const wf = readRegularNonSymlinkWorktreeFile(canonicalTestRepoRoot, '.github/workflows/release.yml', '.github/workflows').bytes.toString('utf8');
    expect(wf).not.toMatch(/^\s*push\s*:/m); expect(wf).toMatch(/^\s*workflow_dispatch\s*:/m); expect(wf).not.toContain('--is-ancestor');
    expect(wf.match(/if:\s*github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/develop'/g)?.length).toBe(4);
    const resolveScript = /node -e '([\s\S]*?)'/.exec(wf)?.[1] ?? '';
    const repo = createTempReleaseRepo(), execFileImpl = repo.makeExecMock({ ghExists: false }), ghOut = path.join(allocTmpPath('ghout'), 'out.txt');
    fs.mkdirSync(path.dirname(ghOut), { mode: 0o700 }); fs.writeFileSync(ghOut, '', 'utf8');
    await expect(runReleaseWorkflow({ env: { RELEASE_WORKTREE_ROOT: '   ' }, step: 'pack', execFileImpl })).rejects.toThrow(/Invalid RELEASE_WORKTREE_ROOT/);
    execFileSync(process.execPath, ['-e', resolveScript], { cwd: repo.root, env: { ...createSanitizedTestGitEnv(), INPUT_RELEASE_TAG: 'v0.1.0', DEVELOP_SHA: repo.headCommit, GITHUB_OUTPUT: ghOut } });
    expect(fs.readFileSync(ghOut, 'utf8')).toBe(`release_tag=v0.1.0\ncandidate_sha=${repo.headCommit}\ntrusted_workflow_sha=${repo.headCommit}\n`);
    const exactEnv = { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', GITHUB_SHA: repo.headCommit, INPUT_RELEASE_TAG: 'v0.1.0', CANDIDATE_COMMIT_SHA: repo.headCommit, TRUSTED_PROTECTED_BASE_SHA: repo.headCommit, RELEASE_STAGE_DIR: allocTmpPath() };
    const run = (step: string, extra = {}) => runReleaseWorkflow({ worktreeRoot: repo.root, env: exactEnv, step, execFileImpl, ...extra });
    expect(repo.verifyTag({ env: exactEnv, execFileImpl }).headCommit).toBe(repo.headCommit);
    expect((await run('pack')).packed?.digests).toEqual(repo.digests);
    expect((await run('stage-npm', { fetchImpl: fetch404 })).npmResult?.action).toBe('staged-publish');
    expect((await run('publish-github')).githubResult).toEqual({ action: 'created', tag: 'v0.1.0' });
    const tipSha = commitWorktreeFile(repo.root, 'POST.md', '# ahead\n', 'advance');
    expect(() => execFileSync(process.execPath, ['-e', resolveScript], { cwd: repo.root, env: { ...createSanitizedTestGitEnv(), INPUT_RELEASE_TAG: 'v0.1.0', DEVELOP_SHA: tipSha, GITHUB_OUTPUT: ghOut }, stdio: 'pipe' })).toThrow(/develop has advanced past the release tag/i);
    gitIn(repo.root, 'checkout', '--orphan', 'unreviewed');
    const orphanSha = commitWorktreeFile(repo.root, 'U.txt', 'x\n', 'orphan');
    gitIn(repo.root, 'checkout', '--force', '--detach', repo.headCommit);
    for (const [ov, re] of [
      [{ CANDIDATE_COMMIT_SHA: '' }, /Invalid CANDIDATE_COMMIT_SHA/],
      [{ TRUSTED_PROTECTED_BASE_SHA: 'bad' }, /Invalid TRUSTED_PROTECTED_BASE_SHA/],
      [{ GITHUB_SHA: 'bad' }, /Invalid GITHUB_SHA/],
      [{ CANDIDATE_COMMIT_SHA: tipSha }, /CANDIDATE_COMMIT_SHA/],
      [{ GITHUB_SHA: tipSha }, /GITHUB_SHA/],
      [{ TRUSTED_PROTECTED_BASE_SHA: tipSha }, /TRUSTED_PROTECTED_BASE_SHA/],
      [{ TRUSTED_PROTECTED_BASE_SHA: orphanSha }, /TRUSTED_PROTECTED_BASE_SHA/],
    ] as const) {
      expect(() => repo.verifyTag({ env: { ...exactEnv, ...ov }, execFileImpl })).toThrow(re);
      await expect(repo.stageNpm({ env: { ...exactEnv, ...ov }, execFileImpl })).rejects.toThrow(re);
    }
    const missingStage = repo.makeStageDir();
    fs.chmodSync(path.join(missingStage, BUNDLE_NAME), 0o600); fs.unlinkSync(path.join(missingStage, BUNDLE_NAME));
    expect(() => repo.snapshot({ stageDir: missingStage }, () => 'ok')).toThrow(/ENOENT|v1-qualification-bundle\.json/i);
    await expect(repo.stageNpm({ stageDir: missingStage, execFileImpl })).rejects.toThrow(/ENOENT|v1-qualification-bundle\.json/i);
    const mutatedStage = repo.makeStageDir(), bundleFile = path.join(mutatedStage, BUNDLE_NAME);
    fs.chmodSync(bundleFile, 0o600); fs.writeFileSync(bundleFile, `${fs.readFileSync(bundleFile, 'utf8')}\n`, { mode: 0o444 });
    expect(() => repo.snapshot({ stageDir: mutatedStage }, () => 'ok')).toThrow(/Staged qualification bundle digest mismatch/i);
    expect(() => repo.pubGh({ stageDir: mutatedStage, execFileImpl })).toThrow(/Staged qualification bundle digest mismatch/i);
    const msgOf = (fn: () => unknown) => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } };
    for (const t of [msgOf(() => normalizeRegistryUrl('https://u:SUPER_SECRET_888@evil.example/', 'publishConfig.registry')), msgOf(() => createTempReleaseRepo({ publishRegistry: 'https://u:SUPER_SECRET_888@evil.example/' }).verifyTag())]) {
      expect(t).toMatch(/Invalid or non-canonical npm registry configured in publishConfig\.registry/); expect(t).not.toContain('SUPER_SECRET');
    }
    const npmrcErr = msgOf(() => createTempReleaseRepo({ npmrc: '//registry.npmjs.org/:_authToken=npm_SUPER_SECRET_999\n' }).verifyTag());
    expect(npmrcErr).toMatch(/Disallowed registry or auth setting in \.npmrc at line 1/); expect(npmrcErr).not.toContain('SUPER_SECRET');
    const rawBin = Buffer.from([0xff, 0xfe, 0xfd]), replBin = Buffer.from('\ufffd\ufffd\ufffd', 'utf8');
    expect(gitShowSha256((() => rawBin) as unknown as typeof execFileSync, repo.root, ['show', 'HEAD:bin'])).toBe(sha256Hex(rawBin));
    expect(gitShowSha256((() => rawBin) as unknown as typeof execFileSync, repo.root, ['show', 'HEAD:bin'])).not.toBe(sha256Hex(replBin));
  });
  it('validates tar entries, PAX headers, EOF trailers, and packed publishConfig/repository/bin (F-002, F-003, F-009)', async () => {
    expect(extractTarballPackageManifestSync(BASE_TGZ)).toEqual(BASE_PKG);
    const good = `${JSON.stringify(BASE_PKG)}\n`, evil = '{"name":"@evil/pkg","version":"0.1.0"}\n';
    const pkgE: TarSpec = { name: 'package/package.json', content: good }, pax = (name: string, content: string, typeflag = 'x'): TarSpec => ({ name, content, typeflag });
    expect(extractTarballPackageManifestSync(buildUstarTarballBytes([{ name: 'package/', content: '', typeflag: '5' }, pax('PaxHeader/p', formatPaxRecord('path', 'package/package.json') + formatPaxRecord('mtime', '1')), { name: 'package/s.json', content: good }]))).toEqual(BASE_PKG);
    expect(() => extractTarballPackageManifestSync(Buffer.from('bad', 'utf8'))).toThrow(/gzip/i);
    const rawNoEof = zlib.gunzipSync(BASE_TGZ).subarray(0, -1024), nonZeroTail = Buffer.alloc(512, 0); nonZeroTail[7] = 1;
    expect(() => extractTarballPackageManifestSync(zlib.gzipSync(rawNoEof))).toThrow(/Invalid tar trailer/i);
    for (const tail of [Buffer.alloc(512, 0), Buffer.concat([Buffer.alloc(1024, 0), nonZeroTail])]) {
      expect(() => extractTarballPackageManifestSync(zlib.gzipSync(Buffer.concat([rawNoEof, tail])))).toThrow(/Invalid tar EOF block/i);
    }
    const expectBad = (entries: TarSpec[], re?: RegExp) => expect(() => extractTarballPackageManifestSync(buildUstarTarballBytes(entries))).toThrow(re);
    expectBad([{ name: 'package/README.md', content: 'x' }], /Missing package\/package\.json/i);
    for (const dup of [[pkgE, { name: 'package/package.json', content: evil }], [pkgE, { name: 'package/PACKAGE.JSON', content: evil }], [{ name: 'package/Readme.md', content: 'a' }, { name: 'package/readme.md', content: 'b' }, pkgE]]) expectBad(dup, /Duplicate .* entry in tarball/i);
    expectBad([{ name: 'package/package.json', content: '', typeflag: '2' }], /typeflag/i);
    for (const [k, v] of [['linkpath', 'package/evil'], ['size', '10']] as const) expectBad([pax('PaxHeader/k', formatPaxRecord(k, v)), pkgE], /Unsupported PAX key/i);
    for (const entries of [
      [{ name: 'package/./package.json', content: evil }, pkgE], [pkgE, { name: 'package/./package.json', content: evil }],
      [{ name: 'package/../package/package.json', content: evil }], [{ name: 'package//package.json', content: good }],
      [{ name: 'package//', content: '', typeflag: '5' }], [{ name: 'other/package.json', content: good }],
      [pax('PaxHeader/g', formatPaxRecord('mtime', '1'), 'g')], [pax('PaxHeader/l', '99 path=package/package.json\n'), pkgE],
      [{ name: 'package/c', content: 'f' }, { name: 'package/c/n.js', content: 'x' }, pkgE], [{ name: 'package/c/n.js', content: 'x' }, { name: 'package/c', content: 'f' }, pkgE],
    ]) expectBad(entries);
    const badBundleRepo = createTempReleaseRepo({ bundleOverride: signTestBundlePayload({ packageName: '@evil/hijack' }) });
    await expect(badBundleRepo.pack()).rejects.toThrow(/Qualification bundle mismatch/i);
    await expect(badBundleRepo.stageNpm()).rejects.toThrow(/Qualification bundle mismatch/i);
    for (const ov of [{ name: '@evil/hijack' }, { publishConfig: { tag: 'next' } }, { bin: { missionspec: 'bin/evil.js' } }, { private: true }]) {
      const badTar = buildUstarTarballBytes([{ name: 'package/package.json', content: `${JSON.stringify({ ...BASE_PKG, ...ov })}\n` }]);
      const badRepo = createTempReleaseRepo({ tarballBytes: badTar, bundleOverride: signTestBundlePayload({ packageTarballSha256: sha256Hex(badTar) }) });
      await expect(badRepo.pack()).rejects.toThrow(/Tarball package\/package\.json mismatch/i);
      await expect(badRepo.stageNpm()).rejects.toThrow(/Tarball package\/package\.json mismatch/i);
    }
    const validRepo = createTempReleaseRepo(), validStage = validRepo.makeStageDir();
    let fetches = 0;
    const countFetch = (async () => { fetches += 1; return new Response('Not Found', { status: 404 }); }) as typeof fetch;
    await expect(validRepo.stageNpm({ packageName: '@evil/other', stageDir: validStage, fetchImpl: countFetch })).rejects.toThrow(/Explicit packageName/);
    await expect(validRepo.stageNpm({ packageVersion: '9.9.9', stageDir: validStage, fetchImpl: countFetch })).rejects.toThrow(/expectedTag|packageVersion/);
    expect(fetches).toBe(0);
    expect((await validRepo.stageNpm({ stageDir: validStage })).registryUrl).toBe(`${CANONICAL_NPM_REGISTRY}/${encodeURIComponent(PKG_NAME)}/0.1.0`);
  });
  it('preserves caller non-empty dirs, runs children outside lock, and serializes dead-PID lock reclamation via .reclaim (F-004, F-005, F-007)', async () => {
    const repo = createTempReleaseRepo(), otherDir = allocTmpPath('f004'), contendedRe = /Concurrent release staging lock is already held/;
    fs.mkdirSync(otherDir, { mode: 0o700 }); fs.writeFileSync(path.join(otherDir, 'other.tgz'), 'keep-tgz', 'utf8');
    await expect(repo.pack({ stageDir: otherDir })).rejects.toThrow(/must be absent or empty/i);
    expect(fs.readFileSync(path.join(otherDir, 'other.tgz'), 'utf8')).toBe('keep-tgz');
    const deadPid = Number.parseInt(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).trim(), 10);
    const deadPayload = `${JSON.stringify({ pid: deadPid, createdAt: Date.now() - 5000 })}\n`, livePayload = `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`;
    const staleDir = allocTmpPath('f005'), baseExec = repo.makeExecMock();
    fs.writeFileSync(`${staleDir}.lock`, deadPayload, { mode: 0o600 });
    let lockedInChild = false;
    const checkExec = ((bin: string, args: string[], o?: any) => {
      if ((bin === 'npm' || bin === 'git') && fs.existsSync(`${staleDir}.lock`) && JSON.parse(fs.readFileSync(`${staleDir}.lock`, 'utf8')).pid === process.pid) lockedInChild = true;
      return baseExec(bin, args, o);
    }) as typeof execFileSync;
    const reclaimed = await repo.pack({ stageDir: staleDir, execFileImpl: checkExec });
    expect(lockedInChild).toBe(false); expect(reclaimed.stageDir).toBe(fs.realpathSync.native(staleDir));
    expect(fs.existsSync(`${staleDir}.lock`)).toBe(false); expect(fs.existsSync(`${staleDir}.lock.reclaim`)).toBe(false);
    await expect(repo.pack({ stageDir: staleDir, execFileImpl: baseExec })).rejects.toThrow(/must be absent or empty/i);
    const withSeededLock = async (raw: string, fn: (dir: string, lockPath: string) => Promise<void> | void) => {
      const dir = allocTmpPath('lock'), lockPath = `${dir}.lock`;
      fs.writeFileSync(lockPath, raw, { mode: 0o600 });
      try { await fn(dir, lockPath); } finally { fs.rmSync(`${lockPath}.reclaim`, { recursive: true, force: true }); fs.rmSync(lockPath, { force: true }); }
    };
    for (const raw of ['', '{"pid":', 'locked\n', livePayload]) {
      await withSeededLock(raw, async (dir, lp) => {
        await expect(repo.pack({ stageDir: dir, execFileImpl: baseExec })).rejects.toThrow(contendedRe);
        expect(fs.readFileSync(lp, 'utf8')).toBe(raw); expect(fs.existsSync(`${lp}.reclaim`)).toBe(false);
      });
    }
    await withSeededLock(deadPayload, (dir, lp) => {
      fs.mkdirSync(`${lp}.reclaim`, { mode: 0o700 });
      expect(() => acquireShortStageCommitLockSync(dir, repo.root)).toThrow(contendedRe);
      expect(fs.readFileSync(lp, 'utf8')).toBe(deadPayload);
    });
    await withSeededLock(deadPayload, (dir, lp) => {
      let sawReclaimDir = false;
      const releaseA = acquireShortStageCommitLockSync(dir, repo.root, {
        onStaleLockObserved: ({ reclaimDir }: { reclaimDir: string }) => {
          sawReclaimDir = fs.lstatSync(reclaimDir).isDirectory();
          expect(() => acquireShortStageCommitLockSync(dir, repo.root)).toThrow(contendedRe);
        },
      });
      try {
        expect(sawReclaimDir).toBe(true); expect(fs.existsSync(`${lp}.reclaim`)).toBe(false);
        const heldText = fs.readFileSync(lp, 'utf8');
        expect(JSON.parse(heldText).pid).toBe(process.pid);
        expect(() => acquireShortStageCommitLockSync(dir, repo.root)).toThrow(contendedRe);
        expect(fs.readFileSync(lp, 'utf8')).toBe(heldText);
      } finally { releaseA(); }
      expect(fs.existsSync(lp)).toBe(false);
    });
    await withSeededLock(deadPayload, (dir, lp) => {
      expect(() => acquireShortStageCommitLockSync(dir, repo.root, { onStaleLockObserved: () => { fs.unlinkSync(lp); fs.writeFileSync(lp, livePayload, { mode: 0o600 }); } })).toThrow(contendedRe);
      expect(fs.readFileSync(lp, 'utf8')).toBe(livePayload); expect(fs.existsSync(`${lp}.reclaim`)).toBe(false);
    });
  });
});
