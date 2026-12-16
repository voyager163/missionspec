import { execFileSync as execSync } from 'node:child_process'; import * as crypto from 'node:crypto'; import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path'; import { fileURLToPath } from 'node:url'; import * as zlib from 'node:zlib'; import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- .mjs script
const pv = (await import('../../scripts/verify-qualification-bundle.mjs')) as Record<string, any>;
const { TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM: PUB_KEY, canonicalizeJcs: jcs, createSyntheticQualificationBundle: mkSynth, createTestOnlyQualificationBundleVerifier: mkTestVer, createUnsignedQualificationSigningRequest: mkSignReq, incorporateExternalQualificationSignature: incorpSig, readRegularNonSymlinkWorktreeFile: readWt, resolveSafeWorktreePath: wt, verifyQualificationBundle: verifyProd } = pv;
const keys = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }), TEST_PUB = keys.publicKey, tv = mkTestVer(TEST_PUB);
vi.resetModules(); vi.doMock('../../scripts/verify-qualification-bundle.mjs', () => ({ ...pv, verifyQualificationBundle: tv.verifyBundle, loadAndVerifyQualificationBundle: tv.loadAndVerifyBundle }));
// @ts-expect-error -- .mjs script
const rh = (await import('../../scripts/release-helper.mjs')) as Record<string, any>;
const { CANONICAL_NPM_REGISTRY: REG, acquireShortStageCommitLockSync: lockStage, assertExternalStagePathBoundarySync: checkBound, cleanStageDirSync: cleanStage, createSanitizedReleaseGitEnv: mkGitEnv, extractTarballPackageManifestSync: extractManifest, parseCanonicalGitHubRepoSlug: parseSlug, parseReleaseHelperArgs: parseArgs, prepareDownloadedStageDirSync: prepDl, readStageManifestSync: readManifest, runReleaseWorkflow: runWf, writeStageFileSync: writeStage } = rh;
const { loadAndVerifyBundle: loadBundle, incorporateSignature: incSig } = tv;
type ExecFn = typeof execSync; type Opts = Record<string, unknown>; type TarSpec = { name: string; content: string | Buffer; typeflag?: string };
const { writeFileSync: wFile, readFileSync: rFile, mkdirSync: mkDir, existsSync: exists, rmSync: rmDir, chmodSync: chmod, symlinkSync: symlink, lstatSync: lstat, unlinkSync: unlink, rmdirSync: rmdir, renameSync: rename, readdirSync: lsDir, copyFileSync: cpFile } = fs;
const rp = fs.realpathSync.native, pj = path.join, jstr = JSON.stringify, clone = structuredClone, IS_POSIX = process.platform !== 'win32', rText = (p: string) => rFile(p, 'utf8'), toEnv = (ks: string[], v: string) => Object.fromEntries(ks.map((k) => [k, v]));
const M700 = { mode: 0o700 }, M600 = { mode: 0o600 }, M444 = { mode: 0o444 }, REC = { recursive: true }, RM_RF = { recursive: true, force: true } as const, qa = (x: any) => x.qualificationAttestation;
const K_CAND = 'CANDIDATE_COMMIT_SHA', K_BASE = 'TRUSTED_PROTECTED_BASE_SHA', K_SHA = 'GITHUB_SHA', K_REPO = 'GITHUB_REPOSITORY';
const be = <T>(a: T, b: T) => expect(a).toBe(b), ne = (a: unknown, b: unknown) => expect(a).not.toBe(b), eq = (a: unknown, b: unknown) => expect(a).toEqual(b), ok = (v: unknown) => expect(v).toBeTruthy();
const isHere = (p: string) => be(exists(p), true), isGone = (p: string) => be(exists(p), false), match = (s: string, re: RegExp) => expect(s).toMatch(re), noSub = (s: string, sub: string) => expect(s).not.toContain(sub);
const throws = (fn: () => unknown, re?: RegExp) => expect(fn).toThrow(re), rejects = (p: Promise<unknown>, re?: RegExp) => expect(p).rejects.toThrow(re), expectCwd = (c: string) => be(process.cwd(), c);
const msgOf = (fn: () => unknown) => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } }, mockFetch = (b: string, s = 200) => (async () => new Response(b, { status: s })) as typeof fetch;
const DIR_RE = /Stage directory identity changed/i, PAR_RE = /Stage parent directory identity changed/i, UNBOUND_RE = /Refusing to clean unbound directory/i, EMPTY_RE = /must be absent or empty/i;
function buildTgz(es: TarSpec[]): Buffer {
 const bs: Buffer[] = [], oct = (n: number, w: number) => n.toString(8).padStart(w, '0');
 for (const { name, content, typeflag = '0' } of es) { const d = Buffer.from(content), h = Buffer.alloc(512); h.write(name, 0, 100); h.write(`0000644\x000000000\x000000000\x00${oct(d.length, 11)}\x0000000000000\x00        ${typeflag}`, 100, 57, 'ascii'); h.write('ustar\x0000', 257, 8, 'ascii'); let s = 0; for (const b of h) s += b; h.write(`${oct(s, 6)}\x00 `, 148, 8, 'ascii'); bs.push(h, d, Buffer.alloc((512 - (d.length % 512)) % 512)); }
 return zlib.gzipSync(Buffer.concat([...bs, Buffer.alloc(1024)]));
}
const pax = (k: string, v: string) => { const s = ` ${k}=${v}\n`, n = Buffer.byteLength(s); let l = n + String(n).length; while (String(l).length + n !== l) l = String(l).length + n; return `${l}${s}`; }, sha = (v: string | Buffer) => crypto.hash('sha256', v, 'hex');
const PKG = '@msn-control/missionspec', QDIR = 'docs/qualification', BFILE = 'v1-qualification-bundle.json', BREL = `${QDIR}/${BFILE}`, SLUG = 'voyager163/missionspec', ORIGIN = `https://github.com/${SLUG}.git`, PKG_URL = `git+${ORIGIN}`;
const TAR_PKG = 'package/package.json', TGZ = 'msn-control-missionspec-0.1.0.tgz', BASE_PKG = { name: PKG, version: '0.1.0', repository: { type: 'git', url: PKG_URL } }, BASE_JSON = `${jstr(BASE_PKG)}\n`, BASE_PKG_SHA = sha(BASE_JSON);
const H_SRC = '// stub\n', H_SHA = sha(H_SRC), H_OPT = { expectedHarnessScriptSha256: H_SHA }, BASE_TGZ = buildTgz([{ name: TAR_PKG, content: BASE_JSON }]), BASE_TGZ_SHA = sha(BASE_TGZ), DEF_HEAD = sha('qual-head').slice(0, 40);
const TMP = rp(os.tmpdir()), fetch404 = mockFetch('Not Found', 404), gitEnv = (): NodeJS.ProcessEnv => mkGitEnv(), gitIn = (cwd: string, ...a: string[]) => execSync('git', a, { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const repoTop = rp(gitIn(path.dirname(fileURLToPath(import.meta.url)), 'rev-parse', '--show-toplevel')), DEAD_PID = Number(execSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' })), DEAD_LK = `${jstr({ pid: DEAD_PID, createdAt: 1 })}\n`, LIVE_LK = `${jstr({ pid: process.pid, createdAt: 1 })}\n`;
const NPM_CLI = [path.dirname(process.execPath), ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)].flatMap((d) => { let r = ''; try { r = fs.realpathSync(pj(d, 'npm')); } catch { /**/ } return [pj(d, 'node_modules/npm/bin/npm-cli.js'), path.resolve(d, '../lib/node_modules/npm/bin/npm-cli.js'), r.endsWith('npm-cli.js') ? r : r ? pj(path.dirname(r), 'npm-cli.js') : '']; }).find((c) => c && exists(c))!;
const commitFile = (cwd: string, rel: string, c: string, m: string) => (wFile(wt(cwd, rel), c), gitIn(cwd, 'add', rel), gitIn(cwd, 'commit', '-m', m), gitIn(cwd, 'rev-parse', 'HEAD'));
function buildUnsigned(ov: Opts = {}) {
 const b = clone(mkSynth()) as Record<string, any>, rev = sha('r1'), nh = sha('n1'); delete b.isSyntheticSelfTest; delete b.qualificationAttestation;
 Object.assign(b, { packageTarballSha256: BASE_TGZ_SHA, nodeVersion: 'v22.0.0', os: 'darwin-arm64', sourceWorktreeId: '11111111-2222-4333-8444-555555555555', sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' }, headOid: DEF_HEAD, packageJsonSha256: BASE_PKG_SHA }, ov);
 for (const c of pv.REQUIRED_CLIENTS as string[]) { b.journeys.e2e1RepeatInit[c].revision = rev; Object.assign(b.journeys.e2e2ExistingRepo[c], { revision: rev, countNotesBaselineHash: nh, countNotesFinalHash: nh }); }
 Object.assign(b.reapprovalAndArchiveRecovery, { initialRevision: sha('i1'), reapprovedRevision: sha('ra1') }); return b;
}
const signReq = (r: any) => crypto.sign(null, Buffer.from(jcs(qa(r))), keys.privateKey).toString('base64'), UNSIG = buildUnsigned(), REQ = mkSignReq(UNSIG, { harnessScriptSha256: H_SHA }), SIG = signReq(REQ), SIGNED = incSig(REQ, SIG, H_OPT);
const signBundle = (ov: Opts = {}) => { const r = mkSignReq(buildUnsigned(ov), { harnessScriptSha256: H_SHA }); return incSig(r, signReq(r), H_OPT); };
type MockCall = { args: string[]; cwd?: string; env?: Record<string, string | undefined> };
type MockState = { ghExists?: boolean; ghCalls?: number; ghLog?: MockCall[]; remSha?: string; tagObj?: string; packArgs?: string[]; packEnv?: Record<string, string | undefined>; pub?: MockCall };
const tDirs: string[] = [], sDirs: string[] = [], allocTmp = (p = 'ms') => { const d = pj(TMP, `${p}-${crypto.randomUUID()}`); tDirs.push(d); return d; }, mkTmp = (p = 'ms', mode = 0o700) => { const d = allocTmp(p); mkDir(d, { recursive: true, mode }); return d; };
const swapDir = (p: string) => { const o = `${p}-orig`; tDirs.push(o); rename(p, o); mkDir(p, M700); return () => { rmDir(p, RM_RF); rename(o, p); }; };
afterEach(() => { for (const d of tDirs.splice(0)) { try { cleanStage(d); } catch { try { rmDir(d, RM_RF); } catch { /**/ } } } });
afterAll(() => { for (const d of sDirs.splice(0)) { try { rmDir(d, RM_RF); } catch { /**/ } } });
const GIT_CFG = '\n[core]\nhooksPath=.git/empty-hooks\n[commit]\ngpgsign=false\n[user]\nemail=t@e.co\nname=T\n', STAGE_NAMES = [TGZ, `${TGZ}.sha256`, BFILE] as const;
function mkRepo(o?: Record<string, any>) {
 const raw = fs.mkdtempSync(pj(TMP, 'mr-')); (o?.shared ? sDirs : tDirs).push(raw);
 const root = rp(raw), pkg: Opts = { name: PKG, version: '0.1.0', repository: o && 'repository' in o ? o.repository : { type: 'git', url: PKG_URL }, ...(o && 'bin' in o ? { bin: o.bin } : {}), ...(o?.publishConfig ? { publishConfig: o.publishConfig } : o?.publishRegistry ? { publishConfig: { registry: o.publishRegistry } } : {}) };
 const pkgJson = `${jstr(pkg)}\n`, pkgSha = sha(pkgJson), tgz = Buffer.from(o?.tarballBytes ?? BASE_TGZ), digests = rh.computeArtifactDigests(tgz), cs = rh.formatSha256ChecksumLine(digests.sha256, TGZ);
 for (const d of ['scripts', QDIR]) mkDir(wt(root, d), REC);
 wFile(wt(root, 'scripts/run-qualification.mjs'), H_SRC); wFile(wt(root, 'package.json'), pkgJson); if (o?.npmrc) wFile(wt(root, '.npmrc'), o.npmrc);
 gitIn(root, 'init'); mkDir(wt(root, '.git/empty-hooks'), REC); fs.appendFileSync(wt(root, '.git/config'), GIT_CFG); gitIn(root, 'add', '.'); gitIn(root, 'commit', '-m', 'q');
 const baseCommit = gitIn(root, 'rev-parse', 'HEAD'), bp = wt(root, BREL);
 wFile(bp, `${jstr(signBundle({ packageTarballSha256: digests.sha256, headOid: baseCommit, packageJsonSha256: pkgSha, ...(o?.beforeBundleCommit?.({ root, baseCommit, pkgSha }) ?? {}), ...o?.bundlePatch }))}\n`);
 for (const a of [['add', '.'], ['commit', '-m', 'v0.1.0'], ['tag', 'v0.1.0'], ['remote', 'add', 'origin', o?.originUrl ?? ORIGIN]]) gitIn(root, ...a);
 const head = gitIn(root, 'rev-parse', 'HEAD'), tagEnv = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0', [K_SHA]: head }, mkStage = () => { const sd = mkTmp('s'); for (const [n, c] of [[TGZ, tgz], [`${TGZ}.sha256`, cs], [BFILE, rFile(bp)]] as const) wFile(pj(sd, n), c, M444); return sd; };
 const mkExec = (st: MockState = {}): ExecFn => ((bin: string, args: string[], opt?: any) => {
  const after = (f: string) => args[args.indexOf(f) + 1] ?? '';
  if (bin === 'npm') return args[0] === 'pack' ? (st.packArgs = args, st.packEnv = opt?.env, wFile(pj(after('--pack-destination'), TGZ), tgz), jstr([{ filename: TGZ }])) : (st.pub = { args, cwd: opt?.cwd, env: opt?.env }, '');
  if (bin === 'gh') {
   st.ghCalls = (st.ghCalls ?? 0) + 1; (st.ghLog ??= []).push({ args: [...args], cwd: opt?.cwd, env: opt?.env ? { ...opt.env } : undefined });
   const c = args[1] ?? '', s = st.remSha ?? head, ao = st.tagObj;
   if (args[0] === 'api') return c === `repos/${SLUG}/git/ref/tags/v0.1.0` ? jstr({ ref: 'refs/tags/v0.1.0', object: ao ? { type: 'tag', sha: ao } : { type: 'commit', sha: s } }) : ao && c === `repos/${SLUG}/git/tags/${ao}` ? jstr({ sha: ao, object: { type: 'commit', sha: s } }) : (() => { throw new Error(c); })();
   if (c === 'view') return st.ghExists === false ? (() => { throw new Error('404'); })() : jstr({ assets: STAGE_NAMES.map((name) => ({ name })) });
   if (c === 'create') st.ghExists = true; if (c === 'download') { const p = after('--pattern'); wFile(pj(after('--dir'), p), p === TGZ ? tgz : p === `${TGZ}.sha256` ? cs : rFile(bp)); } return '';
  }
  const cwd = opt?.cwd ?? root, env = (opt?.env ?? gitEnv()) as NodeJS.ProcessEnv, run = (a: string[]) => execSync(bin, a, { cwd, env, ...(opt?.encoding ? { encoding: opt.encoding } : {}) });
  return bin === 'git' && args[0] === 'ls-remote' && args[2] === 'origin' && [ORIGIN, ORIGIN.slice(0, -4), `git@github.com:${SLUG}.git`].includes(execSync('git', ['remote', 'get-url', 'origin'], { cwd, env, encoding: 'utf8' }).trim()) ? run(['ls-remote', args[1] ?? '', root, ...args.slice(3)]) : run(args);
 }) as ExecFn;
 const base = { realRoot: root, env: tagEnv }, sOpts = (x: Opts) => ({ ...base, stageDir: mkStage(), filename: TGZ, digests, execFileImpl: mkExec(), ...x });
 return { root, baseCommit, tgz, digests, filename: TGZ, cs, head, tagEnv, mkStage, mkExec, pack: (x: Opts = {}) => rh.packAndStageReleaseArtifacts({ ...base, packageVersion: '0.1.0', execFileImpl: mkExec(), ...x }), stageNpm: (x: Opts = {}) => rh.stagePublishNpmPackage({ packageName: PKG, packageVersion: '0.1.0', fetchImpl: fetch404, ...sOpts(x) }), pubGh: (x: Opts = {}) => rh.publishGitHubRelease({ expectedTag: 'v0.1.0', ...sOpts(x) }), verifyTag: (x: Opts = {}) => rh.verifyReleaseTagAndCommit({ ...base, execFileImpl: mkExec(), ...x }), snapshot: <T>(x: Opts, cb: (s: any) => T) => rh.withImmutablePublicationSnapshot({ realRoot: root, stageDir: mkStage(), filename: TGZ, packageVersion: '0.1.0', digests, ...x }, cb) };
}
let shared: ReturnType<typeof mkRepo> | null = null;
const getRepo = () => (shared ??= mkRepo({ shared: true })), rejectAll = async (r: ReturnType<typeof mkRepo>, re: RegExp) => { throws(() => r.verifyTag(), re); await rejects(r.pack(), re); await rejects(r.stageNpm(), re); };
const checkUnbound = (d: string) => { const f = pj(d, 'k.txt'); wFile(f, 'ok'); throws(() => cleanStage(d), UNBOUND_RE); be(rText(f), 'ok'); }, checkSwappedClean = (d: string) => { const u = swapDir(d), f = pj(d, 'k.txt'); wFile(f, 'ok', M444); throws(() => cleanStage(d), DIR_RE); be(rText(f), 'ok'); u(); };
describe('verify-qualification-bundle & release-helper', () => {
 it('enforces Ed25519 signature and isolates test verifier', () => {
  be(PUB_KEY, '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA6jmLVaHe7WotJ2tGNlITCq+cY7/IsE9nEwZtZ+XpH1w=\n-----END PUBLIC KEY-----\n');
  for (const k of ['', PUB_KEY, PUB_KEY.trim()]) throws(() => mkTestVer(k), /production operator trust anchor/);
  const synth = mkSynth(), stripped = clone(synth); delete stripped.isSyntheticSelfTest; be(synth.isSyntheticSelfTest, true); be(verifyProd(synth, { allowSynthetic: true }).valid, true);
  for (const b of [synth, stripped]) for (const o of [undefined, { allowSynthetic: false }, { requireProductionAttestation: true }]) be(verifyProd(b, o).valid, false);
  for (const k of 'computeQualificationAttestation signQualificationBundle'.split(' ')) be(pv[k], undefined);
  eq(pv.verifyQualificationPayload(clone(UNSIG)), { valid: true, errors: [], payloadSha256: qa(REQ).payloadSha256 }); be(qa(REQ).signatureBase64, undefined); throws(() => incorpSig(REQ, { invalid: true } as any), /signatureBase64/i);
  const badReq = clone(REQ); qa(badReq).packageTarballSha256 = '12'.repeat(32); throws(() => incSig(badReq, SIG), /does not match measured payload/i); throws(() => incorpSig(REQ, SIG), /signature verification failed/i);
  const pc = verifyProd(SIGNED, { ...H_OPT, publicKeyPem: TEST_PUB, trustedPublicKeyPem: TEST_PUB }), { root } = mkRepo(); be(pc.valid, false); match(pc.errors.join('; '), /trusted operator key/);
  throws(() => pv.loadAndVerifyQualificationBundle(root, undefined, { publicKeyPem: TEST_PUB }), /trusted operator key/); eq(tv.verifyBundle(SIGNED, H_OPT), { valid: true, errors: [] });
  const loaded = loadBundle(root), att = qa(loaded.bundle), cwd0 = process.cwd(), bp = wt(root, BREL), badSig = clone(SIGNED); qa(badSig).signatureBase64 = 'A'.repeat(86) + '==';
  be(loaded.verification.valid, true); be(att.interactiveTerminalVerified, true); be(att.publicKeyPem, TEST_PUB); match(att.attestationDigest, /^[0-9a-f]{64}$/);
  for (const [rel, pfx] of [['package.json', undefined], [BREL, QDIR]] as const) { const r = readWt(root, rel, pfx); expectCwd(cwd0); be('resolvedPath' in r, false); be(r.sha256, sha(r.bytes)); expect(r.bytes.length).toBeGreaterThan(0); }
  if (IS_POSIX) { const qd = wt(root, QDIR), mv = allocTmp('mv'), cd0 = process.chdir.bind(process), spy = vi.spyOn(process, 'chdir').mockImplementation(((d: string) => { cd0(d); if (d === cwd0 && !exists(mv)) { rename(qd, mv); mkDir(qd, REC); wFile(pj(qd, BFILE), '{}\n'); } }) as typeof process.chdir); try { throws(() => readWt(root, BREL, QDIR), /path changed/i); expectCwd(cwd0); } finally { spy.mockRestore(); rmDir(qd, RM_RF); if (exists(mv)) rename(mv, qd); } }
  throws(() => readWt(root, 'package.json', QDIR)); expectCwd(cwd0); for (const bad of ['package.json', '../package.json']) throws(() => loadBundle(root, bad));
  for (const [raw, re] of [[`${jstr(stripped)}\n`, undefined], [`${jstr(badSig)}\n`, /signature/i], ['{"a":1,"a":1}', undefined]] as const) { wFile(bp, raw); throws(() => loadBundle(root), re); }
 });
 it('rejects ..stage, symlinks, and extra manifest keys', async () => {
  const r = getRepo(), dot = wt(r.root, '..stage'), dang = `${QDIR}/dangling.json`, ext = mkTmp('f2'), vd = pj(ext, 'vd'), sym = pj(ext, 'sym');
  be(wt(r.root, `${QDIR}/absent.json`, QDIR), pj(r.root, `${QDIR}/absent.json`)); symlink('/outside', pj(r.root, dang));
  try { for (const fn of [() => wt(r.root, dang, QDIR), () => readWt(r.root, dang, QDIR)]) throws(fn, /Symlink is not permitted/i); } finally { unlink(pj(r.root, dang)); }
  throws(() => checkBound(dot, r.root), /inside worktree/i); await rejects(r.pack({ stageDir: dot }), /inside worktree/i); isGone(dot);
  mkDir(vd, { mode: 0o755 }); symlink(vd, sym); throws(() => checkBound(sym, r.root), /symlink/i); throws(() => rh.assertPrivateExternalDirSync(sym, r.root), /symlink/i); if (IS_POSIX) be(lstat(vd).mode & 0o777, 0o755);
  const vf = pj(ext, 'v.txt'), sc = pj(ext, 'clean'), md = pj(ext, 'ms'); wFile(vf, 'x', M444); await r.pack({ stageDir: sc }); symlink(vf, pj(sc, 'lnk'));
  cleanStage(sc); isGone(sc); isHere(vf); if (IS_POSIX) be(lstat(vf).mode & 0o777, 0o444);
  mkDir(md, M700); be((await r.pack({ stageDir: md })).stageDir, rp(md)); const m = readManifest(md, r.root), mf = pj(md, 'release-stage-manifest.json');
  eq(Object.keys(m).sort(), 'checksumFilename digests expectedTag filename githubRepo headCommit packageName packageVersion qualificationBundleSha256 schemaVersion'.split(' ')); be(m.githubRepo, SLUG);
  chmod(mf, 0o600); wFile(mf, `${jstr({ ...m, stageDir: '/tmp/evil' })}\n`, M444); throws(() => readManifest(md, r.root), /unexpected key "stageDir"/i);
 });
 it('packs outside worktree without tokens or scripts', async () => {
  const r = getRepo(), st: MockState = {}, ks = 'GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN NPM_TOKEN ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL'.split(' ');
  const p = await r.pack({ stageDir: allocTmp(), execFileImpl: r.mkExec(st), env: { ...r.tagEnv, ...toEnv(ks, 'https://sec.ex') } });
  expect(st.packArgs).toContain('--ignore-scripts'); for (const k of ks) be(st.packEnv?.[k], undefined);
  isGone(wt(r.root, 'release-dist')); be(gitIn(r.root, 'status', '--porcelain'), ''); eq(p.digests, r.digests); be(rText(p.checksumPath), r.cs);
 });
 it('binds npm stage publish to canonical registry', async () => {
  throws(() => rh.assertCanonicalNpmRegistryUrl('https://evil.ex', 'test'));
  for (const bad of [{ publishRegistry: 'https://npm.pkg.github.com' }, { publishConfig: { '@msn-control:registry': 'https://evil.ex' } }, { npmrc: 'registry=https://evil.ex/\n' }, { npmrc: '@msn-control:registry=https://evil.ex\n' }]) throws(() => mkRepo(bad).verifyTag(), /registry/i);
  throws(() => mkRepo({ publishConfig: { customField: 'x' } }).verifyTag(), /Unsupported publishConfig key/i);
  const br = mkRepo(), np = wt(br.root, '.npmrc'); mkDir(np); throws(() => br.verifyTag(), /\.npmrc/i); rmdir(np); symlink('missing', np); throws(() => br.verifyTag(), /\.npmrc/i); unlink(np);
  if (IS_POSIX && typeof process.getuid === 'function' && process.getuid() !== 0) { wFile(np, `registry=${REG}/\n`, { mode: 0o000 }); try { throws(() => br.verifyTag(), /EACCES|permission denied/i); } finally { chmod(np, 0o600); unlink(np); } }
  const r = getRepo(), st: MockState = {}; be((await r.stageNpm({ execFileImpl: r.mkExec(st) })).action, 'staged-publish');
  const pub = st.pub, pe = pub?.env; ne(pub?.cwd, r.root); expect(pub?.args).toEqual(expect.arrayContaining(['--registry', REG, `--@msn-control:registry=${REG}`, '--userconfig', '--globalconfig']));
  be(pe?.npm_config_registry, REG); ok(pe?.npm_config_userconfig); ok(pe?.npm_config_globalconfig); ne(pe?.npm_config_globalconfig, pe?.npm_config_userconfig);
  r.snapshot({}, ({ snapshotDir: cwd, userNpmrcPath: u, globalNpmrcPath: g }) => { ne(u, g); be(execSync(process.execPath, [NPM_CLI, 'config', 'get', 'registry', '--userconfig', u, '--globalconfig', g], { cwd, env: { ...gitEnv(), npm_config_userconfig: u, npm_config_globalconfig: g }, encoding: 'utf8' }).trim(), `${REG}/`); });
 });
 it('strips GIT_* env and enforces worktree/origin', () => {
  const r = mkRepo(), og = wt(getRepo().root, '.git'), gRe = /Git worktree boundary mismatch/i, mk = wt(r.root, '.git/commondir'); vi.stubEnv('GIT_DIR', og); vi.stubEnv('GIT_WORK_TREE', TMP);
  try { const s = mkGitEnv({ ...process.env, GIT_INDEX_FILE: '/tmp/i', GIT_OBJECT_DIRECTORY: '/tmp/o' }); for (const k of 'GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY'.split(' ')) be(s[k], undefined); be(s.GIT_CONFIG_NOSYSTEM, '1'); be(s.GIT_OPTIONAL_LOCKS, '0'); be(r.verifyTag({ env: { ...r.tagEnv, GIT_DIR: og, GIT_WORK_TREE: TMP } }).headCommit, r.head); } finally { vi.unstubAllEnvs(); }
  throws(() => r.verifyTag({ realRoot: wt(r.root, 'scripts') }), gRe); wFile(mk, '..\n'); try { throws(() => r.verifyTag(), gRe); } finally { unlink(mk); }
  throws(() => r.verifyTag({ execFileImpl: ((b: string, a: string[], o?: any) => b === 'git' && a[0] === 'rev-parse' && a[1] === '--git-common-dir' ? `${og}\n` : r.mkExec()(b, a, o)) as ExecFn }), gRe);
  gitIn(r.root, 'remote', 'set-url', 'origin', 'https://github.com/attacker/other.git'); throws(() => r.verifyTag(), /Origin remote URL/i); gitIn(r.root, 'remote', 'remove', 'origin'); throws(() => r.verifyTag());
 });
 it('binds GitHub release to canonical repo and tag', () => {
  be(parseSlug({ repository: { type: 'git', url: PKG_URL } }), SLUG); be(parseSlug({ repository: 'git@github.com:voyager163/missionspec.git' }, { [K_REPO]: 'Voyager163/MissionSpec' }), SLUG);
  for (const [p, e, re] of [[{}, undefined, /repository/i], [{ repository: { url: 'https://gitlab.com/voyager163/missionspec.git' } }, undefined, /github\.com/i], [{ repository: PKG_URL }, { [K_REPO]: 'attacker/other' }, /GITHUB_REPOSITORY/]] as const) throws(() => parseSlug(p, e), re);
  const r = getRepo(), bad: MockState = { ghExists: false, remSha: 'f'.repeat(40) }, ks = 'GH_REPO GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GITHUB_API_URL GITHUB_SERVER_URL'.split(' '), st: MockState = { ghExists: false, tagObj: '12'.repeat(20) };
  throws(() => r.verifyTag({ env: { ...r.tagEnv, [K_REPO]: 'attacker/other' } }), /GITHUB_REPOSITORY/); throws(() => r.pubGh({ env: { ...r.tagEnv, GH_TOKEN: 'tok', GH_REPO: 'attacker/hijack' }, execFileImpl: r.mkExec(bad) }), /GitHub tag voyager163\/missionspec@v0\.1\.0/);
  be(bad.ghLog?.some((c) => c.args[0] === 'release' && c.args[1] === 'create'), false); eq(r.pubGh({ env: { ...r.tagEnv, [K_REPO]: SLUG, GH_TOKEN: 'tok', ...toEnv(ks, 'https://ghe.evil') }, execFileImpl: r.mkExec(st) }), { action: 'created', tag: 'v0.1.0' });
  let relN = 0; for (const c of st.ghLog ?? []) { if (c.args[0] === 'release') { relN++; const i = c.args.indexOf('--repo'); expect(i).toBeGreaterThan(1); be(c.args[i + 1], SLUG); } be(c.env?.GH_TOKEN, 'tok'); be(c.env?.GH_HOST, 'github.com'); ok(c.env?.GH_CONFIG_DIR); for (const k of [K_REPO, ...ks]) be(c.env?.[k], undefined); } expect(relN).toBeGreaterThanOrEqual(5);
 });
 it('atomically stages artifacts on failure/retry (F-006)', async () => {
  const r = getRepo(), sd = allocTmp('retry'); let corrupt = true;
  const ex = ((b: string, a: string[], o?: any) => b === 'npm' && a[0] === 'pack' ? (wFile(pj(a[a.indexOf('--pack-destination') + 1] ?? '', r.filename), corrupt ? 'bad' : r.tgz), jstr([{ filename: r.filename }])) : r.mkExec()(b, a, o)) as ExecFn;
  await rejects(r.pack({ stageDir: sd, execFileImpl: ex }), /Qualification bundle mismatch/i); isGone(sd); corrupt = false;
  const p = await r.pack({ stageDir: sd, execFileImpl: ex }), bd = mkTmp('bd', 0o755), dst = allocTmp('dst'); be(p.stageDir, rp(sd)); isHere(p.tarballPath);
  cpFile(p.tarballPath, pj(bd, r.filename)); symlink(p.checksumPath, pj(bd, 'z.sha256')); throws(() => prepDl(bd, dst, r.root), /Symlink is not permitted/i); throws(() => prepDl(sd, dst, r.root, { [K_CAND]: 'f'.repeat(40) }), /CANDIDATE_COMMIT_SHA/);
  isGone(dst); isGone(`${dst}.lock`); prepDl(sd, dst, undefined, { RELEASE_WORKTREE_ROOT: r.root, [K_CAND]: r.head, [K_BASE]: r.head }); be(readManifest(dst, r.root).filename, r.filename);
 });
 it('rejects tag disagreements and bad CLI args early', async () => {
  const r = getRepo(), sd = r.mkStage(), st: MockState = { ghExists: true, ghCalls: 0 }, ex = r.mkExec(st), bads = [['--step'], ['--step', 'invalid'], ['--step', '--foo'], ['--step', 'pack', '--step', 'stage-npm']];
  throws(() => r.pubGh({ expectedTag: 'v0.9.9', stageDir: sd, execFileImpl: ex }), /expectedTag/); throws(() => r.pubGh({ env: { INPUT_RELEASE_TAG: 'v0.2.0', [K_SHA]: r.head }, stageDir: sd, execFileImpl: ex }), /Release tag/);
  be(st.ghCalls, 0); eq(r.pubGh({ stageDir: sd, execFileImpl: ex }), { action: 'verified-existing', tag: 'v0.1.0' }); expect(st.ghCalls).toBeGreaterThan(0);
  eq(parseArgs([]), { step: undefined }); for (const s of 'pack stage-npm publish-github'.split(' ')) eq(parseArgs(['--step', s]), { step: s });
  for (const a of bads) throws(() => parseArgs(a), /--step/); throws(() => parseArgs(['--unknown']), /Unknown CLI arguments/);
  let calls = 0; const cnt = (() => { calls += 1; return ''; }) as unknown as ExecFn; for (const argv of [...bads.slice(0, 2), ['--unknown']]) await rejects(runWf({ argv, execFileImpl: cnt })); be(calls, 0);
 });
 it('runs multi-step workflow and rebinds HTTP 200', async () => {
  const r = mkRepo(), dl = allocTmp('dl'), sd = allocTmp('steps'), ex = r.mkExec({ ghExists: false }), step = (s: string, env: NodeJS.ProcessEnv, x = {}) => runWf({ worktreeRoot: r.root, env, step: s, execFileImpl: ex, ...x });
  eq((await step('pack', { ...r.tagEnv, RELEASE_STAGE_DIR: dl })).packed?.digests, r.digests); prepDl(dl, sd, r.root); const env = { ...r.tagEnv, RELEASE_STAGE_DIR: sd }, body = jstr({ name: PKG, version: '0.1.0', dist: { shasum: r.digests.sha1, integrity: r.digests.integrity } }), unp = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0' };
  be((await step('stage-npm', env, { fetchImpl: fetch404 })).npmResult?.action, 'staged-publish'); eq((await step('publish-github', env)).githubResult, { action: 'created', tag: 'v0.1.0' });
  be((await r.stageNpm({ env: unp, stageDir: sd, execFileImpl: ex, fetchImpl: mockFetch(body) })).action, 'verified-existing');
  await rejects(r.stageNpm({ env: unp, stageDir: sd, execFileImpl: ex, fetchImpl: (async () => { commitFile(r.root, 'D.md', 'x\n', 'retag'); gitIn(r.root, 'tag', '-f', 'v0.1.0'); return new Response(body, { status: 200 }); }) as typeof fetch }), /drifted/i);
 });
 it('enforces provenance SHA, redaction, and gitShowSha256', async () => {
  const wf = rText(wt(repoTop, '.github/workflows/release.yml', '.github/workflows')), js = /node -e '([\s\S]*?)'/.exec(wf)?.[1] ?? '', r = mkRepo(), ex = r.mkExec({ ghExists: false }), out = pj(mkTmp('gh'), 'o.txt'); wFile(out, '');
  expect(wf).not.toMatch(/^\s*push\s*:/m); match(wf, /^\s*workflow_dispatch\s*:/m); noSub(wf, '--is-ancestor'); be(wf.match(/if:\s*github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/develop'/g)?.length, 4);
  const runJs = (DEVELOP_SHA: string, pipe?: boolean) => execSync(process.execPath, ['-e', js], { cwd: r.root, env: { ...gitEnv(), INPUT_RELEASE_TAG: 'v0.1.0', DEVELOP_SHA, GITHUB_OUTPUT: out }, ...(pipe ? { stdio: 'pipe' } : {}) });
  await rejects(runWf({ env: { RELEASE_WORKTREE_ROOT: '   ' }, step: 'pack', execFileImpl: ex }), /Invalid RELEASE_WORKTREE_ROOT/); runJs(r.head); be(rText(out), `release_tag=v0.1.0\ncandidate_sha=${r.head}\ntrusted_workflow_sha=${r.head}\n`);
  const eEnv = { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', [K_SHA]: r.head, INPUT_RELEASE_TAG: 'v0.1.0', [K_CAND]: r.head, [K_BASE]: r.head, RELEASE_STAGE_DIR: allocTmp() }, run = (s: string, x = {}) => runWf({ worktreeRoot: r.root, env: eEnv, step: s, execFileImpl: ex, ...x });
  be(r.verifyTag({ env: eEnv, execFileImpl: ex }).headCommit, r.head); eq((await run('pack')).packed?.digests, r.digests); be((await run('stage-npm', { fetchImpl: fetch404 })).npmResult?.action, 'staged-publish'); eq((await run('publish-github')).githubResult, { action: 'created', tag: 'v0.1.0' });
  const tip = commitFile(r.root, 'P.md', 'x\n', 'adv'); throws(() => runJs(tip, true), /develop has advanced past the release tag/i); gitIn(r.root, 'checkout', '--orphan', 'unrev'); const orph = commitFile(r.root, 'U.txt', 'x\n', 'orph'); gitIn(r.root, 'checkout', '--force', '--detach', r.head);
  for (const [k, v] of [[K_CAND, ''], [K_BASE, 'bad'], [K_SHA, 'bad'], [K_CAND, tip], [K_SHA, tip], [K_BASE, tip], [K_BASE, orph]] as const) { const env = { ...eEnv, [k]: v }, re = new RegExp(v === '' || v === 'bad' ? `Invalid ${k}` : k); throws(() => r.verifyTag({ env, execFileImpl: ex }), re); await rejects(r.stageNpm({ env, execFileImpl: ex }), re); }
  const bRe = /ENOENT|v1-qualification-bundle\.json/i, s1 = r.mkStage(), s2 = r.mkStage(), bf = pj(s2, BFILE); chmod(pj(s1, BFILE), 0o600); unlink(pj(s1, BFILE)); throws(() => r.snapshot({ stageDir: s1 }, () => 1), bRe); await rejects(r.stageNpm({ stageDir: s1, execFileImpl: ex }), bRe);
  chmod(bf, 0o600); wFile(bf, `${rText(bf)}\n`, M444); for (const fn of [() => r.snapshot({ stageDir: s2 }, () => 1), () => r.pubGh({ stageDir: s2, execFileImpl: ex })]) throws(fn, /Staged qualification bundle digest mismatch/i);
  const sec = 'https://u:SUPER_SECRET_888@evil.ex/', noLeak = (fn: () => unknown, re: RegExp) => { const t = msgOf(fn); match(t, re); noSub(t, 'SUPER_SECRET'); };
  for (const fn of [() => rh.normalizeRegistryUrl(sec, 'publishConfig.registry'), () => mkRepo({ publishRegistry: sec }).verifyTag()]) noLeak(fn, /Invalid or non-canonical npm registry configured in publishConfig\.registry/);
  noLeak(() => mkRepo({ npmrc: `//registry.npmjs.org/:_authToken=npm_SUPER_SECRET_999\n` }).verifyTag(), /Disallowed registry or auth setting in \.npmrc at line 1/);
  const rawBin = Buffer.from([0xff, 0xfe, 0xfd]), gotSha = rh.gitShowSha256((() => rawBin) as unknown as ExecFn, r.root, ['show', 'HEAD:bin']); be(gotSha, sha(rawBin)); ne(gotSha, sha(Buffer.from('\ufffd\ufffd\ufffd')));
 });
 it('validates tar entries, PAX, EOF, and manifest', async () => {
  eq(extractManifest(BASE_TGZ), BASE_PKG);
  const good = BASE_JSON, evil = '{"name":"@evil/p","version":"0.1.0"}\n', te = (name: string, content: string | Buffer = '', typeflag?: string): TarSpec => ({ name, content, ...(typeflag ? { typeflag } : {}) }), pte = (s: string, c: string | Buffer = '', t?: string) => te(`package/${s}`, c, t), pkgE = te(TAR_PKG, good), tarRe = /Tarball package\/package\.json mismatch/i, badTar = (es: TarSpec[], re?: RegExp) => throws(() => extractManifest(buildTgz(es)), re);
  eq(extractManifest(buildTgz([pte('', '', '5'), te('PaxHeader/p', pax('path', TAR_PKG) + pax('mtime', '1'), 'x'), pte('s.json', good)])), BASE_PKG); throws(() => extractManifest(Buffer.from('bad')), /gzip/i);
  const raw = zlib.gunzipSync(BASE_TGZ).subarray(0, -1024), nz = Buffer.alloc(512); nz[7] = 1; throws(() => extractManifest(zlib.gzipSync(raw)), /Invalid tar trailer/i);
  for (const tail of [Buffer.alloc(512), Buffer.concat([Buffer.alloc(1024), nz])]) throws(() => extractManifest(zlib.gzipSync(Buffer.concat([raw, tail]))), /Invalid tar EOF block/i);
  badTar([pte('README.md', 'x')], /Missing package\/package\.json/i); badTar([te(TAR_PKG, '', '2')], /typeflag/i);
  for (const dup of [[pkgE, te(TAR_PKG, evil)], [pkgE, pte('PACKAGE.JSON', evil)], [pte('Readme.md', 'a'), pte('readme.md', 'b'), pkgE]]) badTar(dup, /Duplicate .* entry in tarball/i);
  for (const [k, v] of [['linkpath', 'package/evil'], ['size', '10']] as const) badTar([te('PaxHeader/k', pax(k, v), 'x'), pkgE], /Unsupported PAX key/i);
  for (const es of [[pte('./package.json', evil), pkgE], [pkgE, pte('./package.json', evil)], [pte('../package/package.json', evil)], [pte('/package.json', good)], [te('package//', '', '5')], [te('other/package.json', good)], [te('PaxHeader/g', pax('mtime', '1'), 'g')], [te('PaxHeader/l', `99 path=${TAR_PKG}\n`, 'x'), pkgE], [pte('c', 'f'), pte('c/n.js', 'x'), pkgE], [pte('c/n.js', 'x'), pte('c', 'f'), pkgE]]) badTar(es);
  await rejectAll(mkRepo({ bundlePatch: { packageName: '@evil/p' } }), /Qualification bundle mismatch/i);
  for (const ov of [{ name: '@evil/p' }, { publishConfig: { tag: 'next' } }, { bin: { missionspec: 'bin/e.js' } }, { private: true }]) { const br = mkRepo({ tarballBytes: buildTgz([te(TAR_PKG, `${jstr({ ...BASE_PKG, ...ov })}\n`)]) }); await rejects(br.pack(), tarRe); await rejects(br.stageNpm(), tarRe); }
  const vr = getRepo(), vs = vr.mkStage(); let n = 0; const cf = (async () => (n++, new Response('', { status: 404 }))) as typeof fetch;
  await rejects(vr.stageNpm({ packageName: '@evil/o', stageDir: vs, fetchImpl: cf }), /Explicit packageName/); await rejects(vr.stageNpm({ packageVersion: '9.9.9', stageDir: vs, fetchImpl: cf }), /expectedTag|packageVersion/);
  be(n, 0); be((await vr.stageNpm({ stageDir: vs })).registryUrl, `${REG}/${encodeURIComponent(PKG)}/0.1.0`);
 });
 it('preserves non-empty dirs and serializes .reclaim', async () => {
  const r = getRepo(), od = mkTmp('f4'), cre = /Concurrent release staging lock is already held/, sd = allocTmp('f5'), bx = r.mkExec();
  wFile(pj(od, 'o.tgz'), 'k'); await rejects(r.pack({ stageDir: od }), EMPTY_RE); be(rText(pj(od, 'o.tgz')), 'k'); wFile(`${sd}.lock`, DEAD_LK, M600); let locked = false;
  const rec = await r.pack({ stageDir: sd, execFileImpl: ((b: string, a: string[], o?: any) => { if ((b === 'npm' || b === 'git') && exists(`${sd}.lock`) && JSON.parse(rText(`${sd}.lock`)).pid === process.pid) locked = true; return bx(b, a, o); }) as ExecFn });
  be(locked, false); be(rec.stageDir, rp(sd)); isGone(`${sd}.lock`); isGone(`${sd}.lock.reclaim`); await rejects(r.pack({ stageDir: sd, execFileImpl: bx }), EMPTY_RE);
  const withLk = async (raw: string, fn: (d: string, lp: string) => Promise<void> | void) => { const d = allocTmp('lk'), lp = `${d}.lock`; wFile(lp, raw, M600); try { await fn(d, lp); } finally { rmDir(`${lp}.reclaim`, RM_RF); rmDir(lp, { force: true }); } };
  for (const raw of ['', '{"pid":', 'locked\n', LIVE_LK]) await withLk(raw, async (d, lp) => { await rejects(r.pack({ stageDir: d, execFileImpl: bx }), cre); be(rText(lp), raw); isGone(`${lp}.reclaim`); });
  await withLk(DEAD_LK, (d, lp) => { mkDir(`${lp}.reclaim`, M700); throws(() => lockStage(d, r.root), cre); be(rText(lp), DEAD_LK); });
  await withLk(DEAD_LK, (d, lp) => { let saw = false; const rel = lockStage(d, r.root, { onStaleLockObserved: ({ reclaimDir }: { reclaimDir: string }) => { saw = lstat(reclaimDir).isDirectory(); throws(() => lockStage(d, r.root), cre); } }); try { be(saw, true); isGone(`${lp}.reclaim`); const h = rText(lp); be(JSON.parse(h).pid, process.pid); throws(() => lockStage(d, r.root), cre); be(rText(lp), h); } finally { rel(); } isGone(lp); });
  await withLk(DEAD_LK, (d, lp) => { throws(() => lockStage(d, r.root, { onStaleLockObserved: () => { unlink(lp); wFile(lp, LIVE_LK, M600); } }), cre); be(rText(lp), LIVE_LK); isGone(`${lp}.reclaim`); });
 });
 it('binds stage cleanup to parent/dir inodes (F-008)', async () => {
  const r = getRepo(), cwd0 = process.cwd(), cr = mkTmp('f8c');
  for (const failPack of [true, false]) { const box = mkTmp('f8'), sp = pj(box, 'p'); mkDir(sp, M700); let s1 = '', s2 = ''; await rejects(r.pack({ stageDir: pj(sp, 'out'), execFileImpl: ((b: string, a: string[], o?: any) => { if (b === 'npm' && a[0] === 'pack') { const leaf = lsDir(sp).find((x) => x.startsWith('.missionspec-stage-build-'))!; ok(leaf); rename(sp, pj(box, 'o')); mkDir(sp, M700); const sub = pj(sp, leaf, 's'); mkDir(path.dirname(sub), M700); mkDir(sub, M700); s1 = pj(sp, leaf, 'a'); s2 = pj(sub, 'b'); wFile(s1, 'r', M444); wFile(s2, 'n'); if (failPack) throw new Error('x'); } return r.mkExec()(b, a, o); }) as ExecFn }), PAR_RE); expectCwd(cwd0); be(rText(s1), 'r'); be(rText(s2), 'n'); }
  checkSwappedClean((await r.pack({ stageDir: pj(mkTmp('f8d'), 'c') })).stageDir); expectCwd(cwd0); r.snapshot({}, (s) => checkSwappedClean(s.snapshotDir));
  const p2 = await r.pack({ stageDir: pj(cr, 'ok') }), p3 = await r.pack({ stageDir: pj(cr, 'e1') }), p4 = await r.pack({ stageDir: pj(cr, 'e2') });
  mkDir(pj(p2.stageDir, 'n/d'), { recursive: true, mode: 0o700 }); wFile(pj(p2.stageDir, 'n/d/r'), 'ro', M444); cleanStage(p2.stageDir); isGone(p2.stageDir);
  rmDir(p3.stageDir, RM_RF); expect(() => cleanStage(p3.stageDir)).not.toThrow(); swapDir(cr); throws(() => cleanStage(p4.stageDir), PAR_RE); expectCwd(cwd0);
 });
 it('enforces packageJsonSha256 and headOid ancestry (F-011)', async () => {
  const r0 = getRepo(), onRef = (a: string[], f: string) => ({ root, baseCommit }: { root: string; baseCommit: string }) => { gitIn(root, 'checkout', ...a); const headOid = commitFile(root, f, 'x\n', f); gitIn(root, 'checkout', '--force', '--detach', baseCommit); return { headOid }; };
  ne(r0.baseCommit, r0.head); be(r0.verifyTag().headCommit, r0.head); await rejectAll(mkRepo({ bundlePatch: { packageJsonSha256: sha('bad') } }), /packageJsonSha256/i);
  for (const [a, f] of [[['-b', 'side'], 'S.txt'], [['--orphan', 'unrel'], 'O.txt']] as const) await rejectAll(mkRepo({ beforeBundleCommit: onRef([...a], f) }), /not an ancestor/i);
 });
 it('refuses unbound cleanup and pins stage writes (F-004, F-005)', async () => {
  const r = getRepo(), cwd0 = process.cwd(), wtP = wt(r.root, 'pw'), extU = mkTmp('u'), notes = mkTmp('n'), box = mkTmp('f5'), pDir = pj(box, 'p'); mkDir(wtP, M700); mkDir(pDir, M700);
  try { checkUnbound(wtP); } finally { rmDir(wtP, RM_RF); }
  checkUnbound(extU); wFile(pj(notes, 'notes.txt'), 'notes'); await rejects(r.pack({ stageDir: notes }), EMPTY_RE); be(rText(pj(notes, 'notes.txt')), 'notes');
  throws(() => writeStage(extU, 'evil.txt', 'x'), /Refusing unbound stage directory/i); isGone(pj(extU, 'evil.txt'));
  const { stageDir: sd } = await r.pack({ stageDir: pj(pDir, 's') }), extS = mkTmp('s'); for (const x of lsDir(sd)) cpFile(pj(sd, x), pj(extS, x));
  be((await runWf({ worktreeRoot: r.root, env: { ...r.tagEnv, RELEASE_STAGE_DIR: extS }, step: 'stage-npm', execFileImpl: r.mkExec(), fetchImpl: fetch404 })).npmResult?.action, 'staged-publish');
  throws(() => cleanStage(extS), UNBOUND_RE); isHere(pj(extS, r.filename));
  const undo = swapDir(sd); for (const fn of [() => writeStage(sd, 'x.txt', 'p'), () => rh.readRegularFileBytesNoFollowSync(sd, r.filename)]) throws(fn, DIR_RE);
  expectCwd(cwd0); eq(lsDir(sd), []); undo(); swapDir(pDir); mkDir(sd, M700); throws(() => writeStage(sd, 'y.txt', 'p'), PAR_RE); expectCwd(cwd0); eq(lsDir(sd), []);
 });
 it('journals stage replacement and recovers crashes (F-012)', async () => {
  const r = getRepo(), box = mkTmp('f12'), sd = pj(box, 'ex'), rSd = pj(box, 'rb'), rBk = '.missionspec-stage-prev-9-1', fNx = '.missionspec-stage-build-9-ok', fBk = '.missionspec-stage-prev-9-2', fSd = pj(box, 'fw');
  mkDir(sd, M700); const ino0 = lstat(sd).ino; let saw = false;
  await rejects(r.pack({ stageDir: sd, hooks: { onAfterStageBackupRename: ({ finalDir, backupLeaf, journalLeaf }: any) => { saw = !exists(finalDir) && exists(pj(box, backupLeaf)) && exists(pj(box, journalLeaf)); throw new Error('crash'); } } }), /crash/);
  be(saw, true); isHere(sd); be(lstat(sd).ino, ino0); isGone(`${sd}.replace-journal.json`); isGone(`${sd}.lock`); be((await r.pack({ stageDir: sd })).stageDir, rp(sd));
  const wJ = (finalLeaf: string, backupLeaf: string, nextLeaf: string) => wFile(pj(box, `${finalLeaf}.replace-journal.json`), `${jstr({ version: 1, finalLeaf, backupLeaf, nextLeaf })}\n`, M600);
  mkDir(pj(box, rBk), M700); wFile(`${rSd}.lock`, DEAD_LK, M600); wJ('rb', rBk, '.missionspec-stage-build-9-gone');
  be((await r.pack({ stageDir: rSd })).stageDir, rp(rSd)); isGone(pj(box, rBk)); isGone(`${rSd}.replace-journal.json`);
  await r.pack({ stageDir: pj(box, fNx) }); mkDir(pj(box, fBk), M700); wJ('fw', fBk, fNx); rh.recoverStageReplaceJournalSync(fSd, r.root);
  isHere(fSd); isGone(pj(box, fBk)); isGone(pj(box, fNx)); isGone(`${fSd}.replace-journal.json`); be(readManifest(fSd, r.root).filename, r.filename);
 });
});
