import { execFileSync as execSync } from 'node:child_process'; import * as crypto from 'node:crypto'; import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path'; import { fileURLToPath } from 'node:url'; import * as zlib from 'node:zlib'; import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- .mjs script
const prodVerify = (await import('../../scripts/verify-qualification-bundle.mjs')) as Record<string, any>;
const { REQUIRED_CLIENTS, TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, canonicalizeJcs, createSyntheticQualificationBundle: mkSynthBundle, createTestOnlyQualificationBundleVerifier: mkTestVerifier, createUnsignedQualificationSigningRequest: mkSignReq, incorporateExternalQualificationSignature: incorpExtSig, readRegularNonSymlinkWorktreeFile: readWtFile, resolveSafeWorktreePath: wt, verifyQualificationBundle: verifyProdBundle } = prodVerify;
const testKeys = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }), TEST_PUB_PEM = testKeys.publicKey, testVer = mkTestVerifier(TEST_PUB_PEM);
vi.resetModules(); vi.doMock('../../scripts/verify-qualification-bundle.mjs', () => ({ ...prodVerify, verifyQualificationBundle: testVer.verifyBundle, loadAndVerifyQualificationBundle: testVer.loadAndVerifyBundle }));
// @ts-expect-error -- .mjs script
const rh = (await import('../../scripts/release-helper.mjs')) as Record<string, any>;
const { CANONICAL_NPM_REGISTRY: REG, acquireShortStageCommitLockSync: lockStageSync, assertExternalStagePathBoundarySync: checkBoundarySync, assertPrivateExternalDirSync: checkPrivDirSync, cleanStageDirSync, createSanitizedReleaseGitEnv, extractTarballPackageManifestSync: extractManifestSync, parseCanonicalGitHubRepoSlug, parseReleaseHelperArgs, prepareDownloadedStageDirSync: prepDlStageSync, readStageManifestSync, runReleaseWorkflow } = rh;
type ExecFn = typeof execSync; type Opts = Record<string, unknown>; type TarSpec = { name: string; content: string | Buffer; typeflag?: string; prefix?: string };
const { writeFileSync: wFile, readFileSync: rFile, mkdirSync: mkDir, existsSync: exists, rmSync: rmDir, chmodSync: chmod, symlinkSync: symlink, lstatSync: lstat, unlinkSync: unlink, rmdirSync: rmdir, renameSync: rename } = fs;
const rp = fs.realpathSync.native, pj = path.join, jstr = JSON.stringify, clone = structuredClone, IS_POSIX = process.platform !== 'win32', rText = (p: string) => rFile(p, 'utf8'), toEnv = (ks: string[], v: string) => Object.fromEntries(ks.map((k) => [k, v]));
const M700 = { mode: 0o700 }, M600 = { mode: 0o600 }, M444 = { mode: 0o444 }, REC = { recursive: true }, RM_RF = { recursive: true, force: true } as const;
const K_CAND = 'CANDIDATE_COMMIT_SHA', K_BASE = 'TRUSTED_PROTECTED_BASE_SHA', K_SHA = 'GITHUB_SHA', K_REPO = 'GITHUB_REPOSITORY';
const throws = (fn: () => unknown, re?: RegExp) => expect(fn).toThrow(re), rejects = (p: Promise<unknown>, re?: RegExp) => expect(p).rejects.toThrow(re), expectCwd = (c: string) => expect(process.cwd()).toBe(c);
const mockFetch = (body: string, status = 200) => (async () => new Response(body, { status })) as typeof fetch;
function buildTgz(entries: TarSpec[]): Buffer {
 const blocks: Buffer[] = [];
 for (const e of entries) {
  const data = typeof e.content === 'string' ? Buffer.from(e.content) : e.content, hdr = Buffer.alloc(512, 0);
  hdr.write(e.name, 0, 100); hdr.write('0000644\x000000000\x000000000\x00', 100, 24, 'ascii'); hdr.write(`${data.length.toString(8).padStart(11, '0')}\x0000000000000\x00`, 124, 24, 'ascii');
  hdr.fill(0x20, 148, 156); hdr.write(e.typeflag ?? '0', 156, 1, 'ascii'); hdr.write('ustar\x0000', 257, 8, 'ascii'); if (e.prefix) hdr.write(e.prefix, 345, 155);
  let sum = 0; for (const b of hdr) sum += b; hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii'); blocks.push(hdr, data, Buffer.alloc((512 - (data.length % 512)) % 512, 0));
 }
 blocks.push(Buffer.alloc(1024, 0)); return zlib.gzipSync(Buffer.concat(blocks));
}
const paxRec = (k: string, v: string) => { const sfx = ` ${k}=${v}\n`, n = Buffer.byteLength(sfx); let len = n + String(n).length; while (String(len).length + n !== len) len = String(len).length + n; return `${len}${sfx}`; };
const sha256Hex = (v: string | Buffer) => crypto.hash('sha256', v, 'hex');
const PKG_NAME = '@msn-control/missionspec', QUAL_DIR = 'docs/qualification', BUNDLE_NAME = 'v1-qualification-bundle.json', BUNDLE_REL = `${QUAL_DIR}/${BUNDLE_NAME}`;
const CANONICAL_REPO = 'voyager163/missionspec', ORIGIN_URL = `https://github.com/${CANONICAL_REPO}.git`, PKG_REPO_URL = `git+${ORIGIN_URL}`;
const PKG_TAR_PATH = 'package/package.json', TGZ_NAME = 'msn-control-missionspec-0.1.0.tgz', BASE_PKG = { name: PKG_NAME, version: '0.1.0', repository: { type: 'git', url: PKG_REPO_URL } };
const HARNESS_SRC = '// stub\n', HARNESS_SHA = sha256Hex(HARNESS_SRC), BASE_TGZ = buildTgz([{ name: PKG_TAR_PATH, content: `${jstr(BASE_PKG)}\n` }]), BASE_TGZ_SHA = sha256Hex(BASE_TGZ);
const TMP_REAL = rp(os.tmpdir()), fetch404 = mockFetch('Not Found', 404), testGitEnv = (): NodeJS.ProcessEnv => createSanitizedReleaseGitEnv();
const gitIn = (cwd: string, ...args: string[]) => execSync('git', args, { cwd, env: testGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const testRepoRoot = rp(gitIn(path.dirname(fileURLToPath(import.meta.url)), 'rev-parse', '--show-toplevel'));
const NPM_CLI_JS = (() => {
 for (const d of [path.dirname(process.execPath), ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)]) {
  const cs = [pj(d, 'node_modules/npm/bin/npm-cli.js'), path.resolve(d, '../lib/node_modules/npm/bin/npm-cli.js')];
  try { const r = fs.realpathSync(pj(d, 'npm')); cs.push(r.endsWith('npm-cli.js') ? r : pj(path.dirname(r), 'npm-cli.js')); } catch { /* ignore */ }
  for (const c of cs) if (exists(c) && fs.statSync(c).isFile()) return c;
 }
 throw new Error('No npm-cli.js');
})();
const runNpmCli = (args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => execSync(process.execPath, [NPM_CLI_JS, ...args], { ...opts, encoding: 'utf8', shell: false });
const commitFile = (cwd: string, relFile: string, content: string, msg: string) => (wFile(wt(cwd, relFile), content), gitIn(cwd, 'add', relFile), gitIn(cwd, 'commit', '-m', msg), gitIn(cwd, 'rev-parse', 'HEAD'));
function buildUnsignedPayload(ov: Opts = {}) {
 const base = clone(mkSynthBundle()) as Record<string, any>, rev = sha256Hex('rev-1'), notes = sha256Hex('notes-1');
 delete base.isSyntheticSelfTest; delete base.qualificationAttestation; Object.assign(base, { packageTarballSha256: BASE_TGZ_SHA, nodeVersion: 'v22.0.0', os: 'darwin-arm64' }, ov);
 for (const cid of REQUIRED_CLIENTS as string[]) { base.journeys.e2e1RepeatInit[cid].revision = rev; Object.assign(base.journeys.e2e2ExistingRepo[cid], { revision: rev, countNotesBaselineHash: notes, countNotesFinalHash: notes }); }
 Object.assign(base.reapprovalAndArchiveRecovery, { initialRevision: sha256Hex('init-1'), reapprovedRevision: sha256Hex('reapp-1') }); return base;
}
const signReqSig = (req: any) => crypto.sign(null, Buffer.from(canonicalizeJcs(req.qualificationAttestation)), testKeys.privateKey).toString('base64');
const UNSIGNED_PAYLOAD = buildUnsignedPayload(), SIGN_REQ = mkSignReq(UNSIGNED_PAYLOAD, { harnessScriptSha256: HARNESS_SHA }), SIG_B64 = signReqSig(SIGN_REQ), SIGNED_BUNDLE = testVer.incorporateSignature(SIGN_REQ, SIG_B64, { expectedHarnessScriptSha256: HARNESS_SHA });
const signBundle = (ov: Opts = {}) => { const r = mkSignReq(buildUnsignedPayload(ov), { harnessScriptSha256: HARNESS_SHA }); return testVer.incorporateSignature(r, signReqSig(r), { expectedHarnessScriptSha256: HARNESS_SHA }); };
type MockCall = { args: string[]; cwd?: string; env?: Record<string, string | undefined> };
type MockState = { ghExists?: boolean; ghCalls?: number; ghInvocations?: MockCall[]; remoteTagCommitSha?: string; annotatedTagObjectSha?: string; packArgs?: string[]; packEnv?: Record<string, string | undefined>; publishCall?: MockCall };
const tempDirs: string[] = [], allocTmp = (pfx = 'ms') => { const d = pj(TMP_REAL, `${pfx}-${crypto.randomUUID()}`); tempDirs.push(d); return d; }, mkTmpDir = (pfx = 'ms', mode = 0o700) => { const d = allocTmp(pfx); mkDir(d, { recursive: true, mode }); return d; };
afterEach(() => { for (const dir of tempDirs.splice(0)) { try { cleanStageDirSync(dir); } catch { try { rmDir(dir, RM_RF); } catch { /* ignore */ } } } });
function mkRepo(opts?: Record<string, any>) {
 const rawDir = fs.mkdtempSync(pj(os.tmpdir(), 'ms-rel-')); tempDirs.push(rawDir);
 const realRoot = rp(rawDir), pkg: Opts = { name: PKG_NAME, version: '0.1.0', repository: opts && 'repository' in opts ? opts.repository : { type: 'git', url: PKG_REPO_URL } };
 if (opts && 'bin' in opts) pkg.bin = opts.bin;
 if (opts?.publishConfig) pkg.publishConfig = opts.publishConfig; else if (opts?.publishRegistry) pkg.publishConfig = { registry: opts.publishRegistry };
 const tgz = Buffer.from(opts?.tarballBytes ?? BASE_TGZ), digests = rh.computeArtifactDigests(tgz), csLine = rh.formatSha256ChecksumLine(digests.sha256, TGZ_NAME);
 for (const d of ['scripts', QUAL_DIR]) mkDir(wt(realRoot, d), REC);
 wFile(wt(realRoot, 'scripts/run-qualification.mjs'), HARNESS_SRC); wFile(wt(realRoot, 'package.json'), `${jstr(pkg)}\n`); if (opts?.npmrc) wFile(wt(realRoot, '.npmrc'), opts.npmrc);
 const bundlePath = wt(realRoot, BUNDLE_REL); wFile(bundlePath, `${jstr(opts?.bundleOverride ?? SIGNED_BUNDLE)}\n`);
 gitIn(realRoot, 'init'); mkDir(wt(realRoot, '.git/empty-hooks'), REC);
 fs.appendFileSync(wt(realRoot, '.git/config'), '\n[core]\n\thooksPath = .git/empty-hooks\n[commit]\n\tgpgsign = false\n[user]\n\temail = t@e.co\n\tname = T\n');
 for (const a of [['add', '.'], ['commit', '-m', 'v0.1.0'], ['tag', 'v0.1.0'], ['remote', 'add', 'origin', opts?.originUrl ?? ORIGIN_URL]]) gitIn(realRoot, ...a);
 const head = gitIn(realRoot, 'rev-parse', 'HEAD'), tagEnv = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0', [K_SHA]: head };
 const makeStageDir = () => { const sd = fs.mkdtempSync(pj(TMP_REAL, 'ms-stage-')); chmod(sd, 0o700); tempDirs.push(sd); for (const [n, c] of [[TGZ_NAME, tgz], [`${TGZ_NAME}.sha256`, csLine], [BUNDLE_NAME, rFile(bundlePath)]] as const) wFile(pj(sd, n), c, M444); return sd; };
 const makeExecMock = (st: MockState = {}): ExecFn => ((bin: string, args: string[], o?: any) => {
  const after = (f: string) => args[args.indexOf(f) + 1] ?? '';
  if (bin === 'npm' && args[0] === 'pack') { st.packArgs = args; st.packEnv = o?.env; wFile(pj(after('--pack-destination'), TGZ_NAME), tgz); return jstr([{ filename: TGZ_NAME }]); }
  if (bin === 'npm' && args[0] === 'stage') { st.publishCall = { args, cwd: o?.cwd, env: o?.env }; return ''; }
  if (bin === 'gh') {
   st.ghCalls = (st.ghCalls ?? 0) + 1; (st.ghInvocations ??= []).push({ args: [...args], cwd: o?.cwd, env: o?.env ? { ...o.env } : undefined });
   if (args[0] === 'api') {
    const ep = args[1] ?? '', sha = st.remoteTagCommitSha ?? head, ao = st.annotatedTagObjectSha;
    if (ep === `repos/${CANONICAL_REPO}/git/ref/tags/v0.1.0`) return jstr({ ref: 'refs/tags/v0.1.0', object: ao ? { type: 'tag', sha: ao } : { type: 'commit', sha } });
    if (ao && ep === `repos/${CANONICAL_REPO}/git/tags/${ao}`) return jstr({ sha: ao, object: { type: 'commit', sha } });
    throw new Error(`Unexpected gh api: ${ep}`);
   }
   if (args[1] === 'view' && st.ghExists === false) throw new Error('release not found');
   if (args[1] === 'create') { st.ghExists = true; return ''; }
   if (args[1] === 'view') return jstr({ assets: [TGZ_NAME, `${TGZ_NAME}.sha256`, BUNDLE_NAME].map((name) => ({ name })) });
   if (args[1] === 'download') { const p = after('--pattern'); wFile(pj(after('--dir'), p), p === TGZ_NAME ? tgz : p === `${TGZ_NAME}.sha256` ? csLine : rFile(bundlePath)); }
   return '';
  }
  const cwd = o?.cwd ?? realRoot, env = (o?.env ?? testGitEnv()) as NodeJS.ProcessEnv, exec = (b: string, a: string[]) => execSync(b, a, { cwd, env, ...(o?.encoding ? { encoding: o.encoding } : {}) });
  if (bin === 'git' && args[0] === 'ls-remote' && args[2] === 'origin') {
   const origin = execSync('git', ['remote', 'get-url', 'origin'], { cwd, env, encoding: 'utf8' }).trim();
   if ([ORIGIN_URL, ORIGIN_URL.slice(0, -4), `git@github.com:${CANONICAL_REPO}.git`].includes(origin)) { const r = [...args]; r[2] = realRoot; return exec('git', r); }
  }
  return exec(bin, args);
 }) as ExecFn;
 const base = { realRoot, env: tagEnv }, stageOpts = () => ({ ...base, stageDir: makeStageDir(), filename: TGZ_NAME, digests, execFileImpl: makeExecMock() });
 const pack = (x: Opts = {}) => rh.packAndStageReleaseArtifacts({ ...base, packageVersion: '0.1.0', execFileImpl: makeExecMock(), ...x }), stageNpm = (x: Opts = {}) => rh.stagePublishNpmPackage({ ...stageOpts(), packageName: PKG_NAME, packageVersion: '0.1.0', fetchImpl: fetch404, ...x }), pubGh = (x: Opts = {}) => rh.publishGitHubRelease({ ...stageOpts(), expectedTag: 'v0.1.0', ...x }), verifyTag = (x: Opts = {}) => rh.verifyReleaseTagAndCommit({ ...base, execFileImpl: makeExecMock(), ...x }), snapshot = <T>(x: Opts, cb: (s: any) => T) => rh.withImmutablePublicationSnapshot({ realRoot, stageDir: makeStageDir(), filename: TGZ_NAME, packageVersion: '0.1.0', digests, ...x }, cb);
 return { root: realRoot, tarballBytes: tgz, digests, filename: TGZ_NAME, checksumLine: csLine, headCommit: head, tagEnv, makeStageDir, makeExecMock, pack, stageNpm, pubGh, verifyTag, snapshot };
}
describe('verify-qualification-bundle & release-helper', () => {
 it('enforces operator Ed25519 signature and isolates test verifier', () => {
  expect(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM).toBe('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEApQPuHOpTC7ALl6DlODTJMHhCjEC4saBdul12xWkrKYA=\n-----END PUBLIC KEY-----\n');
  for (const k of ['', TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM.trim()]) throws(() => mkTestVerifier(k), /production operator trust anchor/);
  const synth = mkSynthBundle(), stripped = clone(synth); delete stripped.isSyntheticSelfTest;
  expect(synth.isSyntheticSelfTest).toBe(true); expect(verifyProdBundle(synth, { allowSynthetic: true }).valid).toBe(true);
  for (const [b, o] of [[synth, undefined], [synth, { allowSynthetic: false }], [synth, { requireProductionAttestation: true }], [stripped, undefined], [stripped, { requireProductionAttestation: true }]] as const) expect(verifyProdBundle(b, o).valid).toBe(false);
  for (const k of ['computeQualificationAttestation', 'signQualificationBundle']) expect(prodVerify[k]).toBeUndefined();
  expect(prodVerify.verifyQualificationPayload(clone(UNSIGNED_PAYLOAD))).toEqual({ valid: true, errors: [], payloadSha256: SIGN_REQ.qualificationAttestation.payloadSha256 });
  expect(SIGN_REQ.qualificationAttestation.signatureBase64).toBeUndefined(); throws(() => incorpExtSig(SIGN_REQ, { invalid: true } as any), /signatureBase64/i);
  const badReq = clone(SIGN_REQ); badReq.qualificationAttestation.packageTarballSha256 = '12'.repeat(32);
  throws(() => testVer.incorporateSignature(badReq, SIG_B64), /does not match measured payload/i); throws(() => incorpExtSig(SIGN_REQ, SIG_B64), /signature verification failed/i);
  const prodCheck = verifyProdBundle(SIGNED_BUNDLE, { expectedHarnessScriptSha256: HARNESS_SHA, publicKeyPem: TEST_PUB_PEM, trustedPublicKeyPem: TEST_PUB_PEM });
  expect(prodCheck.valid).toBe(false); expect(prodCheck.errors.join('; ')).toMatch(/does not match the trusted operator key/);
  const { root } = mkRepo(); throws(() => prodVerify.loadAndVerifyQualificationBundle(root, undefined, { publicKeyPem: TEST_PUB_PEM }), /does not match the trusted operator key/);
  expect(testVer.verifyBundle(SIGNED_BUNDLE, { expectedHarnessScriptSha256: HARNESS_SHA })).toEqual({ valid: true, errors: [] });
  const loaded = testVer.loadAndVerifyBundle(root), att = loaded.bundle.qualificationAttestation;
  expect(loaded.verification.valid).toBe(true); expect(att.interactiveTerminalVerified).toBe(true); expect(att.publicKeyPem).toBe(TEST_PUB_PEM); expect(att.attestationDigest).toMatch(/^[0-9a-f]{64}$/);
  const cwd0 = process.cwd();
  for (const [rel, pfx] of [['package.json', undefined], [BUNDLE_REL, QUAL_DIR]] as const) { const r = readWtFile(root, rel, pfx); expectCwd(cwd0); expect('resolvedPath' in r).toBe(false); expect(r.sha256).toBe(sha256Hex(r.bytes)); expect(r.bytes.length).toBeGreaterThan(0); }
  if (IS_POSIX) {
   const qualDir = wt(root, QUAL_DIR), movedDir = allocTmp('moved'), realChdir = process.chdir.bind(process);
   const spy = vi.spyOn(process, 'chdir').mockImplementation(((dir: string) => { realChdir(dir); if (dir === cwd0 && exists(qualDir) && !exists(movedDir)) { rename(qualDir, movedDir); mkDir(qualDir, REC); wFile(pj(qualDir, BUNDLE_NAME), '{"decoy":true}\n'); } }) as typeof process.chdir);
   try { throws(() => readWtFile(root, BUNDLE_REL, QUAL_DIR), /Ancestor directory path changed|Leaf file path changed/i); expectCwd(cwd0); } finally { spy.mockRestore(); rmDir(qualDir, RM_RF); if (exists(movedDir)) rename(movedDir, qualDir); }
  }
  throws(() => readWtFile(root, 'package.json', QUAL_DIR)); expectCwd(cwd0); for (const badRel of ['package.json', '../package.json']) throws(() => testVer.loadAndVerifyBundle(root, badRel));
  const bundlePath = wt(root, BUNDLE_REL), badSig = clone(SIGNED_BUNDLE); badSig.qualificationAttestation.signatureBase64 = 'A'.repeat(86) + '==';
  for (const [raw, re] of [[`${jstr(stripped)}\n`, undefined], [`${jstr(badSig)}\n`, /signature/i], ['{"a":1,"a":1}', undefined]] as const) { wFile(bundlePath, raw); throws(() => testVer.loadAndVerifyBundle(root), re); }
 });
 it('rejects ..stage paths, symlinks, dangling symlinks, and extra manifest keys', async () => {
  const repo = mkRepo(), dotStage = wt(repo.root, '..stage'), danglingRel = `${QUAL_DIR}/dangling.json`;
  expect(wt(repo.root, `${QUAL_DIR}/absent.json`, QUAL_DIR)).toBe(pj(repo.root, `${QUAL_DIR}/absent.json`)); symlink('/outside', wt(repo.root, danglingRel));
  for (const fn of [() => wt(repo.root, danglingRel, QUAL_DIR), () => readWtFile(repo.root, danglingRel, QUAL_DIR)]) throws(fn, /Symlink is not permitted/i);
  throws(() => checkBoundarySync(dotStage, repo.root), /inside worktree/i); await rejects(repo.pack({ stageDir: dotStage }), /inside worktree/i); expect(exists(dotStage)).toBe(false);
  const extTmp = mkTmpDir('ms-f002'), victimDir = pj(extTmp, 'v-dir'), symlinkStage = pj(extTmp, 'sym'); mkDir(victimDir, { mode: 0o755 }); symlink(victimDir, symlinkStage);
  throws(() => checkBoundarySync(symlinkStage, repo.root), /symlink/i); throws(() => checkPrivDirSync(symlinkStage, repo.root), /symlink/i); if (IS_POSIX) expect(lstat(victimDir).mode & 0o777).toBe(0o755);
  const victimFile = pj(extTmp, 'v.txt'), stageToClean = pj(extTmp, 'clean'); wFile(victimFile, 'x', M444); mkDir(stageToClean, M700); symlink(victimFile, pj(stageToClean, 'lnk'));
  cleanStageDirSync(stageToClean); expect(exists(stageToClean)).toBe(false); expect(exists(victimFile)).toBe(true); if (IS_POSIX) expect(lstat(victimFile).mode & 0o777).toBe(0o444);
  const mDir = pj(extTmp, 'm-stage'); mkDir(mDir, M700); expect((await repo.pack({ stageDir: mDir })).stageDir).toBe(rp(mDir));
  const m = readStageManifestSync(mDir, repo.root); expect(Object.keys(m).sort()).toEqual('checksumFilename digests expectedTag filename githubRepo headCommit packageName packageVersion qualificationBundleSha256 schemaVersion'.split(' ')); expect(m.githubRepo).toBe(CANONICAL_REPO);
  const mFile = pj(mDir, 'release-stage-manifest.json'); chmod(mFile, 0o600); wFile(mFile, `${jstr({ ...m, stageDir: '/tmp/evil' })}\n`, M444); throws(() => readStageManifestSync(mDir, repo.root), /unexpected key "stageDir"/i);
 });
 it('packs outside worktree while stripping tokens and passing --ignore-scripts', async () => {
  const repo = mkRepo(), state: MockState = {}, stripKeys = 'GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN NPM_TOKEN ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL'.split(' ');
  const packed = await repo.pack({ stageDir: allocTmp(), execFileImpl: repo.makeExecMock(state), env: { ...repo.tagEnv, ...toEnv(stripKeys, 'https://sec.example') } });
  expect(state.packArgs).toContain('--ignore-scripts'); for (const k of stripKeys) expect(state.packEnv?.[k]).toBeUndefined();
  expect(exists(wt(repo.root, 'release-dist'))).toBe(false); expect(gitIn(repo.root, 'status', '--porcelain')).toBe(''); expect(packed.digests).toEqual(repo.digests); expect(rText(packed.checksumPath)).toBe(repo.checksumLine);
 });
 it('binds npm stage publish to canonical registry and propagates .npmrc errors', async () => {
  throws(() => rh.assertCanonicalNpmRegistryUrl('https://evil.example.com', 'test'));
  for (const bad of [{ publishRegistry: 'https://npm.pkg.github.com' }, { publishConfig: { '@msn-control:registry': 'https://evil.example' } }, { npmrc: 'registry=https://evil.example.com/\n' }, { npmrc: '@msn-control:registry=https://evil.example\n' }]) throws(() => mkRepo(bad).verifyTag(), /registry/i);
  throws(() => mkRepo({ publishConfig: { customField: 'x' } }).verifyTag(), /Unsupported publishConfig key/i);
  const badRepo = mkRepo(), npmrcPath = wt(badRepo.root, '.npmrc'); mkDir(npmrcPath); throws(() => badRepo.verifyTag(), /\.npmrc/i); rmdir(npmrcPath); symlink('missing', npmrcPath); throws(() => badRepo.verifyTag(), /\.npmrc/i); unlink(npmrcPath);
  if (IS_POSIX && typeof process.getuid === 'function' && process.getuid() !== 0) { wFile(npmrcPath, 'registry=https://registry.npmjs.org/\n', { mode: 0o000 }); try { throws(() => badRepo.verifyTag(), /EACCES|permission denied/i); } finally { chmod(npmrcPath, 0o600); unlink(npmrcPath); } }
  const repo = mkRepo(), state: MockState = {}; expect((await repo.stageNpm({ execFileImpl: repo.makeExecMock(state) })).action).toBe('staged-publish');
  const pub = state.publishCall, pEnv = pub?.env; expect(pub?.cwd).not.toBe(repo.root); expect(pub?.args).toEqual(expect.arrayContaining(['--registry', REG, `--@msn-control:registry=${REG}`, '--userconfig', '--globalconfig']));
  expect(pEnv?.npm_config_registry).toBe(REG); expect(pEnv?.npm_config_userconfig).toBeTruthy(); expect(pEnv?.npm_config_globalconfig).toBeTruthy(); expect(pEnv?.npm_config_globalconfig).not.toBe(pEnv?.npm_config_userconfig);
  repo.snapshot({}, ({ snapshotDir: cwd, userNpmrcPath: u, globalNpmrcPath: g }) => { expect(u).not.toBe(g); expect(runNpmCli(['config', 'get', 'registry', '--userconfig', u, '--globalconfig', g], { cwd, env: { ...testGitEnv(), npm_config_userconfig: u, npm_config_globalconfig: g } }).trim()).toBe(`${REG}/`); });
 });
 it('strips GIT_* env, enforces worktree boundary, and validates origin', () => {
  const repo = mkRepo(), otherGit = wt(mkRepo().root, '.git'); vi.stubEnv('GIT_DIR', otherGit); vi.stubEnv('GIT_WORK_TREE', TMP_REAL);
  try { const sanitized = createSanitizedReleaseGitEnv({ ...process.env, GIT_INDEX_FILE: '/tmp/i', GIT_OBJECT_DIRECTORY: '/tmp/o' }); for (const k of 'GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY'.split(' ')) expect(sanitized[k]).toBeUndefined(); expect(sanitized.GIT_CONFIG_NOSYSTEM).toBe('1'); expect(sanitized.GIT_OPTIONAL_LOCKS).toBe('0'); expect(repo.verifyTag({ env: { ...repo.tagEnv, GIT_DIR: otherGit, GIT_WORK_TREE: TMP_REAL } }).headCommit).toBe(repo.headCommit); } finally { vi.unstubAllEnvs(); }
  throws(() => repo.verifyTag({ realRoot: wt(repo.root, 'scripts') }), /Git worktree boundary mismatch/i);
  const marker = wt(repo.root, '.git/commondir'); wFile(marker, '..\n'); try { throws(() => repo.verifyTag(), /Git worktree boundary mismatch/i); } finally { unlink(marker); }
  throws(() => repo.verifyTag({ execFileImpl: ((bin: string, args: string[], o?: any) => bin === 'git' && args[0] === 'rev-parse' && args[1] === '--git-common-dir' ? `${otherGit}\n` : repo.makeExecMock()(bin, args, o)) as ExecFn }), /Git worktree boundary mismatch/i);
  gitIn(repo.root, 'remote', 'set-url', 'origin', 'https://github.com/attacker/other.git'); throws(() => repo.verifyTag(), /Origin remote URL/i); gitIn(repo.root, 'remote', 'remove', 'origin'); throws(() => repo.verifyTag());
 });
 it('binds GitHub release to canonical repo and verifies remote tag commit', () => {
  expect(parseCanonicalGitHubRepoSlug({ repository: { type: 'git', url: PKG_REPO_URL } })).toBe(CANONICAL_REPO); expect(parseCanonicalGitHubRepoSlug({ repository: 'git@github.com:voyager163/missionspec.git' }, { [K_REPO]: 'Voyager163/MissionSpec' })).toBe(CANONICAL_REPO);
  for (const [pkgObj, envObj, re] of [[{}, undefined, /repository/i], [{ repository: { url: 'https://gitlab.com/voyager163/missionspec.git' } }, undefined, /github\.com/i], [{ repository: PKG_REPO_URL }, { [K_REPO]: 'attacker/other' }, /GITHUB_REPOSITORY/]] as const) throws(() => parseCanonicalGitHubRepoSlug(pkgObj, envObj), re);
  const repo = mkRepo(), badRemote: MockState = { ghExists: false, remoteTagCommitSha: 'f'.repeat(40) };
  throws(() => repo.verifyTag({ env: { ...repo.tagEnv, [K_REPO]: 'attacker/other' } }), /GITHUB_REPOSITORY/); throws(() => repo.pubGh({ env: { ...repo.tagEnv, GH_TOKEN: 'tok', GH_REPO: 'attacker/hijack' }, execFileImpl: repo.makeExecMock(badRemote) }), /GitHub tag voyager163\/missionspec@v0\.1\.0/);
  expect(badRemote.ghInvocations?.some((c) => c.args[0] === 'release' && c.args[1] === 'create')).toBe(false);
  const stripped = 'GH_REPO GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GITHUB_API_URL GITHUB_SERVER_URL'.split(' '), createState: MockState = { ghExists: false, annotatedTagObjectSha: '12'.repeat(20) };
  expect(repo.pubGh({ env: { ...repo.tagEnv, [K_REPO]: CANONICAL_REPO, GH_TOKEN: 'tok', ...toEnv(stripped, 'https://ghe.evil') }, execFileImpl: repo.makeExecMock(createState) })).toEqual({ action: 'created', tag: 'v0.1.0' });
  const relCalls = (createState.ghInvocations ?? []).filter((c) => c.args[0] === 'release'); expect(relCalls.length).toBeGreaterThanOrEqual(5);
  for (const c of relCalls) { const i = c.args.indexOf('--repo'); expect(i).toBeGreaterThan(1); expect(c.args[i + 1]).toBe(CANONICAL_REPO); }
  for (const c of createState.ghInvocations ?? []) { expect(c.env?.GH_TOKEN).toBe('tok'); expect(c.env?.GH_HOST).toBe('github.com'); expect(c.env?.GH_CONFIG_DIR).toBeTruthy(); for (const k of [K_REPO, ...stripped]) expect(c.env?.[k]).toBeUndefined(); }
 });
 it('atomically stages artifacts on failure/retry (F-006)', async () => {
  const repo = mkRepo(), stageDir = allocTmp('retry'); let corrupt = true;
  const flakyExec = ((bin: string, args: string[], o?: any) => bin === 'npm' && args[0] === 'pack' ? (wFile(pj(args[args.indexOf('--pack-destination') + 1] ?? '', repo.filename), corrupt ? 'bad' : repo.tarballBytes), jstr([{ filename: repo.filename }])) : repo.makeExecMock()(bin, args, o)) as ExecFn;
  await rejects(repo.pack({ stageDir, execFileImpl: flakyExec }), /Qualification bundle mismatch/i); expect(exists(stageDir)).toBe(false); corrupt = false;
  const retried = await repo.pack({ stageDir, execFileImpl: flakyExec }); expect(retried.stageDir).toBe(rp(stageDir)); expect(exists(retried.tarballPath)).toBe(true);
  const badDl = mkTmpDir('bad-dl', 0o755), dlTarget = allocTmp('dl-dst'); fs.copyFileSync(retried.tarballPath, pj(badDl, repo.filename)); symlink(retried.checksumPath, pj(badDl, 'zz-bad.sha256'));
  throws(() => prepDlStageSync(badDl, dlTarget, repo.root), /Symlink is not permitted/i); throws(() => prepDlStageSync(stageDir, dlTarget, repo.root, { [K_CAND]: 'f'.repeat(40) }), /CANDIDATE_COMMIT_SHA/);
  expect(exists(dlTarget)).toBe(false); expect(exists(`${dlTarget}.lock`)).toBe(false); prepDlStageSync(stageDir, dlTarget, undefined, { RELEASE_WORKTREE_ROOT: repo.root, [K_CAND]: repo.headCommit, [K_BASE]: repo.headCommit }); expect(readStageManifestSync(dlTarget, repo.root).filename).toBe(repo.filename);
 });
 it('rejects tag disagreements and invalid CLI arguments before external calls', async () => {
  const repo = mkRepo(), stageDir = repo.makeStageDir(), state: MockState = { ghExists: true, ghCalls: 0 }, execFileImpl = repo.makeExecMock(state);
  throws(() => repo.pubGh({ expectedTag: 'v0.9.9', stageDir, execFileImpl }), /expectedTag/); throws(() => repo.pubGh({ env: { INPUT_RELEASE_TAG: 'v0.2.0', [K_SHA]: repo.headCommit }, stageDir, execFileImpl }), /Release tag/);
  expect(state.ghCalls).toBe(0); expect(repo.pubGh({ stageDir, execFileImpl })).toEqual({ action: 'verified-existing', tag: 'v0.1.0' }); expect(state.ghCalls).toBeGreaterThan(0);
  expect(parseReleaseHelperArgs([])).toEqual({ step: undefined }); for (const step of 'pack stage-npm publish-github'.split(' ')) expect(parseReleaseHelperArgs(['--step', step])).toEqual({ step });
  for (const a of [['--step'], ['--step', 'invalid'], ['--step', '--foo'], ['--step', 'pack', '--step', 'stage-npm']]) throws(() => parseReleaseHelperArgs(a), /--step/);
  throws(() => parseReleaseHelperArgs(['--unknown']), /Unknown CLI arguments/); let calls = 0; const countExec = (() => { calls += 1; return ''; }) as unknown as ExecFn;
  for (const argv of [['--step'], ['--step', 'invalid'], ['--unknown']]) await rejects(runReleaseWorkflow({ argv, execFileImpl: countExec })); expect(calls).toBe(0);
 });
 it('executes multi-step workflow and rebinds HTTP 200 existing publish (F-011)', async () => {
  const repo = mkRepo(), dlDir = allocTmp('dl'), stageDir = allocTmp('steps'), execFileImpl = repo.makeExecMock({ ghExists: false }), runStep = (step: string, env: NodeJS.ProcessEnv, extra = {}) => runReleaseWorkflow({ worktreeRoot: repo.root, env, step, execFileImpl, ...extra });
  expect((await runStep('pack', { ...repo.tagEnv, RELEASE_STAGE_DIR: dlDir })).packed?.digests).toEqual(repo.digests); prepDlStageSync(dlDir, stageDir, repo.root); const env = { ...repo.tagEnv, RELEASE_STAGE_DIR: stageDir };
  expect((await runStep('stage-npm', env, { fetchImpl: fetch404 })).npmResult?.action).toBe('staged-publish'); expect((await runStep('publish-github', env)).githubResult).toEqual({ action: 'created', tag: 'v0.1.0' });
  const body = jstr({ name: PKG_NAME, version: '0.1.0', dist: { shasum: repo.digests.sha1, integrity: repo.digests.integrity } }), unpinned = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0' };
  expect((await repo.stageNpm({ env: unpinned, stageDir, execFileImpl, fetchImpl: mockFetch(body) })).action).toBe('verified-existing');
  await rejects(repo.stageNpm({ env: unpinned, stageDir, execFileImpl, fetchImpl: (async () => { commitFile(repo.root, 'DRIFT.md', 'x\n', 'retag'); gitIn(repo.root, 'tag', '-f', 'v0.1.0'); return new Response(body, { status: 200 }); }) as typeof fetch }), /drifted/i);
 });
 it('enforces exact provenance SHA, bundle digest, redaction, and binary gitShowSha256 (F-008, F-012)', async () => {
  const wf = readWtFile(testRepoRoot, '.github/workflows/release.yml', '.github/workflows').bytes.toString('utf8');
  expect(wf).not.toMatch(/^\s*push\s*:/m); expect(wf).toMatch(/^\s*workflow_dispatch\s*:/m); expect(wf).not.toContain('--is-ancestor'); expect(wf.match(/if:\s*github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/develop'/g)?.length).toBe(4);
  const resJs = /node -e '([\s\S]*?)'/.exec(wf)?.[1] ?? '', repo = mkRepo(), execFileImpl = repo.makeExecMock({ ghExists: false }), ghOut = pj(mkTmpDir('ghout'), 'out.txt'); wFile(ghOut, '');
  const runNode = (DEVELOP_SHA: string, pipe?: boolean) => execSync(process.execPath, ['-e', resJs], { cwd: repo.root, env: { ...testGitEnv(), INPUT_RELEASE_TAG: 'v0.1.0', DEVELOP_SHA, GITHUB_OUTPUT: ghOut }, ...(pipe ? { stdio: 'pipe' } : {}) });
  await rejects(runReleaseWorkflow({ env: { RELEASE_WORKTREE_ROOT: '   ' }, step: 'pack', execFileImpl }), /Invalid RELEASE_WORKTREE_ROOT/); runNode(repo.headCommit);
  expect(rText(ghOut)).toBe(`release_tag=v0.1.0\ncandidate_sha=${repo.headCommit}\ntrusted_workflow_sha=${repo.headCommit}\n`);
  const eEnv = { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', [K_SHA]: repo.headCommit, INPUT_RELEASE_TAG: 'v0.1.0', [K_CAND]: repo.headCommit, [K_BASE]: repo.headCommit, RELEASE_STAGE_DIR: allocTmp() }, run = (step: string, extra = {}) => runReleaseWorkflow({ worktreeRoot: repo.root, env: eEnv, step, execFileImpl, ...extra });
  expect(repo.verifyTag({ env: eEnv, execFileImpl }).headCommit).toBe(repo.headCommit); expect((await run('pack')).packed?.digests).toEqual(repo.digests); expect((await run('stage-npm', { fetchImpl: fetch404 })).npmResult?.action).toBe('staged-publish'); expect((await run('publish-github')).githubResult).toEqual({ action: 'created', tag: 'v0.1.0' });
  const tipSha = commitFile(repo.root, 'POST.md', '# ahead\n', 'advance'); throws(() => runNode(tipSha, true), /develop has advanced past the release tag/i);
  gitIn(repo.root, 'checkout', '--orphan', 'unreviewed'); const orphanSha = commitFile(repo.root, 'U.txt', 'x\n', 'orphan'); gitIn(repo.root, 'checkout', '--force', '--detach', repo.headCommit);
  for (const [ov, re] of [...[K_CAND, K_BASE, K_SHA].map((k) => [{ [k]: k === K_CAND ? '' : 'bad' }, new RegExp(`Invalid ${k}`)] as const), ...([[K_CAND, tipSha], [K_SHA, tipSha], [K_BASE, tipSha], [K_BASE, orphanSha]] as const).map(([k, s]) => [{ [k]: s }, new RegExp(k)] as const)]) { throws(() => repo.verifyTag({ env: { ...eEnv, ...ov }, execFileImpl }), re); await rejects(repo.stageNpm({ env: { ...eEnv, ...ov }, execFileImpl }), re); }
  const s1 = repo.makeStageDir(); chmod(pj(s1, BUNDLE_NAME), 0o600); unlink(pj(s1, BUNDLE_NAME)); throws(() => repo.snapshot({ stageDir: s1 }, () => 'ok'), /ENOENT|v1-qualification-bundle\.json/i); await rejects(repo.stageNpm({ stageDir: s1, execFileImpl }), /ENOENT|v1-qualification-bundle\.json/i);
  const s2 = repo.makeStageDir(), bf = pj(s2, BUNDLE_NAME); chmod(bf, 0o600); wFile(bf, `${rText(bf)}\n`, M444); throws(() => repo.snapshot({ stageDir: s2 }, () => 'ok'), /Staged qualification bundle digest mismatch/i); throws(() => repo.pubGh({ stageDir: s2, execFileImpl }), /Staged qualification bundle digest mismatch/i);
  const msgOf = (fn: () => unknown) => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } }, secUrl = 'https://u:SUPER_SECRET_888@evil.example/';
  for (const t of [msgOf(() => rh.normalizeRegistryUrl(secUrl, 'publishConfig.registry')), msgOf(() => mkRepo({ publishRegistry: secUrl }).verifyTag())]) { expect(t).toMatch(/Invalid or non-canonical npm registry configured in publishConfig\.registry/); expect(t).not.toContain('SUPER_SECRET'); }
  const npmrcErr = msgOf(() => mkRepo({ npmrc: '//registry.npmjs.org/:_authToken=npm_SUPER_SECRET_999\n' }).verifyTag()); expect(npmrcErr).toMatch(/Disallowed registry or auth setting in \.npmrc at line 1/); expect(npmrcErr).not.toContain('SUPER_SECRET');
  const rawBin = Buffer.from([0xff, 0xfe, 0xfd]), replBin = Buffer.from('\ufffd\ufffd\ufffd'), gotSha = rh.gitShowSha256((() => rawBin) as unknown as ExecFn, repo.root, ['show', 'HEAD:bin']); expect(gotSha).toBe(sha256Hex(rawBin)); expect(gotSha).not.toBe(sha256Hex(replBin));
 });
 it('validates tar entries, PAX headers, EOF trailers, and packed manifest (F-002, F-003, F-009)', async () => {
  expect(extractManifestSync(BASE_TGZ)).toEqual(BASE_PKG);
  const good = `${jstr(BASE_PKG)}\n`, evil = '{"name":"@evil/pkg","version":"0.1.0"}\n', te = (name: string, content: string | Buffer = '', typeflag?: string): TarSpec => ({ name, content, ...(typeflag ? { typeflag } : {}) }), pte = (s: string, c: string | Buffer = '', t?: string) => te(`package/${s}`, c, t), pkgE = te(PKG_TAR_PATH, good);
  expect(extractManifestSync(buildTgz([pte('', '', '5'), te('PaxHeader/p', paxRec('path', PKG_TAR_PATH) + paxRec('mtime', '1'), 'x'), pte('s.json', good)]))).toEqual(BASE_PKG); throws(() => extractManifestSync(Buffer.from('bad')), /gzip/i);
  const rawNoEof = zlib.gunzipSync(BASE_TGZ).subarray(0, -1024), nonZeroTail = Buffer.alloc(512, 0); nonZeroTail[7] = 1; throws(() => extractManifestSync(zlib.gzipSync(rawNoEof)), /Invalid tar trailer/i);
  for (const tail of [Buffer.alloc(512, 0), Buffer.concat([Buffer.alloc(1024, 0), nonZeroTail])]) throws(() => extractManifestSync(zlib.gzipSync(Buffer.concat([rawNoEof, tail]))), /Invalid tar EOF block/i);
  const expectBad = (entries: TarSpec[], re?: RegExp) => throws(() => extractManifestSync(buildTgz(entries)), re); expectBad([pte('README.md', 'x')], /Missing package\/package\.json/i);
  for (const dup of [[pkgE, te(PKG_TAR_PATH, evil)], [pkgE, pte('PACKAGE.JSON', evil)], [pte('Readme.md', 'a'), pte('readme.md', 'b'), pkgE]]) expectBad(dup, /Duplicate .* entry in tarball/i);
  expectBad([te(PKG_TAR_PATH, '', '2')], /typeflag/i); for (const [k, v] of [['linkpath', 'package/evil'], ['size', '10']] as const) expectBad([te('PaxHeader/k', paxRec(k, v), 'x'), pkgE], /Unsupported PAX key/i);
  for (const entries of [[pte('./package.json', evil), pkgE], [pkgE, pte('./package.json', evil)], [pte('../package/package.json', evil)], [pte('/package.json', good)], [te('package//', '', '5')], [te('other/package.json', good)], [te('PaxHeader/g', paxRec('mtime', '1'), 'g')], [te('PaxHeader/l', `99 path=${PKG_TAR_PATH}\n`, 'x'), pkgE], [pte('c', 'f'), pte('c/n.js', 'x'), pkgE], [pte('c/n.js', 'x'), pte('c', 'f'), pkgE]]) expectBad(entries);
  const badBundleRepo = mkRepo({ bundleOverride: signBundle({ packageName: '@evil/hijack' }) }); await rejects(badBundleRepo.pack(), /Qualification bundle mismatch/i); await rejects(badBundleRepo.stageNpm(), /Qualification bundle mismatch/i);
  for (const ov of [{ name: '@evil/hijack' }, { publishConfig: { tag: 'next' } }, { bin: { missionspec: 'bin/evil.js' } }, { private: true }]) { const badTar = buildTgz([te(PKG_TAR_PATH, `${jstr({ ...BASE_PKG, ...ov })}\n`)]), badRepo = mkRepo({ tarballBytes: badTar, bundleOverride: signBundle({ packageTarballSha256: sha256Hex(badTar) }) }); await rejects(badRepo.pack(), /Tarball package\/package\.json mismatch/i); await rejects(badRepo.stageNpm(), /Tarball package\/package\.json mismatch/i); }
  const validRepo = mkRepo(), validStage = validRepo.makeStageDir(); let fetches = 0; const countFetch = (async () => { fetches += 1; return new Response('Not Found', { status: 404 }); }) as typeof fetch;
  await rejects(validRepo.stageNpm({ packageName: '@evil/other', stageDir: validStage, fetchImpl: countFetch }), /Explicit packageName/); await rejects(validRepo.stageNpm({ packageVersion: '9.9.9', stageDir: validStage, fetchImpl: countFetch }), /expectedTag|packageVersion/);
  expect(fetches).toBe(0); expect((await validRepo.stageNpm({ stageDir: validStage })).registryUrl).toBe(`${REG}/${encodeURIComponent(PKG_NAME)}/0.1.0`);
 });
 it('preserves non-empty dirs, runs children unlocked, and serializes .reclaim (F-004, F-005, F-007)', async () => {
  const repo = mkRepo(), otherDir = mkTmpDir('f004'), contendedRe = /Concurrent release staging lock is already held/;
  wFile(pj(otherDir, 'other.tgz'), 'keep-tgz'); await rejects(repo.pack({ stageDir: otherDir }), /must be absent or empty/i); expect(rText(pj(otherDir, 'other.tgz'))).toBe('keep-tgz');
  const deadPid = Number.parseInt(execSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).trim(), 10);
  const deadPayload = `${jstr({ pid: deadPid, createdAt: Date.now() - 5000 })}\n`, livePayload = `${jstr({ pid: process.pid, createdAt: Date.now() })}\n`, staleDir = allocTmp('f005'), baseExec = repo.makeExecMock();
  wFile(`${staleDir}.lock`, deadPayload, M600); let lockedInChild = false;
  const checkExec = ((bin: string, args: string[], o?: any) => { if ((bin === 'npm' || bin === 'git') && exists(`${staleDir}.lock`) && JSON.parse(rText(`${staleDir}.lock`)).pid === process.pid) lockedInChild = true; return baseExec(bin, args, o); }) as ExecFn;
  const reclaimed = await repo.pack({ stageDir: staleDir, execFileImpl: checkExec });
  expect(lockedInChild).toBe(false); expect(reclaimed.stageDir).toBe(rp(staleDir)); expect(exists(`${staleDir}.lock`)).toBe(false); expect(exists(`${staleDir}.lock.reclaim`)).toBe(false);
  await rejects(repo.pack({ stageDir: staleDir, execFileImpl: baseExec }), /must be absent or empty/i);
  const withLock = async (raw: string, fn: (dir: string, lp: string) => Promise<void> | void) => { const dir = allocTmp('lock'), lp = `${dir}.lock`; wFile(lp, raw, M600); try { await fn(dir, lp); } finally { rmDir(`${lp}.reclaim`, RM_RF); rmDir(lp, { force: true }); } };
  for (const raw of ['', '{"pid":', 'locked\n', livePayload]) await withLock(raw, async (dir, lp) => { await rejects(repo.pack({ stageDir: dir, execFileImpl: baseExec }), contendedRe); expect(rText(lp)).toBe(raw); expect(exists(`${lp}.reclaim`)).toBe(false); });
  await withLock(deadPayload, (dir, lp) => { mkDir(`${lp}.reclaim`, M700); throws(() => lockStageSync(dir, repo.root), contendedRe); expect(rText(lp)).toBe(deadPayload); });
  await withLock(deadPayload, (dir, lp) => {
   let sawReclaim = false;
   const releaseA = lockStageSync(dir, repo.root, { onStaleLockObserved: ({ reclaimDir }: { reclaimDir: string }) => { sawReclaim = lstat(reclaimDir).isDirectory(); throws(() => lockStageSync(dir, repo.root), contendedRe); } });
   try { expect(sawReclaim).toBe(true); expect(exists(`${lp}.reclaim`)).toBe(false); const heldText = rText(lp); expect(JSON.parse(heldText).pid).toBe(process.pid); throws(() => lockStageSync(dir, repo.root), contendedRe); expect(rText(lp)).toBe(heldText); } finally { releaseA(); }
   expect(exists(lp)).toBe(false);
  });
  await withLock(deadPayload, (dir, lp) => { throws(() => lockStageSync(dir, repo.root, { onStaleLockObserved: () => { unlink(lp); wFile(lp, livePayload, M600); } }), contendedRe); expect(rText(lp)).toBe(livePayload); expect(exists(`${lp}.reclaim`)).toBe(false); });
 });
 it('binds stage cleanup to created parent and directory inodes via pinned chdir (F-008)', async () => {
  const repo = mkRepo(), cwd0 = process.cwd(), dirRe = /Stage directory identity changed/i, parRe = /Stage parent directory identity changed/i;
  for (const failPack of [true, false]) {
   const box = mkTmpDir('f008-p'), stageParent = pj(box, 'parent'); mkDir(stageParent, M700); let s1 = '', s2 = '';
   const swapExec = ((bin: string, args: string[], o?: any) => {
    if (bin === 'npm' && args[0] === 'pack') { const leaf = fs.readdirSync(stageParent).find((n) => n.startsWith('.missionspec-stage-build-'))!; expect(leaf).toBeTruthy(); rename(stageParent, pj(box, 'orig')); mkDir(stageParent, M700); const sub = pj(stageParent, leaf, 'sub'); mkDir(path.dirname(sub), M700); mkDir(sub, M700); s1 = pj(stageParent, leaf, 's.txt'); s2 = pj(sub, 'n.txt'); wFile(s1, 'keep-root', M444); wFile(s2, 'keep-nested'); if (failPack) throw new Error('pack aborted'); }
    return repo.makeExecMock()(bin, args, o);
   }) as ExecFn;
   await rejects(repo.pack({ stageDir: pj(stageParent, 'out'), execFileImpl: swapExec }), parRe); expectCwd(cwd0); expect(rText(s1)).toBe('keep-root'); expect(rText(s2)).toBe('keep-nested');
  }
  const dirBox = mkTmpDir('f008-d'), packed = await repo.pack({ stageDir: pj(dirBox, 'committed') }); rename(packed.stageDir, pj(dirBox, 'committed-orig')); mkDir(packed.stageDir, M700);
  const dirSentinel = pj(packed.stageDir, 'keep.txt'); wFile(dirSentinel, 'intact-dir', M444); throws(() => cleanStageDirSync(packed.stageDir), dirRe); expectCwd(cwd0); expect(rText(dirSentinel)).toBe('intact-dir');
  repo.snapshot({}, (snap) => { const mv = `${snap.snapshotDir}-orig`; tempDirs.push(mv); rename(snap.snapshotDir, mv); mkDir(snap.snapshotDir, M700); wFile(pj(snap.snapshotDir, 'sk.txt'), 'intact-snap'); throws(() => cleanStageDirSync(snap.snapshotDir), dirRe); expect(rText(pj(snap.snapshotDir, 'sk.txt'))).toBe('intact-snap'); rmDir(snap.snapshotDir, RM_RF); rename(mv, snap.snapshotDir); });
  const cleanRoot = mkTmpDir('f008-c'), packed2 = await repo.pack({ stageDir: pj(cleanRoot, 'ok') }); mkDir(pj(packed2.stageDir, 'nested/deep'), { recursive: true, mode: 0o700 }); wFile(pj(packed2.stageDir, 'nested/deep/ro.txt'), 'ro', M444); cleanStageDirSync(packed2.stageDir); expect(exists(packed2.stageDir)).toBe(false);
  const packed3 = await repo.pack({ stageDir: pj(cleanRoot, 'enoent') }); rmDir(packed3.stageDir, RM_RF); expect(() => cleanStageDirSync(packed3.stageDir)).not.toThrow();
  const packed4 = await repo.pack({ stageDir: pj(cleanRoot, 'p-enoent') }), mvClean = `${cleanRoot}-orig`; tempDirs.push(mvClean); rename(cleanRoot, mvClean); mkDir(cleanRoot, M700); throws(() => cleanStageDirSync(packed4.stageDir), parRe); expectCwd(cwd0);
 });
});
