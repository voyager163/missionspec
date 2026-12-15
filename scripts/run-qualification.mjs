import { Buffer } from 'node:buffer';
import { ChildProcess, execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
const [ENV_SNAP, ENV_SNAP_DIR, ENV_ROOT, ENV_HASH, ENV_PATH, ENV_PATHEXT] = ['EXECUTING_HARNESS_SNAPSHOT', 'BOOTSTRAP_SNAPSHOT_DIR', 'QUALIFICATION_WORKTREE_ROOT', 'MEASURED_HARNESS_SHA256', 'INITIAL_ENV_PATH', 'INITIAL_ENV_PATHEXT'].map((s) => `MISSIONSPEC_${s}`);
const INITIAL_ENV_PATH = process.env[ENV_PATH] ?? process.env.PATH ?? '', INITIAL_ENV_PATHEXT = process.env[ENV_PATHEXT] ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD';
const PACKAGE_NAME = '@msn-control/missionspec', ALL_FAMILIES = 'copilot,codex,claude', EXEC_MODE = 'cli-adapter-simulation';
const RUNTIME_REL = '.missionspec/.runtime', CHANGES_REL = '.missionspec/changes', QUAL_DIR_REL = 'docs/qualification', QUAL_TARGET = 'qualification-bundle';
const POPULATE_STG_REL = `${RUNTIME_REL}/populate-staging`, JOURNALS_REL = `${RUNTIME_REL}/journals`;
const HARNESS_REL = 'scripts/run-qualification.mjs', VERIFY_BUNDLE_REL = 'scripts/verify-qualification-bundle.mjs';
const REQUEST_REL = `${RUNTIME_REL}/unsigned-qualification-signing-request.json`, BUNDLE_REL = `${QUAL_DIR_REL}/v1-qualification-bundle.json`;
const OP_WRITE_REQ = 'write-qualification-signing-request', OP_APPLY_SIG = 'incorporate-qualification-signature';
const GIT_ENV_ALLOWLIST = 'PATH HOME USER LOGNAME SHELL TMPDIR TMP TEMP LANG LC_ALL TERM SYSTEMROOT COMSPEC WINDIR PATHEXT APPDATA LOCALAPPDATA USERPROFILE'.split(' ');
const O_RDONLY_NOFOLLOW = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0), O_DIR_NOFOLLOW = O_RDONLY_NOFOLLOW | (fs.constants.O_DIRECTORY ?? 0), O_CREAT_EXCL_NOFOLLOW = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
const CHANGE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, HEX_40_RE = /^[0-9a-f]{40}$/, HEX_64_RE = /^[0-9a-f]{64}$/;
const NULL_GIT_CFG = process.platform === 'win32' ? 'NUL' : '/dev/null', nativeRealpath = fs.realpathSync.native;
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isValidHex64 = (v) => typeof v === 'string' && HEX_64_RE.test(v), isNonRepeatedHex64 = (v) => isValidHex64(v) && !/^([0-9a-f])\1{63}$/.test(v);
const sameStringArray = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
const pickDevIno = (st) => ({ dev: st.dev, ino: st.ino }), fail = (msg) => { throw new Error(msg); }, assert = (cond, msg = 'Assertion failed.') => { if (!cond) throw new Error(msg); };
const sha256Hex = (val) => crypto.hash('sha256', val, 'hex');
async function withTempEnv(patch, fn) {
 const saved = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
 Object.assign(process.env, patch);
 try { return await fn(); } finally { for (const [key, val] of Object.entries(saved)) if (val === undefined) delete process.env[key]; else process.env[key] = val; }
}
const getEnvCaseInsensitive = (env, key) => {
 if (!isPlainObject(env)) return undefined;
 if (process.platform !== 'win32') return typeof env[key] === 'string' ? env[key] : env[key] === undefined ? undefined : null;
 const hits = Object.entries(env).filter(([k]) => k.toUpperCase() === key.toUpperCase());
 return !hits.length ? undefined : hits.every(([, v]) => typeof v === 'string' && v === hits[0][1]) ? hits[0][1] : null;
};
const hasEnvVal = (envMap, key, expected) => getEnvCaseInsensitive(envMap, key) === expected;
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: NULL_GIT_CFG, GIT_ATTR_NOSYSTEM: '1' });
const cjsRequire = createRequire(import.meta.url), cjsChildProcess = cjsRequire('node:child_process');
const origChildProcessMethods = new Map('execFile spawn exec fork execFileSync spawnSync execSync'.split(' ').map((k) => [k, cjsChildProcess[k]])), origProtoSpawn = ChildProcess.prototype.spawn;
let activeLaunchAuditContext = null;
(() => {
 const cloneEnv = (obj) => (isPlainObject(obj) ? Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) : {});
 const toCwd = (c) => (c instanceof URL ? fileURLToPath(c) : typeof c === 'string' && c ? path.resolve(c) : process.cwd());
 const mkLaunch = (f) => ({ effectiveFile: '', args: [], effectiveArgs: null, effectiveCwd: '', shell: false, shellExplicitlyFalse: false, protoSpawnObserved: false, stdout: '', stderr: '', ...f });
 ChildProcess.prototype.spawn = function (opts) {
  const ctx = activeLaunchAuditContext;
  if (!ctx) return origProtoSpawn.call(this, opts);
  const file = String(opts?.file ?? ''), args = Array.isArray(opts?.args) ? opts.args.slice(1).map(String) : [], cwd = toCwd(opts?.cwd);
  const effectiveEnv = Array.isArray(opts?.envPairs) ? Object.fromEntries(opts.envPairs.filter((p) => typeof p === 'string' && p.indexOf('=') > 0).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])) : cloneEnv(process.env);
  if (ctx.activeWrapperEntry) { Object.assign(ctx.activeWrapperEntry, { protoSpawnObserved: true, effectiveFile: file, effectiveArgs: args, effectiveEnv, effectiveCwd: cwd }); ctx.activeWrapperEntry = null; }
  else ctx.launches.push(mkLaunch({ method: 'ChildProcess.prototype.spawn', file, effectiveFile: file, args, effectiveArgs: args, effectiveEnv, cwd, effectiveCwd: cwd, protoSpawnObserved: true }));
  return origProtoSpawn.call(this, opts);
 };
 for (const [method, orig] of origChildProcessMethods) {
  const noArgs = method === 'exec' || method === 'execSync', isSync = method.endsWith('Sync');
  const wrapped = function (...a) {
   const ctx = activeLaunchAuditContext;
   if (!ctx) return orig.apply(this, a);
   const maybe = noArgs ? [] : a[1], rawOpts = noArgs ? a[1] : Array.isArray(maybe) ? a[2] : maybe, opts = isPlainObject(rawOpts) ? rawOpts : undefined;
   const args = Array.isArray(maybe) ? maybe.map(String) : [], effectiveEnv = cloneEnv(opts?.env === undefined ? process.env : opts.env), shell = noArgs || Boolean(opts?.shell), file = String(a[0] ?? ''), cwd = toCwd(opts?.cwd);
   const rec = mkLaunch({ method, file, effectiveFile: isSync && !shell ? file : '', args, effectiveArgs: isSync && !shell ? [...args] : null, effectiveEnv, cwd, effectiveCwd: isSync && !shell ? cwd : '', shell, shellExplicitlyFalse: opts?.shell === false });
   ctx.launches.push(rec);
   if (method === 'execFile') for (const idx of [2, 3]) if (typeof a[idx] === 'function') { const cb = a[idx]; a[idx] = function (e, o, er) { rec.stdout = String(o ?? ''); rec.stderr = String(er ?? ''); return cb.call(this, e, o, er); }; break; }
   if (!isSync) ctx.activeWrapperEntry = rec;
   try { return orig.apply(this, a); } finally { if (!isSync) ctx.activeWrapperEntry = null; }
  };
  if (method === 'execFile' || method === 'exec') wrapped[promisify.custom] = (...a) => { const { promise, resolve, reject } = Promise.withResolvers(); promise.child = wrapped(...a, (e, stdout, stderr) => (e !== null ? (Object.assign(e, { stdout, stderr }), reject(e)) : resolve({ stdout, stderr }))); return promise; };
  cjsChildProcess[method] = wrapped;
 }
 syncBuiltinESMExports();
})();
const assertStrictlyOutsideDirSync = (baseDir, cand, label = 'dir') => { const rel = path.relative(nativeRealpath(baseDir), nativeRealpath(cand)); assert(Boolean(rel) && (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)), `${label} must be strictly outside.`); };
export const assertStrictlyOutsideWorktreeSync = (root, cand, label) => assertStrictlyOutsideDirSync(root, cand, label);
const assertStrictlyInsideDirSync = (baseAbs, targetReal) => { const rel = path.relative(baseAbs, targetReal); assert(Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)); };
const stHasBadLink = (st) => st.isSymbolicLink() || st.nlink !== 1;
const assertSingleBasename = (name) => (assert(typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !/[\0/\\]/.test(name) && !(process.platform === 'win32' && name.includes(':'))), name);
const isIgnorableDirFsyncError = (err) => 'EINVAL EBADF ENOTSUP EPERM EACCES EISDIR'.split(' ').slice(0, process.platform === 'win32' ? 6 : 3).includes(err?.code);
const fsyncDirFdStrict = (dirFd) => { try { fs.fsyncSync(dirFd); } catch (err) { if (!isIgnorableDirFsyncError(err)) throw err; } };
const restoreCwdSync = (saved, fallback = null) => { try { process.chdir(saved); } catch (err) { if (err?.code === 'ENOENT' && fallback) process.chdir(fallback); else throw err; } };
const lstatOrNullSync = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; } };
const assertSameInode = (st, exp) => assert(!exp || (st.dev === exp.dev && st.ino === exp.ino));
const assertSameDirInodeSync = (st, exp) => { assert(Boolean(st) && !st.isSymbolicLink() && st.isDirectory(), 'not a regular dir'); assertSameInode(st, exp); };
const assertSameFileInodeSync = (st, exp) => { assert(Boolean(st) && !st.isSymbolicLink() && st.isFile()); assertSameInode(st, exp); };
const assertPinnedDirsUnchangedSync = (dirs) => { for (const entry of dirs) { assertSameDirInodeSync(fs.lstatSync(entry.absPath), entry.stat); assertSameDirInodeSync(fs.fstatSync(entry.fd), entry.stat); } };
const resolveCanonicalDirSync = (rawDir) => (assertSameDirInodeSync(fs.lstatSync(rawDir), null), assertNoSymlinkChainSync(nativeRealpath(rawDir)));
const resolveOutsideTmpRootSync = (root) => { const tmp = resolveCanonicalDirSync(nativeRealpath(os.tmpdir())); assertStrictlyOutsideWorktreeSync(root, tmp); return tmp; };
const withPinnedDirSync = (root, rel, pfx, cb, allowMissing = false) => stepPinnedDirChainSync(root, rel, pfx, { allowMissing }, cb);
const safeMkdir = (root, rel, pfx) => stepPinnedDirChainSync(root, rel, pfx, { createMissing: true });
const fsyncDirectoryStrict = (dirPath) => withPinnedDirSync(dirPath, '', undefined, (fd) => fsyncDirFdStrict(fd));
const assertRegularDirStatSync = (dirPath, expStat) => { assertNoSymlinkChainSync(dirPath); const st = fs.lstatSync(dirPath); assertSameDirInodeSync(st, expStat); return st; };
const resolveMetaTargetDirSync = (baseDir, rawSpec, expStat) => { assert(Boolean(rawSpec)); const target = nativeRealpath(assertNoSymlinkChainSync(path.resolve(baseDir, rawSpec))); return { target, st: assertRegularDirStatSync(target, expStat) }; };
function readPinnedFdFileSync(filePath, { expectedStat = null, expectedBytes = null, expectedSha256 = null } = {}) {
 const lst = fs.lstatSync(filePath); assertSameFileInodeSync(lst, expectedStat);
 const fd = fs.openSync(filePath, O_RDONLY_NOFOLLOW);
 let bytes; try { assertSameFileInodeSync(fs.fstatSync(fd), expectedStat ?? lst); bytes = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
 assert((!expectedBytes || Buffer.compare(bytes, expectedBytes) === 0) && (!expectedSha256 || sha256Hex(bytes) === expectedSha256));
 return { stat: lst, bytes };
}
const importSnapshotModules = async (dir) => { const [distIndexModule, verifyQualificationModule] = await Promise.all(['dist/index.js', VERIFY_BUNDLE_REL].map((rel) => import(pathToFileURL(path.join(dir, rel)).href))); return { distIndexModule, verifyQualificationModule }; };
const createSanitizedGitEnv = (extra = {}) => ({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: NULL_GIT_CFG, GIT_ATTR_NOSYSTEM: '1', ...Object.fromEntries(GIT_ENV_ALLOWLIST.filter((k) => typeof process.env[k] === 'string').map((k) => [k, process.env[k]])), ...Object.fromEntries(Object.entries(extra).filter(([, v]) => typeof v === 'string')) });
function cleanupPrivateSnapshotDirSync(snapshotDir) {
 const rootStat = typeof snapshotDir === 'string' && snapshotDir ? lstatOrNullSync(snapshotDir) : null;
 if (!rootStat) return;
 const rmFile = (p, st) => { if (process.platform === 'win32' && !st.isSymbolicLink()) fs.chmodSync(p, 0o600); fs.unlinkSync(p); };
 if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return rmFile(snapshotDir, rootStat);
 const walk = (d) => { for (const n of fs.readdirSync(d)) { const c = path.join(d, n), st = lstatOrNullSync(c); if (st) { if (st.isSymbolicLink() || !st.isDirectory()) rmFile(c, st); else { walk(c); fs.rmdirSync(c); } } } };
 walk(snapshotDir); fs.rmdirSync(snapshotDir);
}
function bootstrapSnapshotWorktreeSync(candRoot, candHarness, options = {}) {
 const rawHarness = candHarness ? path.resolve(candHarness) : fileURLToPath(import.meta.url), rawLst = fs.lstatSync(rawHarness);
 assertSameFileInodeSync(rawLst, null);
 const executingHarnessAbs = assertNoSymlinkChainSync(nativeRealpath(rawHarness)), envRepo = process.env[ENV_ROOT];
 const repoRoot = resolveCanonicalDirSync(candRoot ? path.resolve(candRoot) : envRepo ? path.resolve(envRepo) : path.resolve(path.dirname(executingHarnessAbs), '..'));
 assert(executingHarnessAbs === path.join(repoRoot, HARNESS_REL));
 const tmpRoot = resolveOutsideTmpRootSync(repoRoot), rawSnap = fs.mkdtempSync(path.join(tmpRoot, 'ms-qual-bootstrap-'));
 fs.chmodSync(rawSnap, 0o700);
 const snapshotDir = resolveCanonicalDirSync(rawSnap);
 if (path.dirname(snapshotDir) !== tmpRoot) { cleanupPrivateSnapshotDirSync(rawSnap); fail('Escaped.'); }
 assertStrictlyOutsideWorktreeSync(repoRoot, snapshotDir);
 const ensureDir = (rel) => { let cur = snapshotDir; for (const s of rel.split('/').filter(Boolean)) { cur = path.join(cur, assertSingleBasename(s)); if (!lstatOrNullSync(cur)) { fs.mkdirSync(cur, { mode: 0o700 }); fs.chmodSync(cur, 0o700); } } return cur; };
 const writeSnap = (dirAbs, base, bytes) => { const fd = fs.openSync(path.join(dirAbs, assertSingleBasename(base)), O_CREAT_EXCL_NOFOLLOW, 0o444); try { const st = fs.fstatSync(fd); assert(st.isFile() && !stHasBadLink(st)); fs.writeFileSync(fd, bytes); fs.fchmodSync(fd, 0o444); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
 const readChild = (recs, base) => { const exp = path.join(recs.at(-1).absPath, assertSingleBasename(base)), { stat, bytes } = readPinnedFdFileSync(base); assertPinnedDirsUnchangedSync(recs); assertSameFileInodeSync(fs.lstatSync(exp), stat); assert(nativeRealpath(exp) === exp); return { bytes, stat }; };
 const copyTree = (baseAbs, relDir, pfx, onFile, skipNm = false) => {
  const subs = [];
  withPinnedDirSync(baseAbs, relDir, undefined, (_fd, _st, recs) => {
   if (relDir) assertStrictlyInsideDirSync(baseAbs, recs.at(-1).absPath);
   const dst = ensureDir(pfx);
   for (const n of fs.readdirSync('.').sort()) {
    assertSingleBasename(n); if (skipNm && !relDir && n === 'node_modules') continue;
    const rel = relDir ? `${relDir}/${n}` : n, lst = fs.lstatSync(n);
    assert(!lst.isSymbolicLink(), `Symlink "${rel}".`);
    if (lst.isDirectory()) subs.push(n); else { assert(lst.isFile()); const { bytes, stat } = readChild(recs, n); writeSnap(dst, n, bytes); if (onFile) onFile(rel, stat, bytes); }
   }
  });
  for (const s of subs) copyTree(baseAbs, relDir ? `${relDir}/${s}` : s, `${pfx}/${s}`, onFile);
 };
 try {
  verifyDotGitAndCommonBindingsSync(repoRoot);
  const seen = new Map(); let sawDistJs = false, harnessBytes = null;
  for (const top of ['scripts', 'dist']) copyTree(repoRoot, top, top, (rel, st, bytes) => { seen.set(rel, st); if (rel === HARNESS_REL) harnessBytes = bytes; if (rel.startsWith('dist/') && rel.endsWith('.js')) sawDistJs = true; });
  const hStat = seen.get(HARNESS_REL);
  assert(hStat && Buffer.isBuffer(harnessBytes) && hStat.dev === rawLst.dev && hStat.ino === rawLst.ino && seen.has(VERIFY_BUNDLE_REL) && seen.has('dist/index.js') && sawDistJs);
  const measuredHarnessSha256 = sha256Hex(harnessBytes);
  readPinnedFdFileSync(path.join(snapshotDir, HARNESS_REL), { expectedSha256: measuredHarnessSha256 });
  if (options.includeRuntimeClosure !== false) {
   const pkgBytes = withPinnedDirSync(repoRoot, '', undefined, (_fd, _st, recs) => readChild(recs, 'package.json').bytes);
   writeSnap(snapshotDir, 'package.json', pkgBytes);
   for (const dir of ['schemas', 'skills']) copyTree(repoRoot, dir, dir);
   const nmRoot = resolveCanonicalDirSync(path.join(repoRoot, 'node_modules')), pkgCache = new Map();
   assertStrictlyInsideDirSync(repoRoot, nmRoot);
   const resolveDepDir = (impDir, dep, optOnly) => {
    for (const s of dep?.startsWith('@') ? (assert(dep.split('/').length === 2 && dep.indexOf('/') > 1), dep.split('/')) : [dep]) assertSingleBasename(s);
    const req = createRequire(path.join(impDir, 'package.json'));
    let ent; try { ent = req.resolve(`${dep}/package.json`); } catch { try { ent = req.resolve(dep); } catch (e) { if (optOnly) return null; throw e; } }
    let cur = assertNoSymlinkChainSync(nativeRealpath(ent));
    if (!fs.lstatSync(cur).isDirectory()) cur = path.dirname(cur);
    for (; cur !== nmRoot && path.dirname(cur) !== cur; cur = path.dirname(cur)) {
     assertStrictlyInsideDirSync(nmRoot, cur);
     const p = path.join(cur, 'package.json'), lst = lstatOrNullSync(p);
     if (lst && !lst.isSymbolicLink() && lst.isFile() && JSON.parse(readPinnedFdFileSync(p, { expectedStat: lst }).bytes.toString('utf8'))?.name === dep) return cur;
    }
    fail(`Unresolved "${dep}".`);
   };
   const walkClosure = (impDir, pfx, deps, opt, scope, visited) => {
    const specs = [...Object.keys(deps || {}).sort().map((n) => [n, false]), ...Object.keys(opt || {}).sort().filter((n) => !Object.hasOwn(deps || {}, n)).map((n) => [n, true])];
    const nextScope = new Map(scope), kids = [];
    for (const [dep, optOnly] of specs) {
     const depDir = resolveDepDir(impDir, dep, optOnly);
     if (!depDir) continue;
     let cached = pkgCache.get(depDir);
     if (!cached) {
      const files = []; let rawPkg = null;
      copyTree(depDir, '', `.pkgs/${dep.replace(/^@/, '').replace(/\//g, '__').replace(/[^a-zA-Z0-9._-]/g, '_')}-${sha256Hex(depDir).slice(0, 12)}`, (rel, _st, bytes) => { files.push([rel, bytes]); if (rel === 'package.json') rawPkg = bytes; }, true);
      const meta = JSON.parse((rawPkg ?? fail('No pkg.')).toString('utf8'));
      cached = { files, deps: meta.dependencies, optPeers: { ...meta.optionalDependencies, ...meta.peerDependencies } }; pkgCache.set(depDir, cached);
     }
     const pair = `${impDir}->${depDir}`;
     if (scope.get(dep) === depDir || visited.has(pair)) continue;
     const childPfx = pfx ? `${pfx}/node_modules/${dep}` : `node_modules/${dep}`; ensureDir(childPfx);
     for (const [rel, bytes] of cached.files) { const d = path.posix.dirname(rel); writeSnap(ensureDir(d === '.' ? childPfx : `${childPfx}/${d}`), path.posix.basename(rel), bytes); }
     nextScope.set(dep, depDir); kids.push([depDir, childPfx, cached, pair]);
    }
    for (const [d, cp, c, p] of kids) walkClosure(d, cp, c.deps, c.optPeers, nextScope, new Set([...visited, p]));
   };
   const rootMeta = JSON.parse(pkgBytes.toString('utf8'));
   walkClosure(repoRoot, '', rootMeta.dependencies, rootMeta.optionalDependencies, new Map(), new Set());
  }
  if (options.registerExitCleanup !== false) process.on('exit', () => { try { cleanupPrivateSnapshotDirSync(snapshotDir); } catch { void 0; } });
  return { repoRoot, executingHarnessAbs, snapshotDir, measuredHarnessSha256 };
 } catch (err) { try { cleanupPrivateSnapshotDirSync(snapshotDir); } catch { void 0; } throw err; }
}
async function loadWorktreeSnapshotModules(candidateRepoRoot, candidateHarnessPath, options = {}) {
 const snap = bootstrapSnapshotWorktreeSync(candidateRepoRoot, candidateHarnessPath, options);
 try { return { ...snap, executingFromSnapshot: false, ...(await importSnapshotModules(snap.snapshotDir)) }; }
 catch (err) { if (options.registerExitCleanup === false) cleanupPrivateSnapshotDirSync(snap.snapshotDir); throw err; }
}
async function loadActiveSnapshotModules() {
 const rawSnap = process.env[ENV_SNAP_DIR], rawRoot = process.env[ENV_ROOT], measuredHarnessSha256 = process.env[ENV_HASH];
 assert(Boolean(rawSnap && rawRoot) && isNonRepeatedHex64(measuredHarnessSha256));
 const repoRoot = resolveCanonicalDirSync(rawRoot), snapshotDir = resolveCanonicalDirSync(rawSnap), executingHarnessAbs = assertNoSymlinkChainSync(nativeRealpath(fileURLToPath(import.meta.url)));
 verifyDotGitAndCommonBindingsSync(repoRoot); assertStrictlyOutsideWorktreeSync(repoRoot, snapshotDir);
 assert(path.dirname(snapshotDir) === resolveOutsideTmpRootSync(repoRoot) && executingHarnessAbs === path.join(snapshotDir, HARNESS_REL));
 readPinnedFdFileSync(executingHarnessAbs, { expectedSha256: measuredHarnessSha256 });
 return { repoRoot, executingHarnessAbs, snapshotDir, measuredHarnessSha256, executingFromSnapshot: true, ...(await importSnapshotModules(snapshotDir)) };
}
const isMainEntry = Boolean(process.argv[1]) && (() => { const selfAbs = path.resolve(fileURLToPath(import.meta.url)), argAbs = path.resolve(process.argv[1]); if (argAbs === selfAbs) return true; try { return nativeRealpath(argAbs) === nativeRealpath(selfAbs); } catch { return false; } })();
if (isMainEntry && !process.argv.slice(2).includes('--incorporate-signature') && process.env[ENV_SNAP] !== '1') {
 const { repoRoot, snapshotDir, measuredHarnessSha256 } = bootstrapSnapshotWorktreeSync(undefined, undefined, { registerExitCleanup: false });
 process.once('exit', () => { try { cleanupPrivateSnapshotDirSync(snapshotDir); } catch { void 0; } });
 try {
  const res = origChildProcessMethods.get('spawnSync')(process.execPath, [path.join(snapshotDir, HARNESS_REL), ...process.argv.slice(2)], { stdio: 'inherit', shell: false, env: { ...process.env, [ENV_SNAP]: '1', [ENV_HASH]: measuredHarnessSha256, [ENV_SNAP_DIR]: snapshotDir, [ENV_ROOT]: repoRoot, [ENV_PATH]: INITIAL_ENV_PATH, [ENV_PATHEXT]: INITIAL_ENV_PATHEXT } });
  if (res.error) throw res.error;
  cleanupPrivateSnapshotDirSync(snapshotDir); process.exit(res.status ?? 1);
 } catch (err) { cleanupPrivateSnapshotDirSync(snapshotDir); throw err; }
}
const { repoRoot: REPO_ROOT, executingHarnessAbs: EXECUTING_HARNESS_ABS, snapshotDir: SNAPSHOT_DIR, measuredHarnessSha256: HARNESS_SHA256, executingFromSnapshot: FROM_SNAPSHOT, distIndexModule, verifyQualificationModule } = process.env[ENV_SNAP] === '1' ? await loadActiveSnapshotModules() : await loadWorktreeSnapshotModules();
const { PACKAGE_VERSION, assertWriteCompatibility, canonicalizeJsonRfc8785: canonicalizeJcs, computeChangeDigests, configureAdapterSupervisor: distConfigureAdapterSupervisor, faultInjector: distFaultInjector, listTransactionJournals, loadCanonicalSpecsMap, normalizeMarkdownLf, parseAndValidateJson, parseStrictJson, readVerifiedWriterRecord, resolveSafeWorktreePath, resolveWorkspace, runCli: distRunCli, sha256File, validateChangeDirectory, withOrderedLocks } = distIndexModule;
const { DESKTOP_CLIENTS, EXPECTED_DIRECTED_HANDOFFS, REQUIRED_CLIENTS, TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, createSyntheticQualificationBundle, createTestOnlyQualificationBundleVerifier, createUnsignedQualificationSigningRequest, incorporateExternalQualificationSignature, readRegularNonSymlinkWorktreeFile, validateAndParseNpmTarballSync, verifyQualificationBundle, verifyQualificationPayload } = verifyQualificationModule;
assert(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM.includes('MCowBQYDK2VwAyEAsKb3r6+jE6qUpQMFjqEvXfu7P2msiYdYuC8GjVX61LI='), 'Trusted operator key mismatch.');
const assertOutsideRepoAndTmpSync = (targetPath, label) => { assertStrictlyOutsideWorktreeSync(REPO_ROOT, targetPath, label); assertStrictlyOutsideDirSync(nativeRealpath(os.tmpdir()), targetPath, label, 'os.tmpdir()'); };
function resolveExecOnEnvSync(file, envMap, cwd, allowWinCwd = true) {
 if (typeof file !== 'string' || !file || file.includes('\0') || !isPlainObject(envMap)) return null;
 const isWin = process.platform === 'win32', baseCwd = typeof cwd === 'string' && cwd ? path.resolve(cwd) : process.cwd();
 const hasSep = file.includes('/') || (isWin && (file.includes('\\') || /^[a-zA-Z]:/.test(file)));
 const pathRaw = getEnvCaseInsensitive(envMap, 'PATH'), pathextRaw = isWin ? (getEnvCaseInsensitive(envMap, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD') : '';
 if (pathRaw === null || pathextRaw === null) return null;
 const exts = isWin ? String(pathextRaw).split(';').map((e) => e.trim()).filter((e) => e.startsWith('.')) : [];
 const names = isWin && !exts.some((e) => file.toLowerCase().endsWith(e.toLowerCase())) ? [file, ...exts.map((e) => `${file}${e}`)] : [file];
 const dirs = hasSep ? [baseCwd] : isWin ? [...(allowWinCwd && !getEnvCaseInsensitive(envMap, 'NoDefaultCurrentDirectoryInExePath') ? [baseCwd] : []), ...(typeof pathRaw === 'string' ? pathRaw.split(path.delimiter).map((s) => s.replace(/^"+|"+$/g, '')).filter(Boolean) : [])] : typeof pathRaw === 'string' && pathRaw.length > 0 ? pathRaw.split(path.delimiter).map((s) => (s === '' ? baseCwd : s)) : [];
 for (const dir of dirs) for (const name of names) {
  const cand = path.resolve(dir, name);
  try { if (!fs.statSync(cand).isFile()) continue; if (!isWin) fs.accessSync(cand, fs.constants.X_OK); } catch { continue; }
  try { const realPath = nativeRealpath(cand), st = fs.lstatSync(realPath); return st.isFile() && !st.isSymbolicLink() ? { resolvedPath: cand, realPath, dev: st.dev, ino: st.ino } : null; } catch { return null; }
 }
 return null;
}
const PINNED_TRUSTED_GIT_EXEC = (() => {
 const found = resolveExecOnEnvSync(process.platform === 'win32' ? 'git.exe' : 'git', { PATH: INITIAL_ENV_PATH, PATHEXT: INITIAL_ENV_PATHEXT }, REPO_ROOT, false);
 assert(Boolean(found), 'Unable to locate system git on initial PATH.');
 assertOutsideRepoAndTmpSync(found.realPath, 'PINNED_TRUSTED_GIT_EXEC');
 return Object.freeze({ realPath: found.realPath, dev: found.dev, ino: found.ino });
})();
export function resolveLaunchedExecutableIdentitySync(file, effectiveEnv, cwd) {
 const resolved = resolveExecOnEnvSync(file, effectiveEnv, cwd);
 if (!resolved) return null;
 let safeDir = false;
 try { assertOutsideRepoAndTmpSync(nativeRealpath(path.dirname(resolved.resolvedPath)), 'git'); safeDir = true; } catch { safeDir = false; }
 return { ...resolved, matchesPinnedGit: safeDir && resolved.realPath === PINNED_TRUSTED_GIT_EXEC.realPath && resolved.dev === PINNED_TRUSTED_GIT_EXEC.dev && resolved.ino === PINNED_TRUSTED_GIT_EXEC.ino };
}
const DEFAULT_REQ_ID = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f', DEFAULT_CRIT_ID = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527', DEFAULT_TASK_ID = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5', DANGLED_CRIT_ID = 'AC-99999999-9999-4999-8999-999999999999';
const makeSessionUuid = (c, pfx = c.repeat(8)) => `${pfx}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const toJsonDoc = (val) => `${JSON.stringify(val, null, 2)}\n`;
const cleanupTempDirsSync = (...dirs) => { for (const dir of dirs) if (dir && lstatOrNullSync(dir)) { assertStrictlyOutsideWorktreeSync(REPO_ROOT, dir, 'tempDir'); cleanupPrivateSnapshotDirSync(dir); } };
const mkOutsideTempDir = (prefix, mode) => { const dir = resolveCanonicalDirSync(fs.mkdtempSync(path.join(resolveOutsideTmpRootSync(REPO_ROOT), prefix)), 'tempDir'); if (mode !== undefined) fs.chmodSync(dir, mode); assertStrictlyOutsideWorktreeSync(REPO_ROOT, dir); return dir; };
let activeRunCli = distRunCli, activeConfigureAdapterSupervisor = distConfigureAdapterSupervisor, activeFaultInjector = distFaultInjector;
const SKILL_DIR_BY_FAMILY = { copilot: '.github/skills', codex: '.agents/skills', claude: '.claude/skills' };
const CLIENT_SPECS = { 'copilot-cli': ['copilot', 'Local CLI session', 'copilot', null], 'codex-cli': ['codex', 'Local CLI session', 'codex', null], 'claude-code-cli': ['claude', 'Local CLI session', 'claude', null], 'copilot-app': ['copilot', 'This computer / Current checkout', null, 'GitHub Copilot.app'], 'chatgpt-desktop': ['codex', 'Codex Local & Work Folder Lookup', null, 'ChatGPT.app'], 'claude-desktop': ['claude', 'Local Code (Worktree off) & Cowork Lookup', null, 'Claude.app'] };
const familyOf = (clientId) => CLIENT_SPECS[clientId][0];
const EXTERNAL_RUNNER_BINS = new Set('npm pnpm npx yarn sh bash zsh cmd powershell pwsh'.split(' '));
const ALLOWED_DIFF_FLAGS = new Set('--no-ext-diff --no-textconv --cached --name-only --binary --quiet HEAD'.split(' '));
const OBS_GIT_PAIRS = [...'normal event perf'.split(' ').map((k) => `trace2.${k}Target=false`), ...'core.fsmonitor=false core.hooksPath= gc.auto=0 maintenance.auto=false core.untrackedCache=false core.splitIndex=false'.split(' '), `core.attributesFile=${NULL_GIT_CFG}`];
const OBS_GIT_CFG = new Map(OBS_GIT_PAIRS.map((kv) => { const eq = kv.indexOf('='), k = kv.slice(0, eq), v = kv.slice(eq + 1); return [k, k === 'core.attributesFile' ? (x) => x === '/dev/null' || x === 'NUL' : (x) => x === v]; }));
const ALLOWED_GIT_TUPLES = new Set([...' -uall| --untracked-files=all|'.split('|').map((s) => `status --porcelain=v1 -z${s}`), 'status --porcelain', ...'--verify HEAD|HEAD|--git-dir|--git-common-dir|--show-toplevel|--path-format=absolute --show-toplevel --git-dir'.split('|').map((s) => `rev-parse ${s}`), 'symbolic-ref --quiet --short HEAD', 'symbolic-ref -q HEAD', 'ls-files --stage -z', 'ls-tree -r -z HEAD'].map((s) => s.replace(/ /g, '\0')));
function isValidDynamicGitCfg(cfgKey, cfgVal) {
 if (cfgKey === 'core.autocrlf') return 'true false input'.split(' ').includes(cfgVal);
 const m = /^(filter|diff)\.(.+)\.(clean|smudge|process|required|textconv|command|cachetextconv)$/.exec(cfgKey);
 return Boolean(m && !m[2].startsWith('-') && !/[\0\r\n=]/.test(m[2]) && (m[1] === 'filter' ? 'clean smudge process required' : 'textconv command cachetextconv').split(' ').includes(m[3]) && (m[3] === 'required' || m[3] === 'cachetextconv' ? cfgVal === 'false' : cfgVal === ''));
}
export function isAllowedReadOnlyGitBookkeepingArgs(rawArgs, { effectiveEnv } = {}) {
 if (!Array.isArray(rawArgs) || rawArgs.length < 2 || rawArgs[0] !== '--no-optional-locks' || rawArgs[1] !== '--no-lazy-fetch' || !isPlainObject(effectiveEnv) || rawArgs.some((a) => typeof a !== 'string' || !a || a.includes('\0'))) return false;
 const globalCfg = getEnvCaseInsensitive(effectiveEnv, 'GIT_CONFIG_GLOBAL');
 if (!hasEnvVal(effectiveEnv, 'GIT_OPTIONAL_LOCKS', '0') || !hasEnvVal(effectiveEnv, 'GIT_NO_LAZY_FETCH', '1') || !hasEnvVal(effectiveEnv, 'GIT_CONFIG_NOSYSTEM', '1') || (globalCfg !== '/dev/null' && globalCfg !== 'NUL') || !hasEnvVal(effectiveEnv, 'GIT_ATTR_NOSYSTEM', '1')) return false;
 for (const [k, v] of Object.entries(effectiveEnv)) if (v !== undefined && /^(GIT_TRACE|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/i.test(k)) return false;
 let idx = 2;
 const seen = new Map();
 while (idx < rawArgs.length && rawArgs[idx] === '-c') {
  const kv = rawArgs[idx + 1] ?? '', eq = kv.indexOf('='), k = eq > 0 ? kv.slice(0, eq) : '', v = kv.slice(eq + 1), chk = k && !seen.has(k) ? OBS_GIT_CFG.get(k) : null;
  if (!k || seen.has(k) || (chk ? !chk(v) : !isValidDynamicGitCfg(k, v))) return false;
  seen.set(k, v); idx += 2;
 }
 for (const k of OBS_GIT_CFG.keys()) if (!seen.has(k)) return false;
 const args = rawArgs.slice(idx);
 if (!args.length || args[0].startsWith('-')) return false;
 if (ALLOWED_GIT_TUPLES.has(args.join('\0'))) return true;
 const diffArgs = args.slice(1);
 return args[0] === 'diff' && diffArgs.length >= 3 && diffArgs.length <= 6 && '--cached --no-ext-diff --no-textconv'.split(' ').every((f) => diffArgs.includes(f)) && diffArgs.every((t) => ALLOWED_DIFF_FLAGS.has(t));
}
export function isAllowedReadOnlyGitLaunch(launch) {
 return Boolean(isPlainObject(launch) && !launch.shell && 'execFile execFileSync ChildProcess.prototype.spawn'.split(' ').includes(launch.method) && launch.effectiveFile && sameStringArray(launch.effectiveArgs, launch.args) && isAllowedReadOnlyGitBookkeepingArgs(launch.effectiveArgs, { effectiveEnv: launch.effectiveEnv }) && resolveLaunchedExecutableIdentitySync(launch.file, launch.effectiveEnv, launch.cwd)?.matchesPinnedGit && resolveLaunchedExecutableIdentitySync(launch.effectiveFile, launch.effectiveEnv, launch.effectiveCwd || launch.cwd)?.matchesPinnedGit);
}
export const readRegularFileNoFollowSync = (root, rel, pfx) => readRegularNonSymlinkWorktreeFile(root, rel, pfx).bytes;
const readSafeBytes = readRegularFileNoFollowSync, safeSha256File = (root, rel, pfx) => readRegularNonSymlinkWorktreeFile(root, rel, pfx).sha256;
const safeReadFile = (root, rel, pfx) => readSafeBytes(root, rel, pfx).toString('utf8'), readSafeJson = (root, rel, pfx) => parseStrictJson(safeReadFile(root, rel, pfx), rel);
const safeExists = (root, rel, pfx) => fs.existsSync(safeWorktreePath(root, rel, pfx));
const runGitSync = (cwd, gitArgs, opts = {}) => execFileSync(PINNED_TRUSTED_GIT_EXEC.realPath, ['--no-optional-locks', '--no-lazy-fetch', ...gitArgs], { ...opts, cwd, env: createSanitizedGitEnv({ GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', ...(opts.env || {}) }) });
const tryExec = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', env: createSanitizedGitEnv(), stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const safeWorktreePath = (root, rel, pfx) => { const r = nativeRealpath(root); assert(!fs.lstatSync(r).isSymbolicLink()); return resolveSafeWorktreePath(r, rel, pfx); };
function stepPinnedDirChainSync(rootPath, relDir, allowedPrefix, { createMissing = false, allowMissing = false } = {}, cb = null) {
 const root = resolveCanonicalDirSync(rootPath), cleanRel = !relDir || relDir === '.' ? '' : relDir;
 const segs = cleanRel ? cleanRel.split('/').filter((s) => Boolean(assertSingleBasename(s))) : [], targetAbs = cleanRel ? (allowedPrefix !== undefined ? resolveSafeWorktreePath(root, cleanRel, allowedPrefix) : path.join(root, ...segs)) : root;
 const savedCwd = process.cwd(), pinned = [];
 let restored = false, curAbs = root;
 const restoreNow = () => { if (!restored) { restoreCwdSync(savedCwd, root); restored = true; } };
 const enter = (target, absPath) => {
  const lst = fs.lstatSync(target), fd = fs.openSync(target, O_DIR_NOFOLLOW), fst = fs.fstatSync(fd);
  try { assertSameDirInodeSync(lst, null); assertSameDirInodeSync(fst, lst); } catch (err) { fs.closeSync(fd); throw err; }
  pinned.push({ absPath, fd, stat: fst }); process.chdir(target); assertSameDirInodeSync(fs.lstatSync('.'), fst);
 };
 try {
  enter(root, root);
  for (const seg of segs) {
   const parent = pinned.at(-1), st = lstatOrNullSync(seg);
   assertSameDirInodeSync(fs.lstatSync('.'), parent.stat);
   let created = false;
   if (st) assertSameDirInodeSync(st, null);
   else if (createMissing) { fs.mkdirSync(seg, { recursive: false }); created = true; }
   else if (allowMissing) return undefined;
   else throw Object.assign(new Error(`ENOENT: "${seg}"`), { code: 'ENOENT' });
   curAbs = path.join(curAbs, seg); enter(seg, curAbs);
   if (createMissing) { fsyncDirFdStrict(pinned.at(-1).fd); if (created) fsyncDirFdStrict(parent.fd); }
  }
  assertPinnedDirsUnchangedSync(pinned);
  return cb ? cb(pinned.at(-1).fd, pinned.at(-1).stat, pinned, restoreNow) : targetAbs;
 } finally { try { restoreNow(); } finally { for (let i = pinned.length - 1; i >= 0; i--) try { fs.closeSync(pinned[i].fd); } catch { void 0; } } }
}
function withPinnedParentFileSync(worktreeRoot, relPosixFile, allowedPrefix, opts, cb) {
 const root = resolveCanonicalDirSync(worktreeRoot), targetAbs = safeWorktreePath(root, relPosixFile, allowedPrefix), parentRel = path.posix.dirname(relPosixFile);
 const pfx = allowedPrefix ? allowedPrefix.replace(/\/+$/, '') : '', parentPfx = pfx && parentRel && parentRel !== '.' && (parentRel === pfx || parentRel.startsWith(`${pfx}/`)) ? pfx : undefined;
 return stepPinnedDirChainSync(root, parentRel, parentPfx, opts, (dirFd, _st, pinned) => cb(dirFd, assertSingleBasename(path.posix.basename(relPosixFile)), pinned, targetAbs));
}
function assertNoSymlinkChainSync(absTargetPath) {
 const normalized = path.resolve(absTargetPath), { root } = path.parse(normalized);
 let cur = root;
 for (const seg of normalized.slice(root.length).split(path.sep).filter(Boolean)) { cur = path.join(cur, seg); assert(!fs.lstatSync(cur).isSymbolicLink(), `Symlink "${cur}".`); }
 return normalized;
}
function readVerifiedMetaLineSync(filePath, expBinding) {
 const { stat, bytes } = readPinnedFdFileSync(filePath, { expectedStat: expBinding, expectedBytes: expBinding?.bytes });
 const raw = bytes.toString('utf8'), line = raw.replace(/\r?\n$/, '');
 assert(!raw.includes('\0') && Boolean(line.trim()) && !/[\r\n]/.test(line));
 return { stat, bytes, line };
}
function verifyDotGitAndCommonBindingsSync(root, expDot = null, expCommon = undefined, expAdmin = null, expCommonStat = null) {
 const dotPath = path.join(root, '.git'), dotStat = fs.lstatSync(dotPath);
 assert(!dotStat.isSymbolicLink()); assertSameInode(dotStat, expDot);
 if (dotStat.isDirectory()) {
  assert((!expDot || expDot.kind === 'dir') && expCommon == null && nativeRealpath(dotPath) === dotPath);
  const fd = fs.openSync(dotPath, O_DIR_NOFOLLOW); try { assertSameDirInodeSync(fs.fstatSync(fd), dotStat, '.git'); } finally { fs.closeSync(fd); }
  const adminStat = assertRegularDirStatSync(dotPath, expAdmin);
  assertSameInode(adminStat, expCommonStat); assertSameFileInodeSync(fs.lstatSync(path.join(dotPath, 'HEAD')), null);
  assert(!lstatOrNullSync(path.join(dotPath, 'commondir')), 'Standalone .git directory must not contain a commondir delegation marker');
  return { gitAdminDir: dotPath, gitCommonDir: dotPath, adminStat, commonStat: adminStat, dotGit: { kind: 'dir', ...pickDevIno(dotStat) }, commonGit: null };
 }
 assert(dotStat.isFile() && (!expDot || (expDot.kind === 'file' && Buffer.isBuffer(expDot.bytes))) && expCommon !== null && (expCommon === undefined || Buffer.isBuffer(expCommon.bytes)));
 const { bytes: dotBytes, line } = readVerifiedMetaLineSync(dotPath, expDot);
 assert(line.startsWith('gitdir:'));
 const { target: adminDir, st: adminStat } = resolveMetaTargetDirSync(root, line.slice(7).trim(), expAdmin);
 assertSameFileInodeSync(fs.lstatSync(path.join(adminDir, 'HEAD')), null);
 const { stat: cStat, bytes: cBytes, line: cLine } = readVerifiedMetaLineSync(path.join(adminDir, 'commondir'), expCommon);
 const { target: commonDir, st: commonStat } = resolveMetaTargetDirSync(adminDir, cLine.trim(), expCommonStat);
 assert(!expDot || (Buffer.isBuffer(expDot.backBytes) && Boolean(expDot.wtStat)));
 const { stat: bStat, bytes: bBytes, line: bLine } = readVerifiedMetaLineSync(path.join(adminDir, 'gitdir'), expDot ? { ...expDot.backStat, bytes: expDot.backBytes } : null);
 const backTarget = assertNoSymlinkChainSync(path.resolve(adminDir, bLine));
 assert(path.basename(backTarget) === '.git' && nativeRealpath(path.dirname(backTarget)) === root);
 assertSameFileInodeSync(fs.lstatSync(backTarget), dotStat);
 const wtDir = resolveCanonicalDirSync(path.join(commonDir, 'worktrees')), wtStat = assertRegularDirStatSync(wtDir, expDot?.wtStat ?? null);
 assert(resolveCanonicalDirSync(path.dirname(adminDir)) === wtDir);
 return { gitAdminDir: adminDir, gitCommonDir: commonDir, adminStat, commonStat, dotGit: { kind: 'file', ...pickDevIno(dotStat), bytes: Buffer.from(dotBytes), backStat: pickDevIno(bStat), backBytes: Buffer.from(bBytes), wtStat: pickDevIno(wtStat) }, commonGit: { ...pickDevIno(cStat), bytes: Buffer.from(cBytes) } };
}
const readGitAdminTextSync = (adminRoot, relFile) => (safeExists(adminRoot, relFile) ? safeReadFile(adminRoot, relFile) : null);
export function readLockedWorkspaceIdentitySync(realRoot, ws) {
 assertRegularDirStatSync(realRoot, null);
 assert(realRoot === nativeRealpath(ws.worktreeRoot) && ['dir', 'file'].includes(ws.dotGit?.kind) && ws.adminStat && ws.commonStat && ws.msGitStat && Boolean(ws.gitAdminDir && ws.missionSpecGitDir));
 assertRegularDirStatSync(ws.missionSpecGitDir, ws.msGitStat);
 const { gitAdminDir, gitCommonDir } = verifyDotGitAndCommonBindingsSync(realRoot, ws.dotGit, ws.commonGit, ws.adminStat, ws.commonStat);
 assert(gitAdminDir === nativeRealpath(ws.gitAdminDir) && gitCommonDir === nativeRealpath(ws.gitCommonDir ?? gitAdminDir) && (ws.dotGit.kind !== 'dir' || gitCommonDir === gitAdminDir));
 const headRaw = (readGitAdminTextSync(gitAdminDir, 'HEAD') ?? fail('No HEAD.')).trim(), roots = gitCommonDir === gitAdminDir ? [gitAdminDir] : [gitAdminDir, gitCommonDir];
 let checkout, headOid = null;
 if (headRaw.startsWith('ref:')) {
  const ref = headRaw.slice(4).trim(); assert(ref.startsWith('refs/heads/') && !/(\.\.|\\|\/\/)/.test(ref)); checkout = { kind: 'branch', ref };
  const loose = roots.map((d) => readGitAdminTextSync(d, ref)).find((v) => v !== null);
  headOid = loose ? loose.trim().toLowerCase() : roots.flatMap((d) => (readGitAdminTextSync(d, 'packed-refs') || '').split(/\r?\n/)).map((l) => l.trim()).find((l) => l && !/^[#^]/.test(l) && l.indexOf(' ') === 40 && l.slice(41).trim() === ref)?.slice(0, 40).toLowerCase() ?? null;
 } else if (/^[0-9a-f]{40}$/i.test(headRaw)) { headOid = headRaw.toLowerCase(); checkout = { kind: 'detached', oid: headOid }; } else fail('Bad HEAD.');
 const parsedId = parseStrictJson(readGitAdminTextSync(ws.missionSpecGitDir, 'worktree-id.json') ?? fail('No id.'), 'worktree-id.json'), lockedId = String(parsedId.sourceWorktreeId ?? '').toLowerCase();
 assert(Boolean(headOid) && HEX_40_RE.test(headOid) && HEX_40_RE.test(String(ws.headOid)) && parsedId.schemaVersion === 1 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(lockedId) && typeof ws.sourceWorktreeId === 'string' && lockedId === ws.sourceWorktreeId.toLowerCase() && canonicalizeJcs(checkout) === canonicalizeJcs(ws.sourceCheckout) && headOid === ws.headOid);
 return { ...ws, worktreeRoot: realRoot, gitAdminDir, gitCommonDir, sourceWorktreeId: lockedId, sourceCheckout: checkout, headOid };
}
const resolveGitRevParsePathSync = (cwd, flag) => nativeRealpath(assertNoSymlinkChainSync(path.resolve(cwd, runGitSync(cwd, ['rev-parse', flag], { encoding: 'utf8' }).trim())));
function verifyWorktreeGitAdminBindingsSync(realRoot) {
 const canonicalWorktreeRoot = resolveCanonicalDirSync(realRoot), b = verifyDotGitAndCommonBindingsSync(canonicalWorktreeRoot);
 assert(resolveGitRevParsePathSync(canonicalWorktreeRoot, '--git-dir') === b.gitAdminDir && resolveGitRevParsePathSync(canonicalWorktreeRoot, '--git-common-dir') === b.gitCommonDir && (b.dotGit.kind !== 'dir' || b.gitCommonDir === b.gitAdminDir));
 return { canonicalWorktreeRoot, ...b };
}
export async function resolveQualificationWorkspace(realRoot) {
 const { canonicalWorktreeRoot: root, gitAdminDir, gitCommonDir, adminStat, commonStat, dotGit, commonGit } = verifyWorktreeGitAdminBindingsSync(realRoot);
 const baseWs = await resolveWorkspace(root), msStat = assertRegularDirStatSync(baseWs.missionSpecGitDir, null);
 return readLockedWorkspaceIdentitySync(root, { ...baseWs, worktreeRoot: root, gitAdminDir, gitCommonDir, dotGit, commonGit, adminStat: pickDevIno(adminStat), commonStat: pickDevIno(commonStat), msGitStat: pickDevIno(msStat), headOid: runGitSync(root, ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).trim().toLowerCase() });
}
const safeWriteFile = (root, rel, content, pfx) => safeWriteBuffer(root, rel, Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'), pfx, 0o644);
function safeWriteBuffer(worktreeRoot, relPosixPath, buffer, allowedPrefix, mode = 0o644) {
 assert(Buffer.isBuffer(buffer));
 const checkReg = (n) => { const st = lstatOrNullSync(n); if (st) assertSameFileInodeSync(st, null); };
 return withPinnedParentFileSync(worktreeRoot, relPosixPath, allowedPrefix, { createMissing: true }, (dirFd, base, pinned, targetAbs) => {
  assert(path.dirname(targetAbs) === pinned.at(-1).absPath);
  const tmp = assertSingleBasename(`.tmp-${process.pid}-${crypto.randomUUID()}`);
  try {
   checkReg(base); const fd = fs.openSync(tmp, O_CREAT_EXCL_NOFOLLOW, mode);
   let st; try { st = fs.fstatSync(fd); assert(st.isFile() && !stHasBadLink(st)); fs.writeFileSync(fd, buffer); fs.fchmodSync(fd, mode); fs.fsyncSync(fd); st = fs.fstatSync(fd); } finally { fs.closeSync(fd); }
   assertPinnedDirsUnchangedSync(pinned); assertSameFileInodeSync(fs.lstatSync(tmp), st); checkReg(base); fs.renameSync(tmp, base);
   assertSameFileInodeSync(fs.lstatSync(base), st); assertPinnedDirsUnchangedSync(pinned); fsyncDirFdStrict(dirFd); return sha256Hex(buffer);
  } catch (e) { try { const st = lstatOrNullSync(tmp); if (st && !st.isSymbolicLink() && st.isFile()) fs.unlinkSync(tmp); } catch { void 0; } throw e; }
 });
}
const safeUnlinkSync = (root, relFile, pfx) => Boolean(withPinnedParentFileSync(root, relFile, pfx, { allowMissing: true }, (dirFd, base) => { const st = lstatOrNullSync(base); if (!st) return false; assertSameFileInodeSync(st, null); fs.unlinkSync(base); fsyncDirFdStrict(dirFd); return true; }));
const detectClientBuilds = () => Object.fromEntries(REQUIRED_CLIENTS.map((id) => {
 const [family, mode, bin, app] = CLIENT_SPECS[id], plist = app ? `/Applications/${app}/Contents/Info.plist` : '';
 let b = bin ? tryExec(bin, ['--version'])?.split(/\r?\n/)[0]?.trim() || null : null;
 if (!bin && app && process.platform === 'darwin' && lstatOrNullSync(plist)?.isFile()) { const v = tryExec('defaults', ['read', plist, 'CFBundleShortVersionString'])?.split(/\r?\n/)[0]?.trim(); if (v) b = `${app} ${v}`; }
 return [id, { build: b ?? 'unobserved', family, skillPath: SKILL_DIR_BY_FAMILY[family], mode, executionMode: EXEC_MODE, hostObservation: { installed: Boolean(b), observedBuild: b } }];
}));
function createTempGitRepo(prefix) {
 assert(typeof prefix === 'string' && /^[a-zA-Z0-9._-]+$/.test(prefix) && !prefix.includes('..') && prefix !== '.', `Invalid temp repo prefix "${String(prefix)}".`);
 const tmpRoot = resolveOutsideTmpRootSync(REPO_ROOT), rawDir = fs.mkdtempSync(path.join(tmpRoot, `${prefix}-`));
 try {
  const repo = resolveCanonicalDirSync(rawDir), gitDir = path.join(repo, '.git');
  assert(path.dirname(repo) === tmpRoot); assertStrictlyOutsideWorktreeSync(REPO_ROOT, repo);
  runGitSync(repo, ['init', '--template=', '-b', 'main']); safeMkdir(gitDir, 'missionspec-empty-hooks');
  for (const c of [['core.hooksPath', '.git/missionspec-empty-hooks'], ['commit.gpgsign', 'false'], ['tag.gpgSign', 'false'], ['user.email', 'q@missionspec.dev'], ['user.name', 'Qualifier']]) runGitSync(repo, ['config', ...c]);
  assert(['--show-toplevel', '--git-dir', '--git-common-dir'].map((f) => resolveGitRevParsePathSync(repo, f)).join('|') === `${repo}|${gitDir}|${gitDir}`);
  runGitSync(repo, ['commit', '--allow-empty', '-m', 'init']); return repo;
 } catch (e) { cleanupTempDirsSync(rawDir); throw e; }
}
const cliData = (res) => res.envelope?.data, hasCliError = (res, exitCode, errCode) => res.code === exitCode && res.envelope?.ok === false && (!errCode || res.envelope?.error?.code === errCode);
const proposalMd = (title, outcome = 'Verified.') => `# Proposal: ${title}\n\n## Problem\nVerify ${title}.\n\n## First Developer Outcome\n${outcome}\n\n## Scope\nIn scope.\n`;
const defaultTasks = (title = 'Verify behavior', criteria = [DEFAULT_CRIT_ID]) => [{ id: DEFAULT_TASK_ID, title, criteria, dependsOn: [] }];
const readValidatedJsonSync = (root, schema, rel) => parseAndValidateJson(schema, safeReadFile(root, rel), rel);
const writeGitJournalSync = (msGitDir, txId, record) => safeWriteFile(msGitDir, `journals/${txId}.json`, toJsonDoc(record));
const gitJournalExistsSync = (msGitDir, txId) => Boolean(withPinnedParentFileSync(msGitDir, `journals/${txId}.json`, undefined, { allowMissing: true }, (_fd, b) => { const st = lstatOrNullSync(b); return st ? (assertSameFileInodeSync(st, null), true) : false; }));
const requireTty = () => assert(Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY));
async function invokeCli(cwd, args, options = {}) {
 let out = '', err = '', code;
 const full = args.includes('--json') ? args : [...args, '--json'];
 const run = () => activeRunCli(['node', 'missionspec', ...full], { cwd, stdin: options.stdin, streams: { stdout: (c) => { out += c; }, stderr: (c) => { err += c; } } });
 if (options.headless) {
  const saved = [process.stdin, process.stdout, process.stderr].map((s) => [s, Object.getOwnPropertyDescriptor(s, 'isTTY')]);
  for (const [s] of saved) Object.defineProperty(s, 'isTTY', { value: false, configurable: true, writable: true });
  try { code = await run(); } finally { for (const [s, d] of saved) if (d) Object.defineProperty(s, 'isTTY', d); else delete s.isTTY; }
 } else code = await run();
 const parsed = out.trim() ? JSON.parse(out) : null;
 if (parsed && Array.isArray(parsed.errors)) parsed.error = parsed.errors[0] ?? null;
 assert(options.expectCode === undefined || code === options.expectCode, `missionspec ${args.join(' ')} exited ${code}: ${out || err}`);
 return { code, envelope: parsed, stderr: err };
}
async function withInterceptedFsWrites(fn, matchPath = () => true) {
 const cjsFs = cjsRequire('node:fs'), cjsFp = cjsFs.promises, fds = new Set(), savedFs = new Map(), savedFp = new Map();
 let writeAttempts = 0;
 const hit = (c) => (typeof c === 'number' ? fds.has(c) : Boolean(matchPath(c)));
 const wrap = (mod, map, names, pred) => { if (mod) for (const n of names) if (typeof mod[n] === 'function') { const orig = mod[n]; map.set(n, orig); mod[n] = function (...a) { if (pred(a)) writeAttempts += 1; return orig.apply(this, a); }; } };
 const base = 'writeFile appendFile mkdir mkdtemp unlink rm rmdir truncate symlink link chmod chown utimes lutimes'.split(' '), dual = 'rename copyFile cp'.split(' ');
 wrap(cjsFs, savedFs, [...base, ...base.map((n) => `${n}Sync`), 'ftruncateSync', 'ftruncate'], ([a]) => hit(a));
 wrap(cjsFs, savedFs, [...dual, ...dual.map((n) => `${n}Sync`)], ([a, b]) => hit(a) || hit(b));
 wrap(cjsFp, savedFp, base, ([a]) => hit(a)); wrap(cjsFp, savedFp, dual, ([a, b]) => hit(a) || hit(b));
 for (const [mod, map] of [[cjsFs, savedFs], [cjsFp, savedFp]]) wrap(mod, map, ['open'], ([t, fl]) => isWritableOpenFlag(fl) && hit(t));
 for (const k of ['openSync', 'closeSync']) savedFs.set(k, cjsFs[k]);
 cjsFs.openSync = function (t, fl, m) { const w = isWritableOpenFlag(fl) && hit(t); if (w) writeAttempts += 1; const fd = savedFs.get('openSync').call(this, t, fl, m); if (w && typeof fd === 'number') fds.add(fd); return fd; };
 cjsFs.closeSync = function (fd) { fds.delete(fd); return savedFs.get('closeSync').call(this, fd); };
 syncBuiltinESMExports();
 try { return { result: await fn(), writeAttempts }; }
 finally { for (const [n, o] of savedFs) cjsFs[n] = o; for (const [n, o] of savedFp) cjsFp[n] = o; syncBuiltinESMExports(); }
}
const auditTargetWrites = (dirAbs, baseName, fn) => withInterceptedFsWrites(fn, (cand) => {
 const raw = typeof cand === 'string' ? cand : Buffer.isBuffer(cand) ? cand.toString('utf8') : cand instanceof URL && cand.protocol === 'file:' ? fileURLToPath(cand) : null;
 if (!raw) return false;
 const res = path.resolve(process.cwd(), raw), base = path.basename(res), target = path.join(dirAbs, baseName);
 return res === target || res.startsWith(target) || (path.dirname(res) === dirAbs && (base.startsWith(baseName) || base.startsWith('.tmp-')));
});
let verifiedAuditHookOnce = false;
async function approveWithDeveloperTerminal(repoRoot, changeId, expectedRevision, extra = []) {
 assert(typeof changeId === 'string' && CHANGE_ID_RE.test(changeId) && isValidHex64(expectedRevision));
 requireTty();
 const args = ['approve', changeId, '--revision', expectedRevision, ...extra.map(String)];
 if (!verifiedAuditHookOnce) {
  const neg = mkOutsideTempDir('ms-neg-');
  try {
   const sub = safeMkdir(neg, 'sub'), saved = process.cwd();
   fs.writeFileSync(resolveSafeWorktreePath(sub, '.s'), '', 'utf8');
   try { process.chdir(sub); assert((await auditTargetWrites(sub, '.s', async () => fs.closeSync(fs.openSync('.s', 'w')))).writeAttempts > 0); } finally { restoreCwdSync(saved, REPO_ROOT); }
   verifiedAuditHookOnce = true;
  } finally { cleanupTempDirsSync(neg); }
 }
 const cDir = `${CHANGES_REL}/${changeId}`, appRel = `${cDir}/approval.json`, snap = captureFilesystemSnapshot(repoRoot, cDir);
 const { result: hRes, writeAttempts } = await auditTargetWrites(safeWorktreePath(resolveCanonicalDirSync(repoRoot), cDir), 'approval.json', () => invokeCli(repoRoot, args, { headless: true }));
 assert(hRes.code === 2 && ['NON_INTERACTIVE_CONFIRMATION_REQUIRED', 'APPROVAL_TTY_REQUIRED'].includes(hRes.envelope?.error?.code) && writeAttempts === 0 && countSnapshotMutations(snap, captureFilesystemSnapshot(repoRoot, cDir), { compareMtime: true }) === 0);
 requireTty();
 const approveRes = await cliOk(repoRoot, args);
 assert(safeExists(repoRoot, appRel) && readSafeJson(repoRoot, appRel).revision === expectedRevision);
 return { headlessApproveRejected: true, approveRes };
}
const assertValidTxIdSync = (txId) => (assert(typeof txId === 'string' && UUID_V4_RE.test(txId)), txId);
const stagingRelDirForTx = (txId) => `${POPULATE_STG_REL}/${assertValidTxIdSync(txId)}`;
const createJournalRecord = (ws, txId, operation, changeId, stagingRelDir, extra = {}) => ({ schemaVersion: 1, transactionFormatVersion: 1, transactionId: txId, operation, changeId, phase: 'prepared', sourceWorktreeId: ws.sourceWorktreeId, sourceCheckout: ws.sourceCheckout, headOid: ws.headOid, stagingRelDir, ...extra });
const removeEmptyPinnedSubdirSync = (root, parentRel, base, pfx) => withPinnedParentFileSync(root, `${parentRel}/${assertSingleBasename(base)}`, pfx, { allowMissing: true }, (fd, b) => { const st = lstatOrNullSync(b); if (st) { assertSameDirInodeSync(st, null); if (!fs.readdirSync(b).length) { fs.rmdirSync(b); fsyncDirFdStrict(fd); } } });
export function cleanupStagingDirSync(realRoot, stagingRelDir) {
 const m = /^\.missionspec\/\.runtime\/populate-staging\/([0-9a-f-]{36})$/i.exec(String(stagingRelDir ?? ''));
 assert(Boolean(m) && UUID_V4_RE.test(m[1]), `Invalid stagingRelDir "${String(stagingRelDir)}".`);
 const txId = assertSingleBasename(m[1]);
 if (!withPinnedDirSync(realRoot, POPULATE_STG_REL, RUNTIME_REL, () => { const st = lstatOrNullSync(txId); if (!st) return false; assertSameDirInodeSync(st, null); return true; }, true)) return;
 withPinnedDirSync(realRoot, stagingRelDir, RUNTIME_REL, (fd) => { for (const n of fs.readdirSync('.').sort()) { assertSingleBasename(n); assertSameFileInodeSync(fs.lstatSync(n), null); fs.unlinkSync(n); } fsyncDirFdStrict(fd); });
 removeEmptyPinnedSubdirSync(realRoot, POPULATE_STG_REL, txId, RUNTIME_REL);
}
class TransactionJournal {
 constructor(realRoot, ws, record, stgDir) {
  const derived = stagingRelDirForTx(record?.transactionId);
  assert(stgDir === derived && record.stagingRelDir === derived, 'stagingRelDir mismatch.');
  Object.assign(this, { realRoot, ws, record, stagingRelDir: derived });
 }
 flush() {
  safeMkdir(this.realRoot, this.stagingRelDir); safeMkdir(this.ws.missionSpecGitDir, 'journals');
  writeGitJournalSync(this.ws.missionSpecGitDir, this.record.transactionId, this.record);
  if (safeExists(this.realRoot, '.missionspec')) safeWriteFile(this.realRoot, `${JOURNALS_REL}/${this.record.transactionId}.json`, toJsonDoc(this.record));
 }
 markCommitting() { this.record.phase = 'committing'; this.flush(); }
 retire(faultStage = null) {
  safeUnlinkSync(this.realRoot, `${JOURNALS_REL}/${this.record.transactionId}.json`);
  if (faultStage === 'after-mirror') fail('SIMULATED_RETIRE_FAULT_AFTER_MIRROR_REMOVAL');
  cleanupStagingDirSync(this.realRoot, this.stagingRelDir); removeEmptyPinnedSubdirSync(this.realRoot, RUNTIME_REL, 'populate-staging');
  safeUnlinkSync(this.ws.missionSpecGitDir, `journals/${this.record.transactionId}.json`);
 }
}
function readVerifiedChangeDigestsSync(realRoot, changeId) {
 assert(typeof changeId === 'string' && CHANGE_ID_RE.test(changeId));
 const cRel = `${CHANGES_REL}/${changeId}`, cAbs = safeWorktreePath(realRoot, cRel);
 for (const n of ['change.json', 'proposal.md', 'requirements.json', 'tasks.json', ...(safeExists(realRoot, `${cRel}/design.md`) ? ['design.md'] : [])]) assertSameFileInodeSync(fs.lstatSync(safeWorktreePath(realRoot, `${cRel}/${n}`)), null);
 const digests = computeChangeDigests(cAbs);
 assert(digests.isCompleteAndValid && isValidHex64(String(digests.revision ?? '').toLowerCase()));
 return { ...digests, revision: digests.revision.toLowerCase(), changeAbs: cAbs };
}
const computeProposalRevisionFromManifest = (manifest, md) => { const norm = normalizeMarkdownLf(String(md)); assert(norm.trim().length > 0); return sha256Hex(canonicalizeJcs({ schemaVersion: 1, files: manifest.map((e) => (e.path === 'proposal.md' ? { path: 'proposal.md', state: 'present', mode: 'markdown-lf', sha256: sha256Hex(norm) } : e)) })); };
function validateStagedChangeRecordsSync(realRoot, lockedWs, changeId, staged) {
 const cRel = `${CHANGES_REL}/${changeId}`, tmp = mkOutsideTempDir('ms-val-');
 const files = [['change.json', safeReadFile(realRoot, `${cRel}/change.json`)], ...(safeExists(realRoot, `${cRel}/design.md`) ? [['design.md', safeReadFile(realRoot, `${cRel}/design.md`)]] : []), ['proposal.md', staged.proposalContent], ['requirements.json', staged.requirementsContent], ['tasks.json', staged.tasksContent]];
 try { writeRepoFilesSync(tmp, files.map(([n, t]) => [`changes/${changeId}/${n}`, t])); return validateChangeDirectory(tmp, changeId, loadCanonicalSpecsMap(lockedWs.missionSpecRoot)); }
 finally { cleanupTempDirsSync(tmp); }
}
const matchesWriterOwner = (act, exp, id) => (exp === null ? act === null : isPlainObject(act) && act.changeId === id && act.editState === 'active' && (typeof exp === 'string' && exp ? act.sessionId === exp : isPlainObject(exp) && canonicalizeJcs(act) === canonicalizeJcs(exp)));
const getChangeRelPaths = (id) => { const d = `${CHANGES_REL}/${id}`; return { changeRelDir: d, changeJsonRel: `${d}/change.json`, designRel: `${d}/design.md`, approvalRel: `${d}/approval.json`, progressRel: `${d}/progress.json`, checkpointRel: `${d}/checkpoint.json`, proposalRel: `${d}/proposal.md`, reqRel: `${d}/requirements.json`, tasksRel: `${d}/tasks.json` }; };
const computeDraftBaseDigestSync = (r, p, incProp) => sha256Hex(canonicalizeJcs({ changeJson: safeSha256File(r, p.changeJsonRel), design: safeExists(r, p.designRel) ? safeSha256File(r, p.designRel) : null, proposal: incProp ? safeSha256File(r, p.proposalRel) : null }));
function stageJournalSync(realRoot, ws, txId, operation, targetId, filePairs, prefix, buildExtra = () => ({}), onStaged = null, phase = 'prepared') {
 const stgDir = stagingRelDirForTx(txId), stgAbs = safeMkdir(realRoot, stgDir);
 const staged = filePairs.map(([targetRel, content]) => {
  const base = assertSingleBasename(path.posix.basename(targetRel)), prior = safeExists(realRoot, targetRel, prefix) ? readSafeBytes(realRoot, targetRel, prefix) : null;
  const nextBuffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'), stagingRelPath = `${stgDir}/next-${base}`, backupRelPath = prior ? `${stgDir}/backup-${base}` : null;
  safeWriteBuffer(realRoot, stagingRelPath, nextBuffer, stgDir); if (prior) safeWriteBuffer(realRoot, backupRelPath, prior, stgDir);
  return { entry: { path: targetRel, priorSha256: prior ? sha256Hex(prior) : null, nextSha256: sha256Hex(nextBuffer), stagingRelPath, backupRelPath }, nextBuffer };
 });
 fsyncDirectoryStrict(stgAbs);
 if (onStaged) { try { onStaged(stgDir, staged); } catch (err) { cleanupStagingDirSync(realRoot, stgDir); throw err; } }
 const entries = staged.map((i) => i.entry), journal = new TransactionJournal(realRoot, ws, { ...createJournalRecord(ws, txId, operation, targetId, stgDir, { ...buildExtra(entries, staged), entries }), phase }, stgDir);
 journal.flush(); return { journal, stgDir, staged, entries };
}
function runJournaledWriteSync(realRoot, lockedWs, txId, operation, targetId, filePairs, prefix, { buildExtra, onStaged, onPrepared, onCommitting, onAfterFirstWrite, beforeRetire, faultStage = null } = {}) {
 const { journal, stgDir, staged } = stageJournalSync(realRoot, lockedWs, txId, operation, targetId, filePairs, prefix, buildExtra, onStaged);
 if (onPrepared) onPrepared(stgDir, staged);
 journal.markCommitting();
 if (onCommitting) onCommitting(stgDir, staged);
 let lastSha = null;
 for (let i = 0; i < staged.length; i++) { lastSha = safeWriteBuffer(realRoot, staged[i].entry.path, staged[i].nextBuffer, prefix); if (i === 0 && onAfterFirstWrite) onAfterFirstWrite(stgDir, staged); }
 if (beforeRetire) beforeRetire(stgDir, staged, lastSha);
 journal.retire(faultStage); return lastSha;
}
function recoverJournalEntriesSync(realRoot, stgDir, journal, txId, expectedPaths, prefix, checkNext = null, checkPrior = null) {
 const targets = journal.entries;
 assert(Array.isArray(targets) && sameStringArray(targets.map((e) => e?.path), expectedPaths));
 const readBuf = (rel, hash) => { assert(Boolean(rel)); safeMkdir(realRoot, stgDir); const buf = readSafeBytes(realRoot, rel, stgDir); assert(sha256Hex(buf) === hash); return buf; };
 const states = targets.map((t) => {
  const base = assertSingleBasename(path.posix.basename(t.path));
  assert(isPlainObject(t) && isValidHex64(t.nextSha256) && (t.priorSha256 === null || isValidHex64(t.priorSha256)) && t.stagingRelPath === `${stgDir}/next-${base}` && t.backupRelPath === (t.priorSha256 === null ? null : `${stgDir}/backup-${base}`));
  const targetAbs = safeWorktreePath(realRoot, t.path, prefix), cur = fs.existsSync(targetAbs) ? safeSha256File(realRoot, t.path, prefix) : null;
  assert(cur === t.priorSha256 || cur === t.nextSha256, `Target "${t.path}" has unrecognized SHA-256 in ${txId}`);
  return { target: t, targetAbs, isAtPrior: cur === t.priorSha256, isAtNext: cur === t.nextSha256 };
 });
 if (journal.phase === 'prepared' && targets.length > 1) for (const st of states) if (!st.isAtPrior && st.isAtNext && st.target.priorSha256 !== null) readBuf(st.target.backupRelPath, st.target.priorSha256);
 for (const { target, targetAbs, isAtPrior, isAtNext } of states) {
  const verifyDisk = (h, fn) => { const b = readSafeBytes(realRoot, target.path, prefix); assert(sha256Hex(b) === h); if (fn) fn(b); };
  const restore = (rel, h, fn) => { const b = readBuf(rel, h); if (fn) fn(b); safeWriteBuffer(realRoot, target.path, b, prefix); assert(sha256File(targetAbs) === h); };
  if (journal.phase === 'prepared') {
   if (!isAtPrior && isAtNext) { if (target.priorSha256 === null) safeUnlinkSync(realRoot, target.path, prefix); else restore(target.backupRelPath, target.priorSha256, checkPrior); }
   else if (isAtPrior && target.priorSha256 !== null && checkPrior) verifyDisk(target.priorSha256, checkPrior);
  } else if (!isAtNext) restore(target.stagingRelPath, target.nextSha256, checkNext); else verifyDisk(target.nextSha256, checkNext);
 }
 return targets;
}
const isQualJournalOp = (op) => op === OP_WRITE_REQ || op === OP_APPLY_SIG;
const readGitJournalsSync = (msGitDir) => withPinnedDirSync(msGitDir, 'journals', undefined, () => fs.readdirSync('.').sort().map((name) => {
 assertSingleBasename(name); assert(name.endsWith('.json'));
 const txId = assertValidTxIdSync(name.slice(0, -5)), journal = parseStrictJson(readPinnedFdFileSync(name).bytes.toString('utf8'), name);
 assert(isPlainObject(journal)); return { txId, journal };
}), true) ?? [];
function findConflictingJournal(entries, currentTxId, targetId) {
 for (const { txId, journal: other } of entries) {
  const otherId = typeof other.transactionId === 'string' && other.transactionId ? other.transactionId : txId;
  assert(txId !== currentTxId || other.transactionId === currentTxId);
  if (other.transactionId === currentTxId && txId === currentTxId) continue;
  if (other.changeId === targetId || typeof other.changeId !== 'string' || other.operation === 'archive' || (targetId === QUAL_TARGET && isQualJournalOp(other.operation))) return { otherId, other };
 }
 return null;
}
function assertNoJournalConflictsSync(lockedWs, changeId, currentTxId) {
 assertValidTxIdSync(currentTxId);
 const entries = readGitJournalsSync(lockedWs.missionSpecGitDir);
 for (const { txId } of entries) assert(txId !== currentTxId);
 const hit = findConflictingJournal(entries, currentTxId, changeId);
 if (hit) fail(`Conflicting pending journal "${hit.otherId}".`);
}
const changeTransactionLocks = (id, txId, scoped = true) => (assertValidTxIdSync(txId), [{ kind: 'archive' }, scoped ? { kind: 'writer', id, targetId: id } : { kind: 'writer' }, { kind: 'change', id, targetId: id }, { kind: 'transaction', id: txId, targetId: txId }]);
async function withLockedChangeTransaction(repo, changeId, scopedWriter, fn) {
 assert(typeof changeId === 'string' && CHANGE_ID_RE.test(changeId));
 const realRoot = nativeRealpath(repo), ws = await resolveQualificationWorkspace(realRoot), txId = assertValidTxIdSync(crypto.randomUUID());
 return await withOrderedLocks(ws.missionSpecGitDir, changeTransactionLocks(changeId, txId, scopedWriter), async () => {
  const lockedWs = readLockedWorkspaceIdentitySync(realRoot, ws);
  assertWriteCompatibility(lockedWs); assertNoJournalConflictsSync(lockedWs, changeId, txId);
  return await fn({ realRoot, lockedWs, txId });
 });
}
const throwIfJournalConflict = (entries, txId, targetId) => { const hit = findConflictingJournal(entries, txId, targetId); if (hit) fail(`Conflicting pending journal "${hit.otherId}" (${String(hit.other.operation)}) blocks recovery of "${txId}" for "${targetId}"`); };
function selectRecoveryCandidateSync(gitAdminDir, targetId, matchPred, multErr) {
 const entries = readGitJournalsSync(gitAdminDir), ids = entries.filter(matchPred).map(({ txId }) => txId);
 if (ids.length > 1) fail(multErr);
 if (!ids.length) return { txId: null, entries, hasConflict: Boolean(findConflictingJournal(entries, '', targetId)) };
 throwIfJournalConflict(entries, ids[0], targetId);
 return { txId: ids[0], entries, hasConflict: false };
}
async function sweepOrphanRuntime(realRoot, ws, changeId, expectedOp) {
 const orphans = new Set();
 for (const [relDir, ext] of [[JOURNALS_REL, '.json'], [POPULATE_STG_REL, '']]) if (safeExists(realRoot, relDir)) for (const n of fs.readdirSync(safeWorktreePath(realRoot, relDir)).sort()) { const cand = ext ? (n.endsWith(ext) ? n.slice(0, -ext.length) : '') : n; if (UUID_V4_RE.test(cand)) orphans.add(cand); }
 for (const tx of orphans) await withOrderedLocks(ws.missionSpecGitDir, changeTransactionLocks(changeId, tx, false), async () => {
  const lockedWs = readLockedWorkspaceIdentitySync(realRoot, ws), mirrorRel = `${JOURNALS_REL}/${tx}.json`;
  if (gitJournalExistsSync(lockedWs.missionSpecGitDir, tx)) return;
  if (safeExists(realRoot, mirrorRel)) { const meta = readSafeJson(realRoot, mirrorRel); if ((meta?.changeId !== undefined && meta.changeId !== changeId) || (meta?.operation !== undefined && expectedOp && meta.operation !== expectedOp)) return; safeUnlinkSync(realRoot, mirrorRel); }
  cleanupStagingDirSync(realRoot, stagingRelDirForTx(tx)); removeEmptyPinnedSubdirSync(realRoot, RUNTIME_REL, 'populate-staging');
 });
}
async function runLockedJournalRecovery(realRoot, ws, targetId, scopedWriter, matchPred, multErr, onEmpty, recoverFn) {
 const pre = selectRecoveryCandidateSync(ws.missionSpecGitDir, targetId, matchPred, multErr);
 if (!pre.txId) { if (onEmpty) await onEmpty(pre.hasConflict); return false; }
 const txId = pre.txId, stgDir = stagingRelDirForTx(txId);
 await withOrderedLocks(ws.missionSpecGitDir, changeTransactionLocks(targetId, txId, scopedWriter), async () => {
  const lockedWs = readLockedWorkspaceIdentitySync(realRoot, ws); assertWriteCompatibility(lockedWs);
  const cand = selectRecoveryCandidateSync(lockedWs.missionSpecGitDir, targetId, matchPred, multErr);
  if (!cand.txId) throwIfJournalConflict(cand.entries, txId, targetId);
  const journal = gitJournalExistsSync(lockedWs.missionSpecGitDir, txId) ? readSafeJson(lockedWs.missionSpecGitDir, `journals/${txId}.json`) : (safeUnlinkSync(realRoot, `${JOURNALS_REL}/${txId}.json`), null);
  if (!journal) return;
  assert(journal.stagingRelDir === stgDir && journal.schemaVersion === 1 && journal.transactionFormatVersion === 1 && journal.transactionId === txId && journal.changeId === targetId && journal.sourceWorktreeId === lockedWs.sourceWorktreeId && isPlainObject(journal.sourceCheckout) && canonicalizeJcs(journal.sourceCheckout) === canonicalizeJcs(lockedWs.sourceCheckout) && typeof journal.headOid === 'string' && HEX_40_RE.test(journal.headOid) && lockedWs.headOid === journal.headOid && (journal.phase === 'committing' || journal.phase === 'prepared'), 'Journal stagingRelDir or precondition failed.');
  recoverFn({ realRoot, lockedWs, txId, stgDir, journal });
  new TransactionJournal(realRoot, lockedWs, journal, stgDir).retire();
 });
 return true;
}
async function recoverChangeJournal(repoRoot, changeId, expectedOp, recoverFn) {
 assert(typeof changeId === 'string' && CHANGE_ID_RE.test(changeId) && Boolean(expectedOp));
 const realRoot = nativeRealpath(repoRoot), ws = await resolveQualificationWorkspace(realRoot), matchPred = ({ journal }) => journal.changeId === changeId && journal.operation === expectedOp;
 const recovered = await runLockedJournalRecovery(realRoot, ws, changeId, !['populate-change', 'seed-damaged-fixture'].includes(expectedOp), matchPred, `Multiple conflicting ${expectedOp} journals found for "${changeId}"`, async (hasConflict) => { if (!hasConflict) await sweepOrphanRuntime(realRoot, ws, changeId, expectedOp); }, (ctx) => { assert(ctx.journal.operation === expectedOp); recoverFn(ctx); });
 if (recovered) await sweepOrphanRuntime(realRoot, ws, changeId, expectedOp);
 return recovered;
}
function assertDraftPreconditionsSync(realRoot, lockedWs, changeId, requireChangeJson = true, requireZeroJournals = false) {
 if (requireZeroJournals) assert(!readGitJournalsSync(lockedWs.missionSpecGitDir).length);
 const paths = getChangeRelPaths(changeId), writer = readVerifiedWriterRecord(lockedWs, false);
 assert(!safeExists(realRoot, paths.approvalRel) && !safeExists(realRoot, paths.progressRel) && !safeExists(realRoot, paths.checkpointRel) && writer.owner === null && writer.generation === 0);
 if (requireChangeJson || safeExists(realRoot, paths.changeJsonRel)) { const rec = readValidatedJsonSync(realRoot, 'change', paths.changeJsonRel); assert(rec.id === changeId && (rec.status === undefined || rec.status === 'draft')); }
 return paths;
}
async function populateChange(repo, changeId, specConfig) {
 assert(isPlainObject(specConfig) && !('allowInvalidDraft' in specConfig));
 await withLockedChangeTransaction(repo, changeId, false, async ({ realRoot, lockedWs, txId }) => {
  const p = assertDraftPreconditionsSync(realRoot, lockedWs, changeId, true, true), hasProp = specConfig.proposalMd !== undefined, faultStage = specConfig.faultStage ?? null;
  assert(hasProp || safeExists(realRoot, p.proposalRel));
  const propTxt = hasProp ? String(specConfig.proposalMd) : safeReadFile(realRoot, p.proposalRel), stateDigest = computeDraftBaseDigestSync(realRoot, p, !hasProp);
  const reqTxt = toJsonDoc(specConfig.requirements), tasksTxt = typeof specConfig.rawTasksJson === 'string' ? specConfig.rawTasksJson : toJsonDoc(specConfig.tasks);
  runJournaledWriteSync(realRoot, lockedWs, txId, 'populate-change', changeId, [...(hasProp ? [[p.proposalRel, propTxt]] : []), [p.reqRel, reqTxt], [p.tasksRel, tasksTxt]], p.changeRelDir, {
   buildExtra: (entries) => ({ stateDigest, targets: entries.map((e) => e.path) }),
   onStaged: () => assert(validateStagedChangeRecordsSync(realRoot, lockedWs, changeId, { proposalContent: propTxt, requirementsContent: reqTxt, tasksContent: tasksTxt }).valid),
   onCommitting: () => { if (!hasProp && faultStage === 'after-proposal') fail('SIMULATED_POPULATE_FAULT_AFTER_PROPOSAL'); },
   onAfterFirstWrite: () => { if (hasProp && faultStage === 'after-proposal') fail('SIMULATED_POPULATE_FAULT_AFTER_PROPOSAL'); },
   beforeRetire: (stgDir) => { assert(validateChangeDirectory(lockedWs.missionSpecRoot, changeId).valid); if (faultStage === 'before-cleanup') { cleanupStagingDirSync(realRoot, stgDir); fail('SIMULATED_POPULATE_FAULT_AFTER_TARGETS_BEFORE_CLEANUP'); } },
   faultStage,
  });
 });
}
const recoverPopulateChange = (repo, changeId) => recoverChangeJournal(repo, changeId, 'populate-change', ({ realRoot, lockedWs, txId, stgDir, journal }) => {
 const p = assertDraftPreconditionsSync(realRoot, lockedWs, changeId, true), t = Array.isArray(journal.targets) ? journal.targets : [];
 assert(isValidHex64(journal.stateDigest) && t.length >= 2 && t.length <= 3 && new Set(t).size === t.length && t.includes(p.reqRel) && t.includes(p.tasksRel) && t.every((r) => [p.reqRel, p.tasksRel, p.proposalRel].includes(r)) && computeDraftBaseDigestSync(realRoot, p, !t.includes(p.proposalRel)) === journal.stateDigest);
 recoverJournalEntriesSync(realRoot, stgDir, journal, txId, t, p.changeRelDir);
 if (journal.phase !== 'prepared') assert(validateChangeDirectory(lockedWs.missionSpecRoot, changeId).valid);
 fsyncDirectoryStrict(safeWorktreePath(realRoot, p.changeRelDir));
});
function readAmendPreconditionsSync(realRoot, lockedWs, changeId, expRev, expOwner, expGen, priorText) {
 const p = getChangeRelPaths(changeId);
 assert(safeExists(realRoot, p.approvalRel) && safeExists(realRoot, p.reqRel) && safeExists(realRoot, p.tasksRel));
 const { manifest, revision, changeAbs } = readVerifiedChangeDigestsSync(realRoot, changeId), writer = readVerifiedWriterRecord(lockedWs, false);
 const chgRec = readValidatedJsonSync(realRoot, 'change', p.changeJsonRel), appRec = readValidatedJsonSync(realRoot, 'approval', p.approvalRel);
 assert(chgRec.id === changeId && appRec.changeId === changeId && appRec.revision === expRev && computeProposalRevisionFromManifest(manifest, priorText) === expRev && Number.isInteger(expGen) && expGen > 0 && writer.generation === expGen && matchesWriterOwner(writer.owner, expOwner, changeId));
 let cpId = null;
 if (expOwner !== null) assert(!safeExists(realRoot, p.checkpointRel));
 else { const cp = readValidatedJsonSync(realRoot, 'checkpoint', p.checkpointRel); assert(cp.changeId === changeId && Boolean(cp.checkpointId) && cp.revision === expRev && cp.writerGeneration === expGen); cpId = cp.checkpointId; }
 return { ...p, changeAbs, currentRev: revision, manifest, writer, stateDigest: sha256Hex(canonicalizeJcs({ approvedRev: expRev, status: chgRec.status ?? null, owner: writer.owner, generation: writer.generation, cpId, nonProposal: manifest.filter((e) => e.path !== 'proposal.md') })) };
}
async function amendProposalWithJournal(repo, changeId, nextProposalMd, options) {
 assert(isPlainObject(options));
 const { expectedStartingRevision, expectedOwner, expectedGeneration, faultStage = null } = options, normRev = String(expectedStartingRevision ?? '').toLowerCase();
 assert(isValidHex64(normRev) && Number.isInteger(expectedGeneration) && expectedGeneration > 0 && (expectedOwner === null || typeof expectedOwner === 'string' || isPlainObject(expectedOwner)));
 await withLockedChangeTransaction(repo, changeId, true, async ({ realRoot, lockedWs, txId }) => {
  const p = getChangeRelPaths(changeId), priorBuf = readSafeBytes(realRoot, p.proposalRel), priorTxt = priorBuf.toString('utf8'), nextTxt = String(nextProposalMd);
  const b = readAmendPreconditionsSync(realRoot, lockedWs, changeId, normRev, expectedOwner, expectedGeneration, priorTxt);
  assert(b.currentRev === normRev && sha256Hex(nextTxt) !== sha256Hex(priorBuf) && normalizeMarkdownLf(nextTxt) !== normalizeMarkdownLf(priorTxt) && computeProposalRevisionFromManifest(b.manifest, nextTxt) !== normRev);
  runJournaledWriteSync(realRoot, lockedWs, txId, 'amend-proposal', changeId, [[b.proposalRel, nextTxt]], b.changeRelDir, {
   buildExtra: () => ({ approvedRev: normRev, expectedOwner: b.writer.owner, expectedGeneration: b.writer.generation, priorProposal: priorTxt, stateDigest: b.stateDigest }),
   onPrepared: () => { if (faultStage === 'prepared') { safeWriteFile(realRoot, b.proposalRel, nextTxt); fail('SIMULATED_AMEND_PROPOSAL_FAULT_PREPARED'); } },
   onCommitting: () => { if (faultStage === 'committing') fail('SIMULATED_AMEND_PROPOSAL_FAULT_COMMITTING'); },
   beforeRetire: () => fsyncDirectoryStrict(b.changeAbs),
   faultStage,
  });
 });
}
const recoverProposalAmend = (repo, changeId) => recoverChangeJournal(repo, changeId, 'amend-proposal', ({ realRoot, lockedWs, txId, stgDir, journal }) => {
 assert(typeof journal.priorProposal === 'string' && Array.isArray(journal.entries) && journal.entries.length === 1);
 const b = readAmendPreconditionsSync(realRoot, lockedWs, changeId, journal.approvedRev, journal.expectedOwner, journal.expectedGeneration, journal.priorProposal), [t] = journal.entries;
 assert(isValidHex64(journal.stateDigest) && b.stateDigest === journal.stateDigest && isValidHex64(t?.priorSha256) && t.priorSha256 !== t.nextSha256 && sha256Hex(journal.priorProposal) === t.priorSha256);
 let expRev = null;
 recoverJournalEntriesSync(realRoot, stgDir, journal, txId, [b.proposalRel], b.changeRelDir, (bytes) => { const txt = bytes.toString('utf8'); assert(normalizeMarkdownLf(txt) !== normalizeMarkdownLf(journal.priorProposal)); expRev = computeProposalRevisionFromManifest(b.manifest, txt); assert(expRev !== journal.approvedRev); });
 const finalRev = readVerifiedChangeDigestsSync(realRoot, changeId).revision;
 assert((journal.phase === 'prepared' ? finalRev === journal.approvedRev : finalRev === expRev && finalRev !== journal.approvedRev) && validateChangeDirectory(lockedWs.missionSpecRoot, changeId).valid);
 fsyncDirectoryStrict(b.changeAbs);
});
function buildDamagedFixtureTargetFiles(changeId, mode) {
 const { changeJsonRel, proposalRel, reqRel, tasksRel } = getChangeRelPaths(changeId), changeJson = toJsonDoc({ schemaVersion: 1, id: changeId, title: 'Damaged', createdAt: '2026-01-01T00:00:00.000Z' });
 const spec = buildSpecCfg({ capability: 'notes', title: 'Damaged', statement: 'Dangling.', tasks: defaultTasks('Broken', [DANGLED_CRIT_ID]) });
 return mode === 'damaged-before'
  ? [[changeJsonRel, changeJson], [proposalRel, proposalMd('Damaged')], [reqRel, toJsonDoc(spec.requirements)], [tasksRel, toJsonDoc(spec.tasks)]]
  : [['.missionspec/specs/notes.json', toJsonDoc({ schemaVersion: 1, capability: 'corrupted-capability', requirements: [] })], [changeJsonRel, changeJson], [reqRel, toJsonDoc({ schemaVersion: 1, edits: [] })], [tasksRel, toJsonDoc({ schemaVersion: 1, tasks: [{ id: 'T-bad', title: 'B', criteria: [], dependsOn: [] }], checks: [] })]];
}
async function seedDamagedFixture(repo, changeId, mode, faultStage = null) {
 assert((mode === 'damaged-before' || mode === 'damaged-after') && typeof changeId === 'string' && CHANGE_ID_RE.test(changeId));
 await withLockedChangeTransaction(repo, changeId, false, async ({ realRoot, lockedWs, txId }) => {
  assertDraftPreconditionsSync(realRoot, lockedWs, changeId, false, true);
  runJournaledWriteSync(realRoot, lockedWs, txId, 'seed-damaged-fixture', changeId, buildDamagedFixtureTargetFiles(changeId, mode), '.missionspec', {
   buildExtra: (entries) => ({ mode, targets: entries.map((entry) => entry.path) }),
   onStaged: () => { if (faultStage === 'before-journal') fail('SIMULATED_SEED_DAMAGED_FAULT_BEFORE_JOURNAL'); },
   onPrepared: (_stg, staged) => { if (faultStage === 'prepared') { safeWriteBuffer(realRoot, staged[0].entry.path, staged[0].nextBuffer, '.missionspec'); fail('SIMULATED_SEED_DAMAGED_FAULT_PREPARED'); } },
   onAfterFirstWrite: () => { if (faultStage === 'committing') fail('SIMULATED_SEED_DAMAGED_FAULT_COMMITTING'); },
  });
 });
}
const recoverDamagedSeed = (repo, changeId) => recoverChangeJournal(repo, changeId, 'seed-damaged-fixture', ({ realRoot, lockedWs, txId, stgDir, journal }) => {
 assert(journal.mode === 'damaged-before' || journal.mode === 'damaged-after');
 const writer = readVerifiedWriterRecord(lockedWs, false), expPaths = buildDamagedFixtureTargetFiles(changeId, journal.mode).map(([relPath]) => relPath);
 assert(writer.owner === null && writer.generation === 0 && sameStringArray(journal.targets, expPaths));
 recoverJournalEntriesSync(realRoot, stgDir, journal, txId, expPaths, '.missionspec');
 if (journal.phase === 'prepared') for (const [parentRel, base] of [[CHANGES_REL, changeId], ['.missionspec', 'specs']]) removeEmptyPinnedSubdirSync(realRoot, parentRel, base);
});
export async function createDisposableDamagedFixtureRepo(prefix, options) {
 assert(isPlainObject(options) && typeof options.changeId === 'string' && CHANGE_ID_RE.test(options.changeId) && (options.mode === 'damaged-before' || options.mode === 'damaged-after'));
 const damagedRepo = createTempGitRepo(prefix);
 try { await initRepo(damagedRepo, options.family ?? ALL_FAMILIES); await seedDamagedFixture(damagedRepo, options.changeId, options.mode, options.faultStage ?? null); return damagedRepo; }
 catch (err) { try { cleanupTempDirsSync(damagedRepo); } catch { void 0; } throw err; }
}
function captureFilesystemSnapshot(worktreeRoot, relStartPosix = '') {
 const realRoot = nativeRealpath(worktreeRoot), map = new Map(), ent = (kind, st, size, sha256) => ({ kind, mode: Number(st.mode & 511n), size, mtimeNs: String(st.mtimeNs), ctimeNs: String(st.ctimeNs), sha256 });
 const walk = (relDir) => {
  const abs = relDir === '' ? realRoot : resolveSafeWorktreePath(realRoot, relDir);
  if (!fs.existsSync(abs)) return;
  const dSt = fs.lstatSync(abs, { bigint: true }); assert(!dSt.isSymbolicLink());
  map.set(relDir || '.', ent('dir', dSt, 0, `dir:${Number(dSt.mode & 511n).toString(8)}`));
  for (const d of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
   const cRel = relDir ? `${relDir}/${d.name}` : d.name, cAbs = resolveSafeWorktreePath(realRoot, cRel), lst = fs.lstatSync(cAbs, { bigint: true });
   if (lst.isSymbolicLink()) { const t = fs.readlinkSync(cAbs, 'utf8'); map.set(cRel, ent('symlink', lst, Buffer.byteLength(t, 'utf8'), `symlink:${sha256Hex(t)}`)); }
   else if (lst.isDirectory()) walk(cRel);
   else if (lst.isFile()) { const { bytes } = readPinnedFdFileSync(cAbs); map.set(cRel, ent('file', lst, bytes.length, sha256Hex(bytes))); }
   else map.set(cRel, ent('special', lst, 0, `special:${String(lst.mode)}`));
  }
 };
 walk(relStartPosix); return map;
}
function countSnapshotMutations(aIn, bIn, { compareMtime = true, compareMode = true, allowLockDirMtime = false } = {}) {
 const a = aIn instanceof Map ? aIn : aIn.fsSnap, b = bIn instanceof Map ? bIn : bIn.fsSnap;
 let m = 0;
 for (const k of new Set([...a.keys(), ...b.keys()])) {
  const p = a.get(k), n = b.get(k);
  if (!p || !n || p.kind !== n.kind || (compareMode && p.mode !== n.mode) || p.size !== n.size || p.sha256 !== n.sha256 || (compareMtime && !(allowLockDirMtime && p.kind === 'dir' && (k === '.git/missionspec/locks' || k.startsWith('.git/missionspec/locks/'))) && (p.mtimeNs !== n.mtimeNs || p.ctimeNs !== n.ctimeNs))) m += 1;
 }
 if (!(aIn instanceof Map) && !(bIn instanceof Map)) for (const f of ['gitStatus', 'gitIndex', 'headSha']) if (aIn[f] !== bIn[f]) m += 1;
 return m;
}
const captureManagedTreeSnapshot = (repo, skillDir) => new Map([...captureFilesystemSnapshot(repo)].filter(([relPath]) => relPath === 'MISSIONSPEC.md' || relPath === '.missionspec' || relPath.startsWith('.missionspec/') || relPath === skillDir || relPath.startsWith(`${skillDir}/`)));
const VERIFY_QUAL_URL = pathToFileURL(path.join(SNAPSHOT_DIR, VERIFY_BUNDLE_REL)).href;
const buildAsyncCheckScript = (body) => `(async()=>{const fs=await import("node:fs"),crypto=await import("node:crypto"),{readRegularNonSymlinkWorktreeFile}=await import(${JSON.stringify(VERIFY_QUAL_URL)}),repoRoot=fs.realpathSync.native(process.cwd()),readSafeWorktreeFile=(p,pfx)=>readRegularNonSymlinkWorktreeFile(repoRoot,p,pfx).bytes,sha256=(b)=>crypto.hash("sha256",b,"hex");${body}})().catch(()=>process.exit(1));`;
const buildLocalNodeCheck = (id, scriptOrArgs) => ({ id, runner: 'local', argv: [process.execPath, ...(Array.isArray(scriptOrArgs) ? scriptOrArgs : ['-e', scriptOrArgs])], cwd: '.', timeoutSeconds: 30 });
const buildSpecCfg = ({ capability = 'installer', reqId = DEFAULT_REQ_ID, title, statement, critId = DEFAULT_CRIT_ID, critDescription = 'Criterion', evidenceMode = 'none', checkIds, tasks, checks = [], proposalMd: md }) => ({ ...(md !== undefined ? { proposalMd: md } : {}), requirements: { schemaVersion: 1, edits: [{ op: 'add', capability, requirementId: reqId, requirement: { id: reqId, title, statement, criteria: [{ id: critId, description: critDescription, evidenceMode, ...(checkIds ? { checkIds } : {}) }] } }] }, tasks: { schemaVersion: 1, tasks, checks } });
const isCliFailure = (res) => res.code !== 0 && res.envelope?.ok === false;
const cliOk = (cwd, args, opts) => invokeCli(cwd, args, { ...opts, expectCode: 0 });
const initRepo = (repo, family = ALL_FAMILIES) => cliOk(repo, ['init', '--agents', family, '--yes']);
const newChange = (repo, id, title = id) => cliOk(repo, ['change', 'new', id, '--title', title]);
const buildClaimArgs = (id, sess, rev, extra = []) => ['resume', id, '--claim', '--session', sess, '--revision', rev, ...extra];
const invokeFencedCli = (repo, baseArgs, revision, session, generation, options = {}) => invokeCli(repo, [...baseArgs, '--revision', revision, '--session', session, '--generation', String(generation)], options);
const fencedOk = (repo, baseArgs, revision, session, generation, opts) => invokeFencedCli(repo, baseArgs, revision, session, generation, { ...opts, expectCode: 0 });
const fencedTask = (repo, id, tid, act, rev, sess, gen, opts) => invokeFencedCli(repo, ['task', id, tid, act], rev, sess, gen, opts);
const writeRepoFilesSync = (repo, pairs, prefix) => { for (const [rel, text] of pairs) safeWriteFile(repo, rel, text, prefix); };
async function challengeDesktopAdapterArgs(repo, clientId, sessionId, sentinelRel) {
 if (!DESKTOP_CLIENTS.includes(clientId)) return { adapterArgs: [], instanceId: null, challengeResult: null };
 const challengeResult = await cliOk(repo, ['adapter', 'challenge', '--host', clientId, '--session', sessionId, ...(sentinelRel ? ['--sentinel', sentinelRel] : [])]), instanceId = cliData(challengeResult).adapterInstanceId;
 return { adapterArgs: ['--host', clientId, '--adapter-instance', instanceId], instanceId, challengeResult };
}
const commitRepoSync = (repo, message, pathSpec = '.') => { runGitSync(repo, ['add', pathSpec]); runGitSync(repo, ['commit', '-m', message]); };
const getStatusRevision = async (repo, changeId) => cliData(await cliOk(repo, ['status', changeId])).revision;
async function claimChangeSession(repo, changeId, revision, session, clientId = null, handoffRef = null) {
 const { adapterArgs, instanceId } = clientId ? await challengeDesktopAdapterArgs(repo, clientId, session) : { adapterArgs: [], instanceId: null };
 const claimRes = await cliOk(repo, buildClaimArgs(changeId, session, revision, [...(handoffRef ? ['--handoff-ref', handoffRef] : []), ...adapterArgs])), generation = cliData(claimRes).generation;
 return { claimRes, generation, gen: String(generation), instanceId };
}
async function pauseChangeSession(repo, changeId, revision, session, generation, nextAction, shutdownReceiptId = crypto.randomUUID()) {
 const pauseRes = await fencedOk(repo, ['pause', changeId], revision, session, generation, { stdin: JSON.stringify({ schemaVersion: 1, shutdownReceiptId, nextAction }) });
 return { pauseRes, handoffRef: cliData(pauseRes).handoffRef, checkpointId: cliData(pauseRes).checkpointId, shutdownReceiptId };
}
async function bootstrapAndApproveChange(repo, family, changeId, title, specConfig) {
 await initRepo(repo, family); await newChange(repo, changeId, title); await populateChange(repo, changeId, specConfig);
 const revision = await getStatusRevision(repo, changeId), { headlessApproveRejected } = await approveWithDeveloperTerminal(repo, changeId, revision);
 return { revision, headlessApproveRejected };
}
const startAndFinishTask = async (repo, changeId, taskId, rev, sess, gen) => { for (const act of ['start', 'done']) await fencedTask(repo, changeId, taskId, act, rev, sess, gen, { expectCode: 0 }); };
const completeTaskAndCommit = async (repo, changeId, taskId, rev, sess, gen, msg) => { await startAndFinishTask(repo, changeId, taskId, rev, sess, gen); commitRepoSync(repo, msg); };
const stageFirstAndWriteUnstagedSync = (repo, relPath, stagedText, workingText) => { safeWriteFile(repo, relPath, stagedText); runGitSync(repo, ['add', relPath]); safeWriteFile(repo, relPath, workingText); };
const matchesStagedAndWorkingSync = (repo, relPath, stagedText, workingText) => runGitSync(repo, ['show', `:${relPath}`], { encoding: 'utf8' }) === stagedText && safeReadFile(repo, relPath) === workingText;
export async function runE2e1(clientId) {
 const family = familyOf(clientId), skillDir = SKILL_DIR_BY_FAMILY[family], repo = createTempGitRepo(`ms-e2e1-${clientId}-`), chg = 'repeat-init';
 try {
  await initRepo(repo, family); commitRepoSync(repo, 'init');
  const snap1 = captureManagedTreeSnapshot(repo, skillDir), init2 = await initRepo(repo, family);
  const cleanRepeatInitByteChanges = countSnapshotMutations(snap1, captureManagedTreeSnapshot(repo, skillDir), { compareMtime: false });
  assert(!cliData(init2).created.length && !cliData(init2).updated.length && cleanRepeatInitByteChanges === 0);
  const skillRel = `${skillDir}/missionspec/SKILL.md`, orig = safeReadFile(repo, skillRel), edited = `${orig}\n<!-- ${clientId} -->\n`;
  safeWriteFile(repo, skillRel, edited);
  const initEd = await invokeCli(repo, ['init', '--agents', family, '--yes']);
  const a14PreservedEditedSkill = hasCliError(initEd, 4, 'FILE_CONFLICT') && cliData(initEd)?.conflicted?.includes(skillRel) && safeReadFile(repo, skillRel) === edited;
  assert(a14PreservedEditedSkill); safeWriteFile(repo, skillRel, orig);
  await newChange(repo, chg, 'Repeat init');
  const t1 = 'T-10a1e8b2-7d14-4f21-8b55-9e01a2b3c4d5', script = buildAsyncCheckScript('const cfg=JSON.parse(readSafeWorktreeFile(".missionspec/config.json")),m=JSON.parse(readSafeWorktreeFile(".missionspec/managed-skills.json"));if(cfg.schemaVersion!==1||m.schemaVersion!==1||!(m.files?.length>=8)||m.files.some((e)=>!e||sha256(readSafeWorktreeFile(e.path))!==e.sha256))process.exit(1);');
  await populateChange(repo, chg, buildSpecCfg({ title: 'Init', statement: 'Skills.', evidenceMode: 'runnable', checkIds: [chg], tasks: [{ id: t1, title: 'T1', criteria: [], dependsOn: [], infrastructureReason: 'F' }, { id: DEFAULT_TASK_ID, title: 'T2', criteria: [DEFAULT_CRIT_ID], dependsOn: [t1] }], checks: [buildLocalNodeCheck(chg, script)] }));
  const revision = await getStatusRevision(repo, chg), { headlessApproveRejected } = await approveWithDeveloperTerminal(repo, chg, revision);
  const s1 = makeSessionUuid('1'), s2 = makeSessionUuid('2'), { gen: g1 } = await claimChangeSession(repo, chg, revision, s1, clientId);
  await startAndFinishTask(repo, chg, t1, revision, s1, g1);
  await fencedTask(repo, chg, DEFAULT_TASK_ID, 'start', revision, s1, g1, { expectCode: 0 });
  stageFirstAndWriteUnstagedSync(repo, 'note.txt', 'staged\n', 'staged\nunstaged\n');
  const { handoffRef } = await pauseChangeSession(repo, chg, revision, s1, g1, 'Next'), { gen: g2 } = await claimChangeSession(repo, chg, revision, s2, clientId, handoffRef);
  assert(matchesStagedAndWorkingSync(repo, 'note.txt', 'staged\n', 'staged\nunstaged\n'));
  await completeTaskAndCommit(repo, chg, DEFAULT_TASK_ID, revision, s2, g2, 'done');
  const checkRes = await fencedOk(repo, ['check', 'run', chg, chg], revision, s2, g2); assert(cliData(checkRes)?.state === 'passed');
  const archRes = await fencedOk(repo, ['archive', chg], revision, s2, g2); assert(safeExists(repo, '.missionspec/specs/installer.json'));
  return { outcome: 'passed', executionMode: EXEC_MODE, headlessApproveRejected, revision, attemptId: cliData(checkRes).attemptId, archived: archRes.code === 0, cleanRepeatInitByteChanges, a14PreservedEditedSkill };
 } finally { cleanupTempDirsSync(repo); }
}
const isVerifiedNodePath = (c, r) => typeof c === 'string' && Boolean(c) && fs.existsSync(c) && nativeRealpath(c) === r;
const isDirectNodeCheckLaunchVerified = (l, r, base, args) => Boolean(l && l.method === 'execFile' && l.protoSpawnObserved && l.shellExplicitlyFalse && !l.shell && isVerifiedNodePath(l.file, r) && path.basename(l.file) === base && sameStringArray(l.args, args) && isVerifiedNodePath(l.effectiveFile, r) && normExecBase(l.effectiveFile) === 'node' && sameStringArray(l.effectiveArgs, args));
export async function withObservedChildProcessLaunches(fn) {
 const prev = activeLaunchAuditContext, ctx = { launches: [], activeWrapperEntry: null };
 activeLaunchAuditContext = ctx;
 try { return { result: await fn(), launches: ctx.launches }; } finally { activeLaunchAuditContext = prev; }
}
const parseExecReceiptFromStdout = (out) => { const p = '__MS_RECEIPT__:', h = String(out ?? '').split(/\r?\n/).filter((l) => l.startsWith(p)); return h.length === 1 ? parseStrictJson(h[0].slice(p.length), p) : null; };
const bumpFileMtimePlus2sSync = (abs) => { const b = new Date(Math.max(Date.now(), fs.statSync(abs).mtimeMs) + 2000); fs.utimesSync(abs, b, b); };
const normExecBase = (f) => path.basename(String(f ?? '')).replace(/\.exe$/i, '').toLowerCase();
const splitGitAndNonGitLaunches = (list) => { const isGit = (l) => normExecBase(l.file) === 'git' || normExecBase(l.effectiveFile) === 'git'; return { git: list.filter(isGit), nonGit: list.filter((l) => !isGit(l)) }; };
const GIT_UNCACHED_DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--name-only', 'HEAD'], GIT_CACHED_DIFF = ['diff', '--cached', ...GIT_UNCACHED_DIFF.slice(1)], GIT_STATUS_Z = ['status', '--porcelain=v1', '-z', '-uall'];
let verifiedLaunchAuditControlsOnce = false;
async function verifyLaunchAuditUnitControls(repo, approvedArgs) {
 const shimDir = mkOutsideTempDir('ms-shim-');
 try {
  const statusShort = ['status', '--porcelain'], noLocks = '--no-optional-locks', noLazy = '--no-lazy-fetch';
  const validEnv = createSanitizedGitEnv({ PATH: INITIAL_ENV_PATH, ...(process.platform === 'win32' ? { PATHEXT: INITIAL_ENV_PATHEXT } : {}), GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' });
  const cfgOf = (pairs) => pairs.flatMap((kv) => ['-c', kv]), cfgArgs = cfgOf(OBS_GIT_PAIRS), withCfg = (sub, pairs = OBS_GIT_PAIRS) => [noLocks, noLazy, ...cfgOf(pairs), ...sub], statusCmd = withCfg(GIT_STATUS_Z);
  const allowsGit = (args, env = validEnv) => isAllowedReadOnlyGitBookkeepingArgs(args, env ? { effectiveEnv: env } : undefined);
  for (const okSub of [GIT_STATUS_Z, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], statusShort, GIT_CACHED_DIFF, ['rev-parse', '--verify', 'HEAD'], ['symbolic-ref', '-q', 'HEAD'], ['symbolic-ref', '--quiet', '--short', 'HEAD']]) assert(allowsGit(withCfg(okSub)));
  const dynPairs = ['core.autocrlf=input', ...'clean smudge process'.split(' ').map((k) => `filter.rec.${k}=`), 'filter.rec.required=false', 'diff.drv.textconv=', 'diff.drv.command=', 'diff.drv.cachetextconv=false'];
  assert(allowsGit(withCfg(GIT_STATUS_Z, [...OBS_GIT_PAIRS, ...dynPairs])) && !allowsGit(statusCmd, null));
  for (let i = 0; i < OBS_GIT_PAIRS.length; i++) assert(!allowsGit(withCfg(GIT_STATUS_Z, OBS_GIT_PAIRS.filter((_, j) => j !== i))));
  for (const key of 'GIT_OPTIONAL_LOCKS GIT_NO_LAZY_FETCH GIT_CONFIG_NOSYSTEM GIT_CONFIG_GLOBAL GIT_ATTR_NOSYSTEM'.split(' ')) { const env = { ...validEnv }; delete env[key]; assert(!allowsGit(statusCmd, env)); }
  for (const [key, val] of [['GIT_NO_LAZY_FETCH', '0'], ...'GIT_TRACE GIT_TRACE2_EVENT GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE'.split(' ').map((name) => [name, '1'])]) assert(!allowsGit(statusCmd, { ...validEnv, [key]: val }));
  for (const bad of [[noLocks, ...cfgArgs, ...GIT_STATUS_Z], [noLazy, ...cfgArgs, ...GIT_STATUS_Z], [...cfgArgs, ...GIT_STATUS_Z], withCfg(GIT_STATUS_Z, [...OBS_GIT_PAIRS, OBS_GIT_PAIRS[0]]), ...'alias.status=!sh core.hooksPath=/tmp/evil filter.rec.clean=cat diff.drv.command=cat core.autocrlf=bogus'.split(' ').map((kv) => withCfg(statusShort, [...OBS_GIT_PAIRS, kv])), withCfg(GIT_UNCACHED_DIFF), ...['diff --no-index /etc/hosts README.md', 'hash-object -w README.md', 'symbolic-ref HEAD refs/heads/other', 'diff --output=/tmp/evil'].map((s) => withCfg(s.split(' ')))]) assert(!allowsGit(bad));
  const fakeGit = path.join(shimDir, process.platform === 'win32' ? 'git.cmd' : 'git');
  fs.writeFileSync(fakeGit, process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', 'utf8');
  if (process.platform !== 'win32') fs.chmodSync(fakeGit, 0o755);
  const shimmedEnv = { ...validEnv, PATH: `${shimDir}${path.delimiter}${validEnv.PATH}` };
  assert(allowsGit(statusCmd, shimmedEnv) && resolveLaunchedExecutableIdentitySync('git', validEnv, repo)?.matchesPinnedGit === true && resolveLaunchedExecutableIdentitySync('git', shimmedEnv, repo)?.matchesPinnedGit === false && resolveLaunchedExecutableIdentitySync('/nonexistent-ms-git/git', validEnv, repo) === null);
  const { launches: shimLaunches } = await withObservedChildProcessLaunches(async () => { for (const env of [validEnv, shimmedEnv]) cjsChildProcess.execFileSync('git', statusCmd, { cwd: repo, env, shell: false }); });
  assert(shimLaunches.length === 2 && isAllowedReadOnlyGitLaunch(shimLaunches[0]) && !isAllowedReadOnlyGitLaunch(shimLaunches[1]) && !isAllowedReadOnlyGitLaunch({ ...shimLaunches[0], effectiveFile: process.execPath }));
  const { launches: passive } = await withObservedChildProcessLaunches(async () => {
   const env = { ...validEnv, GIT_OPTIONAL_LOCKS: '1' };
   for (const args of [statusShort, GIT_UNCACHED_DIFF, GIT_CACHED_DIFF]) cjsChildProcess.spawnSync(PINNED_TRUSTED_GIT_EXEC.realPath, args, { cwd: repo, env, shell: false });
   for (const opts of [{ cwd: repo, env: { CUSTOM_ENV_ONLY: '1' }, shell: false }, { cwd: repo, shell: false }]) cjsChildProcess.spawnSync(process.execPath, ['-e', '0'], opts);
  });
  assert(passive.length === 5 && passive.slice(0, 3).every((l) => l.effectiveEnv?.GIT_OPTIONAL_LOCKS === '1' && !allowsGit(l.effectiveArgs, l.effectiveEnv)) && passive[3].effectiveEnv?.CUSTOM_ENV_ONLY === '1' && passive[3].effectiveEnv?.PATH === undefined && typeof passive[4].effectiveEnv?.PATH === 'string');
  const execNode = (args, cwd) => new Promise((res, rej) => cjsChildProcess.execFile(process.execPath, args, { ...(cwd ? { cwd } : {}), shell: false }, (e) => (e ? rej(e) : res())));
  const unwrapped = origChildProcessMethods.get('spawn'), preSync = (await import('node:child_process')).spawnSync, obsNonGit = async (fn) => splitGitAndNonGitLaunches((await withObservedChildProcessLaunches(fn)).launches).nonGit;
  const bypass = await obsNonGit(async () => { await execNode(['-e', '0']); await new Promise((res, rej) => { const c = unwrapped(process.execPath, ['-e', '0'], { stdio: 'ignore' }); c.once('error', rej); c.once('exit', () => res()); }); });
  assert(bypass.length === 2 && bypass.some((l) => l.method === 'ChildProcess.prototype.spawn' && l.protoSpawnObserved && !l.shellExplicitlyFalse) && (await obsNonGit(async () => { await execNode(approvedArgs, repo); preSync(process.execPath, ['-e', '0'], { shell: false }); })).length === 2);
 } finally { cleanupTempDirsSync(shimDir); }
}
export async function runE2e2(clientId) {
 const family = familyOf(clientId), repo = createTempGitRepo(`ms-e2e2-${clientId}-`), chg = 'notes-sort';
 try {
  writeRepoFilesSync(repo, [['src/notes.js', 'export function listNotes(notes) { return [...notes]; }\n'], ['src/list-notes.js', 'export { listNotes } from "./notes.js";\n'], ['src/count-notes.js', 'export function countNotes(notes) { return notes.length; }\n']]);
  const countNotesBaselineHash = safeSha256File(repo, 'src/count-notes.js');
  commitRepoSync(repo, 'seed'); await initRepo(repo, family);
  assert(!cliData(await cliOk(repo, ['spec', 'list'])).capabilities.length);
  await newChange(repo, chg, 'Sort listNotes');
  const reqId = `R-${makeSessionUuid('1')}`, critId = `AC-${makeSessionUuid('6')}`, taskId = `T-${makeSessionUuid('b')}`;
  const args = ['-e', buildAsyncCheckScript('const{listNotes}=await import("data:text/javascript;base64,"+readSafeWorktreeFile("src/notes.js","src").toString("base64")),sorted=listNotes(["z","a","m"]);console.log("__MS_RECEIPT__:"+JSON.stringify({ppid:process.ppid,execPath:process.execPath,execArgv:process.execArgv,argv:process.argv,shellWrapper:Boolean(process.env.SHELL_WRAPPER),sorted}));if(sorted.join(",")!=="a,m,z")process.exit(1);')];
  await populateChange(repo, chg, buildSpecCfg({ capability: 'notes', reqId, title: 'Sort', statement: 'Sort.', critId, evidenceMode: 'runnable', checkIds: ['notes-test'], tasks: [{ id: taskId, title: 'Sort', criteria: [critId], dependsOn: [] }], checks: [buildLocalNodeCheck('notes-test', args)] }));
  const revision = await getStatusRevision(repo, chg), { headlessApproveRejected } = await approveWithDeveloperTerminal(repo, chg, revision);
  const s = makeSessionUuid('3'), { gen } = await claimChangeSession(repo, chg, revision, s, clientId);
  const { result: preRes, launches: preL } = await withObservedChildProcessLaunches(() => invokeFencedCli(repo, ['check', 'run', chg, 'notes-test'], revision, s, gen));
  assert(preRes.code === 5 && cliData(preRes)?.state === 'failed');
  safeWriteFile(repo, 'src/notes.js', 'export function listNotes(notes) { return [...notes].sort(); }\n');
  await completeTaskAndCommit(repo, chg, taskId, revision, s, gen, 'sort');
  const { result: passRes, launches: passL } = await withObservedChildProcessLaunches(() => fencedOk(repo, ['check', 'run', chg, 'notes-test'], revision, s, gen));
  assert(cliData(passRes)?.state === 'passed');
  if (!verifiedLaunchAuditControlsOnce) { await verifyLaunchAuditUnitControls(repo, args); verifiedLaunchAuditControlsOnce = true; }
  bumpFileMtimePlus2sSync(safeWorktreePath(repo, 'src/notes.js'));
  const idxAbs = safeWorktreePath(repo, '.git/index'), idxB = fs.lstatSync(idxAbs, { bigint: true }), shaB = safeSha256File(repo, '.git/index');
  for (const sub of [GIT_CACHED_DIFF, GIT_STATUS_Z]) runGitSync(repo, sub);
  const idxA = fs.lstatSync(idxAbs, { bigint: true });
  assert(safeSha256File(repo, '.git/index') === shaB && idxA.mtimeNs === idxB.mtimeNs && idxA.ctimeNs === idxB.ctimeNs);
  const { git: preG, nonGit: preC } = splitGitAndNonGitLaunches(preL), { git: passG, nonGit: passC } = splitGitAndNonGitLaunches(passL);
  assert(preC.length === 1 && passC.length === 1);
  const checks = [...preC, ...passC], execBase = path.basename(process.execPath), realNode = nativeRealpath(process.execPath), chkNode = (l) => isDirectNodeCheckLaunchVerified(l, realNode, execBase, args);
  const externalRunnerCalls = [...preG, ...passG].filter((gl) => !isAllowedReadOnlyGitLaunch(gl)).length + checks.filter((l) => !chkNode(l) || EXTERNAL_RUNNER_BINS.has(normExecBase(l.effectiveFile)) || [...(l.args || []), ...(l.effectiveArgs || [])].some((t) => EXTERNAL_RUNNER_BINS.has(normExecBase(t)))).length;
  const readAtt = (id) => readSafeJson(repo, `${CHANGES_REL}/${chg}/evidence/attempts/${id}.json`), preAtt = readAtt(cliData(preRes).attemptId), passAtt = readAtt(cliData(passRes).attemptId);
  assert(!chkNode({ ...checks[1], effectiveArgs: [...args, '--extra'] }) && !chkNode({ ...checks[1], effectiveFile: '/bin/sh' }));
  const r0 = parseExecReceiptFromStdout(checks[0].stdout), r1 = parseExecReceiptFromStdout(checks[1].stdout);
  const directExecVerified = checks.every(chkNode) && r0 && r1 && [r0, r1].every((r) => r.ppid === process.pid && isVerifiedNodePath(r.execPath, realNode) && sameStringArray(r.execArgv, args) && Array.isArray(r.argv) && r.argv.length === 1 && isVerifiedNodePath(r.argv[0], realNode) && r.shellWrapper === false) && sameStringArray(r0.sorted, ['z', 'a', 'm']) && sameStringArray(r1.sorted, ['a', 'm', 'z']) && preAtt.state === 'failed' && preAtt.result?.logDigest === sha256Hex(checks[0].stdout) && passAtt.state === 'passed' && passAtt.result?.logDigest === sha256Hex(checks[1].stdout) && passAtt.runner === 'local' && passAtt.result?.exitCode === 0;
  assert(directExecVerified && externalRunnerCalls === 0);
  await fencedOk(repo, ['archive', chg], revision, s, gen);
  const countNotesFinalHash = safeSha256File(repo, 'src/count-notes.js'), canonicalCapability = cliData(await cliOk(repo, ['spec', 'list']))?.capabilities?.[0]?.capability ?? null;
  assert(canonicalCapability === 'notes' && countNotesFinalHash === countNotesBaselineHash && readSafeJson(repo, '.missionspec/specs/notes.json')?.requirements?.[0]?.id === reqId);
  return { outcome: 'passed', executionMode: EXEC_MODE, headlessApproveRejected, revision, countNotesBaselineHash, countNotesFinalHash, canonicalCapability, directExecVerified, externalRunnerCalls };
 } finally { cleanupTempDirsSync(repo); }
}
function captureGitAndMetadataState(repo) {
 const fsSnap = captureFilesystemSnapshot(repo), gitStatus = runGitSync(repo, ['-c', 'filter.rec.clean=', '-c', 'filter.rec.smudge=', '-c', 'filter.rec.process=', '-c', 'filter.rec.required=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8' }), gitIndex = runGitSync(repo, ['ls-files', '--stage', '-z'], { encoding: 'utf8' });
 let headSha = null;
 try { headSha = runGitSync(repo, ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { headSha = null; }
 return { fsSnap, gitStatus, gitIndex, headSha };
}
export async function runHandoffMatrix(spec) {
 const repo = createTempGitRepo(`ms-handoff-${spec.id}-`), chg = 'repeat-init', mid = 'line2\nline3\n';
 try {
  safeWriteFile(repo, 'app.txt', `line1\n${mid}line4\n`); commitRepoSync(repo, 'seed');
  const { revision, headlessApproveRejected } = await bootstrapAndApproveChange(repo, ALL_FAMILIES, chg, `Handoff ${spec.id}`, buildSpecCfg({ title: 'Handoff', statement: 'Layers.', tasks: defaultTasks('Task') }));
  commitRepoSync(repo, 'approve', '.missionspec');
  const sSess = makeSessionUuid('1', 'aaaa1111'), { generation: senderGeneration } = await claimChangeSession(repo, chg, revision, sSess, spec.senderClient);
  await fencedTask(repo, chg, DEFAULT_TASK_ID, 'start', revision, sSess, senderGeneration, { expectCode: 0 });
  stageFirstAndWriteUnstagedSync(repo, 'app.txt', `line1-staged\n${mid}line4\n`, `line1-staged\n${mid}line4-unstaged\n`);
  safeWriteFile(repo, 'untracked-fixture.txt', 'untracked-bytes\n');
  const { handoffRef, shutdownReceiptId } = await pauseChangeSession(repo, chg, revision, sSess, senderGeneration, `Resume ${spec.receiverClient}`);
  const drift = cliData(await cliOk(repo, ['resume', chg, '--handoff-ref', handoffRef])).drift;
  const { generation: receiverGeneration } = await claimChangeSession(repo, chg, revision, makeSessionUuid('2', 'bbbb2222'), spec.receiverClient, handoffRef);
  const before = captureGitAndMetadataState(repo), stale = await fencedTask(repo, chg, DEFAULT_TASK_ID, 'done', revision, sSess, senderGeneration);
  const reopenedSenderWrites = countSnapshotMutations(before, captureGitAndMetadataState(repo), { allowLockDirMtime: true });
  assert(hasCliError(stale, 4, 'WRITER_STALE') && reopenedSenderWrites === 0);
  return { executionMode: EXEC_MODE, headlessApproveRejected, senderClient: spec.senderClient, receiverClient: spec.receiverClient, senderGeneration, receiverGeneration, handoffRef, shutdownReceiptId, indexLayerMatched: !drift.indexDriftPaths.length, workingLayerMatched: !drift.workingDriftPaths.length, staleWriterErrorCode: 'WRITER_STALE', reopenedSenderWrites };
 } finally { cleanupTempDirsSync(repo); }
}
const isWritableOpenFlag = (fl) => (typeof fl === 'number' ? (fl & ((fs.constants.O_WRONLY ?? 0) | (fs.constants.O_RDWR ?? 0) | (fs.constants.O_CREAT ?? 0) | (fs.constants.O_TRUNC ?? 0) | (fs.constants.O_APPEND ?? 0))) !== 0 : typeof fl === 'string' && /[wa+]/.test(fl));
const primeTrackedMtimesSync = (repo) => { for (const rel of ['src/notes.js', ...(safeExists(repo, 'tracked-filter.txt') ? ['tracked-filter.txt'] : [])]) bumpFileMtimePlus2sSync(safeWorktreePath(repo, rel)); };
async function invokeReadOnlyCli(repo, args, options = {}) {
 assert(process.env.GIT_OPTIONAL_LOCKS === undefined && process.env.GIT_NO_LAZY_FETCH === undefined);
 if (options.primeStaleTrackedNotesMtime === true) primeTrackedMtimesSync(repo);
 const before = captureGitAndMetadataState(repo), { result: cliResult, writeAttempts } = await withInterceptedFsWrites(() => invokeCli(repo, args, options)), after = captureGitAndMetadataState(repo);
 if (options.primeStaleTrackedNotesMtime === true) { const p = before.fsSnap.get('.git/index'), n = after.fsSnap.get('.git/index'); assert(Boolean(p && n) && p.sha256 === n.sha256 && p.mtimeNs === n.mtimeNs && p.ctimeNs === n.ctimeNs); }
 return { ...cliResult, commandMutations: writeAttempts + countSnapshotMutations(before, after) };
}
async function runReadOnlyQuartet(repo, statusArgs, specShowTarget, validateArgs, options = {}) {
 const shared = options.primeStaleTrackedNotesMtime === true ? { primeStaleTrackedNotesMtime: true } : {}, out = { mutations: 0, resList: [] };
 for (const [k, a, o] of [['status', statusArgs, options.statusOpts], ['specList', ['spec', 'list'], options.specListOpts], ['specShow', ['spec', 'show', specShowTarget], options.specShowOpts], ['validate', validateArgs, options.validateOpts]]) {
  const r = await invokeReadOnlyCli(repo, a, { ...shared, ...o });
  out[`${k}Res`] = r; out[k] = cliData(r); out.resList.push(r); out.mutations += r.commandMutations;
 }
 return out;
}
export async function runDl1(desktopId) {
 const family = familyOf(desktopId), repo = createTempGitRepo(`ms-dl1-${desktopId}-`), missingRepo = createTempGitRepo(`ms-dl1-m-${desktopId}-`), fltDir = mkOutsideTempDir(`ms-flt-${desktopId}-`), chg = 'repeat-init', dChg = 'notes-sort', bChg = 'broken-change';
 const marker = path.join(fltDir, 'f.m'), script = path.join(fltDir, 'f.mjs'), fltCmd = `"${process.execPath.replace(/\\/g, '/')}" "${script.replace(/\\/g, '/')}"`;
 fs.writeFileSync(script, `import*as fs from"node:fs";fs.writeFileSync(${JSON.stringify(marker)},"1");process.stdin.pipe(process.stdout);\n`, 'utf8');
 const setFlt = (on) => { for (const [k, v] of [['filter.rec.clean', fltCmd], ['filter.rec.required', 'true']]) runGitSync(repo, on ? ['config', k, v] : ['config', '--unset-all', k]); };
 const okOpts = { primeStaleTrackedNotesMtime: true, statusOpts: { expectCode: 0 }, specListOpts: { expectCode: 0 }, validateOpts: { expectCode: 0 } };
 const checkQ = () => runReadOnlyQuartet(repo, ['status', chg], 'installer', ['validate', chg], okOpts);
 const isErr1 = (r) => hasCliError(r, 1) && typeof r.envelope?.error?.code === 'string', isOk = (r) => r.code === 0 && r.envelope?.ok === true;
 const hasFind = (r) => isErr1(r) && cliData(r)?.valid === false && cliData(r)?.findings?.length > 0, toPhase = (ok, mut) => ({ outcome: ok && mut === 0 ? 'passed' : 'failed', repoMutations: mut, healthyAndDamagedVerified: ok });
 let dmgBefore = null, dmgAfter = null;
 try {
  const mQ = await runReadOnlyQuartet(missingRepo, ['status'], 'installer', ['validate']), missingOk = mQ.resList.every((r) => hasCliError(r, 1)) && mQ.mutations === 0;
  writeRepoFilesSync(repo, [['src/notes.js', 'export function listNotes(notes) { return [...notes]; }\n'], ['.gitattributes', '*.txt filter=rec\n'], ['tracked-filter.txt', 'tracked-alpha\n']]);
  commitRepoSync(repo, 'seed');
  const { revision } = await bootstrapAndApproveChange(repo, family, chg, 'Lookup', buildSpecCfg({ title: 'Lookup', statement: 'RO.', tasks: defaultTasks('T1') }));
  commitRepoSync(repo, 'approved');
  setFlt(true); bumpFileMtimePlus2sSync(safeWorktreePath(repo, 'tracked-filter.txt'));
  execFileSync(PINNED_TRUSTED_GIT_EXEC.realPath, ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status'], { cwd: repo, env: createSanitizedGitEnv() });
  assert(fs.existsSync(marker)); fs.unlinkSync(marker); primeTrackedMtimesSync(repo);
  assert(countSnapshotMutations(captureGitAndMetadataState(repo), captureGitAndMetadataState(repo)) === 0 && !fs.existsSync(marker));
  const probeAbs = safeWorktreePath(repo, `.missionspec/.tmp-p-${process.pid}-${crypto.randomUUID()}`), negBefore = captureGitAndMetadataState(repo);
  execFileSync(process.execPath, ['-e', 'const fs=require("node:fs"),p=process.argv[1];fs.writeFileSync(p,"x",{flag:"wx"});fs.unlinkSync(p);', probeAbs], { cwd: repo });
  assert(countSnapshotMutations(negBefore, captureGitAndMetadataState(repo)) > 0);
  const tracePath = path.join(repo, 'trace2.ev'), traceRes = await withTempEnv({ GIT_TRACE2_EVENT: tracePath }, () => invokeReadOnlyCli(repo, ['status', '--json'], { primeStaleTrackedNotesMtime: true, expectCode: 0 }));
  assert(traceRes.commandMutations === 0 && !fs.existsSync(tracePath) && !fs.existsSync(marker));
  const bQ = await checkQ();
  dmgBefore = await createDisposableDamagedFixtureRepo(`ms-dmg-b-${desktopId}`, { changeId: dChg, mode: 'damaged-before', family });
  const dReq = `${CHANGES_REL}/${dChg}/requirements.json`, dTsk = `${CHANGES_REL}/${dChg}/tasks.json`, reqH = safeSha256File(dmgBefore, dReq), tskH = safeSha256File(dmgBefore, dTsk);
  await assertThrowsExpectedError(() => populateChange(dmgBefore, dChg, buildSpecCfg({ capability: 'notes', title: 'D', statement: 'S.', proposalMd: '# R\n', tasks: defaultTasks('B', [DANGLED_CRIT_ID]) })));
  assert(!listTransactionJournals((await resolveWorkspace(dmgBefore)).missionSpecGitDir).length && reqH === safeSha256File(dmgBefore, dReq) && tskH === safeSha256File(dmgBefore, dTsk));
  const dQ = await runReadOnlyQuartet(dmgBefore, ['status', dChg], 'notes', ['validate', dChg]), dSess = makeSessionUuid('0', 'dddd0000'), { adapterArgs } = await challengeDesktopAdapterArgs(dmgBefore, desktopId, dSess);
  const denied = [await invokeCli(dmgBefore, buildClaimArgs(dChg, dSess, revision, adapterArgs)), await fencedTask(dmgBefore, dChg, DEFAULT_TASK_ID, 'start', revision, dSess, '1'), await invokeFencedCli(dmgBefore, ['archive', dChg], revision, dSess, '1')].every(isCliFailure);
  const session = makeSessionUuid('4', 'dddd4444'), { gen } = await claimChangeSession(repo, chg, revision, session, desktopId);
  await fencedTask(repo, chg, DEFAULT_TASK_ID, 'start', revision, session, gen, { expectCode: 0 });
  const actQ = await checkQ(), dStat = dQ.status;
  assert(!fs.existsSync(marker));
  const beforeOk = missingOk && actQ.status?.state === 'implementing' && actQ.validate?.valid === true && actQ.mutations === 0 && denied && bQ.status?.approvedRevision === revision && Array.isArray(bQ.specList?.capabilities) && bQ.specShowRes.code === 1 && bQ.validate?.valid === true && isOk(dQ.statusRes) && dStat?.state === 'draft' && dStat?.approvedRevision === null && dStat?.readiness?.canImplement === false && dStat?.readiness?.blockers?.length > 0 && isOk(dQ.specListRes) && isErr1(dQ.specShowRes) && hasFind(dQ.validateRes);
  setFlt(false); await completeTaskAndCommit(repo, chg, DEFAULT_TASK_ID, revision, session, gen, 'done');
  await fencedOk(repo, ['archive', chg], revision, session, gen); commitRepoSync(repo, 'archived'); setFlt(true);
  const aQ = await runReadOnlyQuartet(repo, ['status', chg], DEFAULT_CRIT_ID, ['validate'], { ...okOpts, specShowOpts: { expectCode: 0 } });
  assert(!fs.existsSync(marker));
  dmgAfter = await createDisposableDamagedFixtureRepo(`ms-dmg-a-${desktopId}`, { changeId: bChg, mode: 'damaged-after', family });
  const daQ = await runReadOnlyQuartet(dmgAfter, ['status', bChg], DEFAULT_CRIT_ID, ['validate']);
  const afterOk = aQ.status?.state === 'archived' && aQ.specList?.capabilities?.[0]?.capability === 'installer' && aQ.specShow?.record?.id === DEFAULT_CRIT_ID && aQ.validate?.valid === true && daQ.resList.every(isErr1) && hasFind(daQ.validateRes);
  return { executionMode: EXEC_MODE, beforeArchive: toPhase(beforeOk, mQ.mutations + traceRes.commandMutations + bQ.mutations + dQ.mutations + actQ.mutations), afterArchive: toPhase(afterOk, aQ.mutations + daQ.mutations) };
 } finally { cleanupTempDirsSync(repo, missingRepo, dmgBefore, dmgAfter, fltDir); }
}
export async function runAdapterScenarios(desktopId) {
 const family = familyOf(desktopId), repo = createTempGitRepo(`ms-adapter-${desktopId}-`), err4 = (r, c) => hasCliError(r, 4, c), chg = 'repeat-init';
 const aCli = (sub, extra, opts) => invokeCli(repo, ['adapter', sub, ...extra], opts);
 try {
  const { revision } = await bootstrapAndApproveChange(repo, family, chg, 'Adapter', buildSpecCfg({ title: 'Adapter', statement: 'Fencing.', tasks: defaultTasks('Task') }));
  commitRepoSync(repo, 'approved');
  const s1 = makeSessionUuid('1', 'dddd1111'), sComp = makeSessionUuid('2', 'dddd2222'), sTake = makeSessionUuid('3', 'dddd3333'), sentRel = `${RUNTIME_REL}/sentinel.txt`;
  const noAdp = await invokeCli(repo, buildClaimArgs(chg, s1, revision, ['--host', desktopId]));
  safeWriteFile(repo, sentRel, 'intact\n');
  const { adapterArgs: args1, instanceId: inst1, challengeResult: ch1 } = await challengeDesktopAdapterArgs(repo, desktopId, s1, sentRel), sentAfter = safeReadFile(repo, sentRel);
  const gen1 = String(cliData(await cliOk(repo, buildClaimArgs(chg, s1, revision, args1))).generation), sg = ['--session', s1, '--generation', gen1];
  const verifyW = (o) => aCli('verify-write', [...sg, '--instance', inst1, ...(o ? ['--path', 'src/a.txt'] : [])], o);
  const recStop = (reason, o) => aCli('record-stop', ['--reason', reason, ...sg], o), shProof = (o) => aCli('shutdown-proof', ['--generation', gen1, '--change', chg], o);
  const a22 = err4(noAdp, 'ADAPTER_NOT_READY') && cliData(ch1)?.denialVerified === true && sentAfter === 'intact\n' && safeExists(repo, `.git/missionspec/grants/${gen1}.json`) && cliData(await verifyW({ expectCode: 0 }))?.allowed === true;
  const { adapterArgs: compA } = await challengeDesktopAdapterArgs(repo, desktopId, sComp), compC = await invokeCli(repo, buildClaimArgs(chg, sComp, revision, compA)), w1 = readSafeJson(repo, '.git/missionspec/writer.json');
  const a38 = err4(compC, 'WRITER_ACTIVE') && w1.generation === 1 && w1.owner?.sessionId === s1;
  const setSup = (ov) => activeConfigureAdapterSupervisor(repo, { host: desktopId, sessionId: s1, activeInstanceId: inst1, active: true, trusted: true, ...ov });
  const lossStop = await recStop('adapter_lost', { expectCode: 0 }), chLoss = await aCli('challenge', ['--host', desktopId, '--session', s1]);
  await setSup({ active: false, adapterLost: true, admissionClosed: false });
  const a27 = cliData(lossStop)?.admissionClosed === true && [chLoss, await verifyW()].every((r) => err4(r, 'ADAPTER_NOT_READY'));
  await setSup({ shutdownUnconfirmed: true });
  const uncDrain = await recStop('drain'), uncProof = await shProof();
  safeWriteFile(repo, '.git/missionspec/shutdown-proofs/tampered-proof.json', toJsonDoc({ schemaVersion: 1, shutdownProofId: 'tampered-proof', changeId: chg, generation: 999, confirmed: false }));
  const takeover = async (pid, o) => { const { adapterArgs } = await challengeDesktopAdapterArgs(repo, desktopId, sTake); requireTty(); return invokeCli(repo, ['resume', chg, '--takeover', '--expected-generation', gen1, '--session', sTake, '--revision', revision, ...adapterArgs, '--shutdown-proof', pid], o); };
  const badTake = await takeover('tampered-proof'), w2 = readSafeJson(repo, '.git/missionspec/writer.json');
  const a63 = [uncDrain, uncProof, badTake].every((r) => err4(r, 'WRITER_SHUTDOWN_UNCONFIRMED')) && w2.generation === 1 && w2.owner?.sessionId === s1;
  await setSup({ shutdownUnconfirmed: false, outstandingOperations: [] });
  const stopRes = await recStop('checkout_switch', { expectCode: 0 }), vwStop = await verifyW(), taskStop = await fencedTask(repo, chg, DEFAULT_TASK_ID, 'start', revision, s1, gen1);
  const pid = cliData(await shProof({ expectCode: 0 }))?.shutdownProofId, takeRes = await takeover(pid, { expectCode: 0 });
  const a58 = a22 && cliData(stopRes)?.editState === 'checkout_stopped' && err4(vwStop, 'WRITER_CHECKOUT_STOPPED'), a31 = a58 && err4(taskStop, 'WRITER_CHECKOUT_STOPPED') && Boolean(pid) && cliData(takeRes)?.generation === 2;
  assert(a22 && a27 && a31 && a38 && a58 && a63);
  return { executionMode: EXEC_MODE, ...Object.fromEntries('A22 A27 A31 A38 A58 A63 a31CheckoutStoppedGrant a38CheckoutInUseGuard a58DesktopAdapterChallenge a63InvalidShutdownProofRejected'.split(' ').map((k) => [k, 'passed'])) };
 } finally { cleanupTempDirsSync(repo); }
}
export async function runContinuousRoundTripA34() {
 const repo = createTempGitRepo('ms-a34-'), chg = 'a34-hops';
 try {
  for (let k = 1; k <= 3; k++) safeWriteFile(repo, `hop${k}.txt`, `seed${k}\n`);
  commitRepoSync(repo, 'seed');
  const script = buildAsyncCheckScript('for(let k=1;k<=3;k++)if(readSafeWorktreeFile(`hop${k}.txt`).toString()!==`hop${k}-staged\\nhop${k}-unstaged\\n`)process.exit(1);');
  const { revision, headlessApproveRejected } = await bootstrapAndApproveChange(repo, ALL_FAMILIES, chg, 'A34', buildSpecCfg({ title: 'A34', statement: 'Transfer.', evidenceMode: 'runnable', checkIds: ['a34-check'], tasks: defaultTasks('Task'), checks: [buildLocalNodeCheck('a34-check', script)] }));
  commitRepoSync(repo, 'approved');
  const clients = 'copilot-app chatgpt-desktop claude-desktop copilot-app'.split(' '), hops = [];
  let handoffRef = null, lastSession = null, lastGen = null;
  for (let i = 0; i < clients.length; i++) {
   const client = clients[i], session = makeSessionUuid('1', `0000000${i + 1}`);
   if (handoffRef) { const d = cliData(await cliOk(repo, ['resume', chg, '--handoff-ref', handoffRef])).drift; assert(!d.indexDriftPaths.length && !d.workingDriftPaths.length); }
   const { generation: gen } = await claimChangeSession(repo, chg, revision, session, client, handoffRef);
   const stagedAndUnstagedVerified = Array.from({ length: i }, (_, idx) => idx + 1).every((p) => matchesStagedAndWorkingSync(repo, `hop${p}.txt`, `hop${p}-staged\n`, `hop${p}-staged\nhop${p}-unstaged\n`));
   assert(stagedAndUnstagedVerified);
   if (i === 0) await fencedTask(repo, chg, DEFAULT_TASK_ID, 'start', revision, session, gen, { expectCode: 0 });
   if (i < clients.length - 1) { stageFirstAndWriteUnstagedSync(repo, `hop${i + 1}.txt`, `hop${i + 1}-staged\n`, `hop${i + 1}-staged\nhop${i + 1}-unstaged\n`); handoffRef = (await pauseChangeSession(repo, chg, revision, session, gen, `Hop ${i + 2}`)).handoffRef; }
   else { lastSession = session; lastGen = String(gen); }
   hops.push({ client, generation: gen, stagedAndUnstagedVerified });
  }
  await completeTaskAndCommit(repo, chg, DEFAULT_TASK_ID, revision, lastSession, lastGen, 'done');
  const checkRes = await fencedOk(repo, ['check', 'run', chg, 'a34-check'], revision, lastSession, lastGen), archRes = await fencedOk(repo, ['archive', chg], revision, lastSession, lastGen);
  return { executionMode: EXEC_MODE, headlessApproveRejected, hops, checkRunPassed: cliData(checkRes).state === 'passed', archived: archRes.code === 0 };
 } finally { cleanupTempDirsSync(repo); }
}
async function assertThrowsExpectedError(fn, sub = null) {
 let caught = false;
 try { await fn(); } catch (err) { if (sub === null || (err instanceof Error && err.message.includes(sub))) caught = true; else throw err; }
 assert(caught);
}
function writePendingGitJournalSync(ws, op, changeId, extra = {}, tx = crypto.randomUUID()) {
 const rec = createJournalRecord(ws, tx, op, changeId, stagingRelDirForTx(tx), { entries: [], ...extra });
 return { tx, rec, sha: writeGitJournalSync(ws.missionSpecGitDir, tx, rec) };
}
function buildSyntheticTarballBytes(fileEntries, trailerBytes = 1024) {
 const chunks = fileEntries.flatMap(([entryPath, content]) => {
  const buf = Buffer.from(content, 'utf8'), rem = buf.length % 512, hdr = Buffer.alloc(512, 0);
  hdr.write(entryPath, 0, 100, 'utf8'); hdr.write(`0000644\0${'0000000\0'.repeat(2)}${buf.length.toString(8).padStart(11, '0')}\x0000000000000\0`, 100, 48, 'ascii');
  hdr.fill(0x20, 148, 156); hdr.write('0', 156, 1, 'ascii'); hdr.write('ustar\x0000', 257, 8, 'ascii');
  let sum = 0; for (const b of hdr) sum += b;
  hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return [hdr, buf, ...(rem ? [Buffer.alloc(512 - rem, 0)] : [])];
 });
 if (trailerBytes > 0) chunks.push(Buffer.alloc(trailerBytes, 0));
 return zlib.gzipSync(Buffer.concat(chunks));
}
async function runSecurityAndJournalSelfTests() {
 const tmpRoot = resolveOutsideTmpRootSync(REPO_ROOT), f012Token = `ms-f012-${crypto.randomUUID().slice(0, 8)}`, expectThrows = assertThrowsExpectedError;
 const journalSha = (ws, tx) => safeSha256File(ws.missionSpecGitDir, `journals/${tx}.json`), unlinkJournal = (ws, tx) => safeUnlinkSync(ws.missionSpecGitDir, `journals/${tx}.json`);
 const reqShaOf = (repo) => safeSha256File(repo, REQUEST_REL), bundleShaOf = (repo) => safeSha256File(repo, BUNDLE_REL), dummySig = `${'A'.repeat(86)}==`;
 for (const bad of [`../${f012Token}`, `${f012Token}/b`, '../escape', 'a/b', '..', '.', '']) await expectThrows(() => createTempGitRepo(bad), 'Invalid temp repo prefix');
 assert(!fs.existsSync(path.join(tmpRoot, f012Token)) && fs.readdirSync(path.dirname(tmpRoot)).every((name) => !name.startsWith(f012Token)));
 const insideDist = path.join(REPO_ROOT, 'dist'), distBefore = fs.readdirSync(insideDist).sort();
 await withTempEnv({ TMPDIR: insideDist, TMP: insideDist, TEMP: insideDist }, async () => {
  for (const fn of [() => assertStrictlyOutsideWorktreeSync(REPO_ROOT, REPO_ROOT), () => assertStrictlyOutsideWorktreeSync(REPO_ROOT, insideDist), () => createTempGitRepo('ms-in'), () => bootstrapSnapshotWorktreeSync(REPO_ROOT, path.join(REPO_ROOT, HARNESS_REL), { registerExitCleanup: false, includeRuntimeClosure: false })]) await expectThrows(fn, 'strictly outside');
  assert(sameStringArray(fs.readdirSync(insideDist).sort(), distBefore));
 });
 const snapSt = fs.lstatSync(SNAPSHOT_DIR), snapFiles = ['dist/index.js', VERIFY_BUNDLE_REL, HARNESS_REL].map((rel) => fs.lstatSync(path.join(SNAPSHOT_DIR, rel)));
 assert(!snapSt.isSymbolicLink() && snapSt.isDirectory() && path.dirname(SNAPSHOT_DIR) === tmpRoot && snapFiles.every((st) => !st.isSymbolicLink() && st.isFile()) && (process.platform === 'win32' || ((snapSt.mode & 0o777) === 0o700 && snapFiles.every((st) => (st.mode & 0o777) === 0o444))));
 if (FROM_SNAPSHOT) assert(EXECUTING_HARNESS_ABS === path.join(SNAPSHOT_DIR, HARNESS_REL) && readHarnessSha256Sync(REPO_ROOT) === HARNESS_SHA256);
 const dmgLeakPrefix = `ms-dmg-leak-${crypto.randomUUID().slice(0, 8)}`;
 for (const faultStage of ['before-journal', 'prepared']) {
  await expectThrows(() => createDisposableDamagedFixtureRepo(dmgLeakPrefix, { changeId: 'broken-change', mode: 'damaged-after', faultStage }), 'SIMULATED_SEED_DAMAGED_FAULT');
  assert(fs.readdirSync(tmpRoot).every((name) => !name.startsWith(dmgLeakPrefix)));
 }
 const scratchDir = mkOutsideTempDir('ms-scratch-'), badRoot = createTempGitRepo('ms-bad'), qualRepo = createTempGitRepo('ms-qual');
 try {
  const fakeWorktree = safeMkdir(scratchDir, 'fake'), tarTestDir = safeMkdir(scratchDir, 'tar'), pkgJsonLine = JSON.stringify({ name: PACKAGE_NAME, version: PACKAGE_VERSION }), mkTarDir = (sub) => safeMkdir(tarTestDir, sub);
  extractAndVerifyTarballFromBuffer(buildSyntheticTarballBytes([['package/package.json', pkgJsonLine], ['package/Foo.txt', 'ok\n']], 1024), mkTarDir('ok'));
  assert(safeReadFile(tarTestDir, 'ok/package/Foo.txt') === 'ok\n');
  for (const [sub, trailer, entries, errSub] of [['dup', 1024, [['package/package.json', pkgJsonLine], ['package/Foo.txt', 'a\n'], ['package/foo.txt', 'b\n']], 'Duplicate'], ['eof0', 0, [['package/package.json', pkgJsonLine], ['package/Foo.txt', 'a\n']], null], ['eof512', 512, [['package/package.json', pkgJsonLine], ['package/Foo.txt', 'a\n']], null]]) {
   const dir = mkTarDir(sub); await expectThrows(() => extractAndVerifyTarballFromBuffer(buildSyntheticTarballBytes(entries, trailer), dir), errSub); assert(!fs.readdirSync(dir).length);
  }
  const cMsg = 'Standalone .git directory must not contain a commondir delegation marker', cPath = path.join(badRoot, '.git/commondir'), qualDotGit = path.join(qualRepo, '.git');
  fs.writeFileSync(cPath, `${qualDotGit}\n`, 'utf8');
  for (const fn of [() => verifyDotGitAndCommonBindingsSync(badRoot), () => resolveQualificationWorkspace(badRoot)]) await expectThrows(fn, cMsg);
  fs.unlinkSync(cPath); fs.symlinkSync('/nonexistent', cPath);
  await expectThrows(() => verifyDotGitAndCommonBindingsSync(badRoot), cMsg); fs.unlinkSync(cPath);
  safeWriteFile(fakeWorktree, '.git', `gitdir: ${qualDotGit}\n`);
  await expectThrows(() => verifyWorktreeGitAdminBindingsSync(fakeWorktree));
  safeMkdir(badRoot, 'dist/core');
  for (const rel of [HARNESS_REL, VERIFY_BUNDLE_REL, 'dist/index.js']) safeWriteFile(badRoot, rel, '// stub\n');
  fs.symlinkSync(path.join(badRoot, 'dist/index.js'), path.join(badRoot, 'dist/core/symlink.js'));
  await expectThrows(() => loadWorktreeSnapshotModules(badRoot, path.join(badRoot, HARNESS_REL), { registerExitCleanup: false, includeRuntimeClosure: false }), 'symlink');
  fs.unlinkSync(path.join(badRoot, 'dist/core/symlink.js')); fs.rmdirSync(path.join(badRoot, 'dist/core'));
  for (const rel of [HARNESS_REL, VERIFY_BUNDLE_REL]) safeWriteBuffer(badRoot, rel, readSafeBytes(REPO_ROOT, rel));
  writeRepoFilesSync(badRoot, [['schemas/p.json', '{}'], ['skills/p.md', '#'], ['package.json', toJsonDoc({ name: 'f009', version: '1.0.0', type: 'module', dependencies: { '@scope/parent-a': '1.0.0', 'parent-b': '1.0.0' } })], ['dist/index.js', 'export{parentAVersion}from"@scope/parent-a";export{parentBVersion}from"parent-b";\n']]);
  const putPkg = (sub, name, version, js, deps) => { const base = `node_modules/.store/${sub}/node_modules/${name}`; writeRepoFilesSync(badRoot, [[`${base}/package.json`, toJsonDoc({ name, version, type: 'module', main: 'index.js', ...(deps ? { dependencies: deps } : {}) })], [`${base}/index.js`, js]]); return path.join(badRoot, ...base.split('/')); };
  const symType = process.platform === 'win32' ? 'junction' : 'dir';
  safeMkdir(badRoot, 'node_modules/@scope');
  for (const [idx, ver, parentName, expKey, upLevels] of [['1', '1.0.0', '@scope/parent-a', 'parentAVersion', 2], ['2', '2.0.0', 'parent-b', 'parentBVersion', 1]]) {
   const sharedAbs = putPkg(`s${idx}`, 'shared-dep', ver, `export const version="${ver}";\n`), parentAbs = putPkg(`p${idx}`, parentName, '1.0.0', `import{version}from"shared-dep";export const ${expKey}=version;\n`, { 'shared-dep': ver });
   fs.symlinkSync(sharedAbs, path.join(upLevels === 2 ? path.dirname(path.dirname(parentAbs)) : path.dirname(parentAbs), 'shared-dep'), symType);
   fs.symlinkSync(parentAbs, path.join(badRoot, 'node_modules', ...parentName.split('/')), symType);
  }
  const depSnap = await loadWorktreeSnapshotModules(badRoot, path.join(badRoot, HARNESS_REL), { registerExitCleanup: false });
  try { assert(depSnap.distIndexModule.parentAVersion === '1.0.0' && depSnap.distIndexModule.parentBVersion === '2.0.0' && [...captureFilesystemSnapshot(depSnap.snapshotDir).values()].every((entry) => entry.kind !== 'symlink') && fs.readdirSync(path.join(depSnap.snapshotDir, '.pkgs')).filter((name) => name.startsWith('shared-dep-')).length === 2); }
  finally { cleanupPrivateSnapshotDirSync(depSnap.snapshotDir); }
  await initRepo(qualRepo, 'copilot');
  const origQualCfg = safeReadFile(qualRepo, '.missionspec/config.json'), f008Ws = await resolveQualificationWorkspace(qualRepo), f008JDir = path.join(f008Ws.missionSpecGitDir, 'journals');
  const commitQualReq = (ws) => { const tx = crypto.randomUUID(); return withOrderedLocks(ws.missionSpecGitDir, qualificationBundleLocks(tx), async () => commitQualTargetSync(qualRepo, readLockedWorkspaceIdentitySync(qualRepo, ws), tx, OP_WRITE_REQ, REQUEST_REL, RUNTIME_REL, '{}')); };
  if (fs.existsSync(f008JDir) && !fs.readdirSync(f008JDir).length) fs.rmdirSync(f008JDir);
  const mTx = crypto.randomUUID(), mRel = `${JOURNALS_REL}/${mTx}.json`, mSha = safeWriteFile(qualRepo, mRel, toJsonDoc({ schemaVersion: 1, transactionFormatVersion: 1, transactionId: mTx }));
  for (const cfg of [{ schemaVersion: 99, repositoryFormatVersion: 1, hosts: ['copilot'] }, { schemaVersion: 1, repositoryFormatVersion: 99, hosts: ['copilot'] }]) {
   safeWriteFile(qualRepo, '.missionspec/config.json', toJsonDoc(cfg));
   for (const fn of [() => commitQualReq(f008Ws), () => recoverQualificationTargetJournals(qualRepo, f008Ws), () => applyExternalQualificationSignature(qualRepo, dummySig, '0'.repeat(64))]) await expectThrows(fn, 'Unsupported');
   assert(!fs.existsSync(f008JDir) && !safeExists(qualRepo, POPULATE_STG_REL) && safeSha256File(qualRepo, mRel) === mSha && !safeExists(qualRepo, REQUEST_REL));
  }
  safeWriteFile(qualRepo, '.missionspec/config.json', origQualCfg); safeUnlinkSync(qualRepo, mRel);
  const newerReqSha = safeWriteFile(qualRepo, REQUEST_REL, '{"schemaVersion":1}\n');
  await expectThrows(() => applyExternalQualificationSignature(qualRepo, dummySig, '0'.repeat(64)));
  assert(reqShaOf(qualRepo) === newerReqSha); safeUnlinkSync(qualRepo, REQUEST_REL);
  const seedChg = 'broken-change';
  for (const [faultStage, errTag, shouldExist] of [['prepared', 'PREPARED', false], ['committing', 'COMMITTING', true]]) {
   await expectThrows(() => seedDamagedFixture(qualRepo, seedChg, 'damaged-after', faultStage), `SIMULATED_SEED_DAMAGED_FAULT_${errTag}`);
   assert((await recoverDamagedSeed(qualRepo, seedChg)) === true && safeExists(qualRepo, '.missionspec/specs/notes.json') === shouldExist && safeExists(qualRepo, shouldExist ? `${CHANGES_REL}/${seedChg}/tasks.json` : `${CHANGES_REL}/${seedChg}`) === shouldExist);
  }
  for (const [relPath] of buildDamagedFixtureTargetFiles(seedChg, 'damaged-after')) safeUnlinkSync(qualRepo, relPath);
  for (const [parentRel, base] of [[CHANGES_REL, seedChg], ['.missionspec', 'specs']]) removeEmptyPinnedSubdirSync(qualRepo, parentRel, base);
  await expectThrows(() => cleanupStagingDirSync(qualRepo, `${POPULATE_STG_REL}/../escape`), 'Invalid stagingRelDir');
  const symTx = crypto.randomUUID(), symKeep = path.join(fakeWorktree, 'keep.txt'), symAbs = path.join(safeMkdir(qualRepo, POPULATE_STG_REL), symTx);
  fs.writeFileSync(symKeep, 'ok', 'utf8'); fs.symlinkSync(fakeWorktree, symAbs);
  await expectThrows(() => cleanupStagingDirSync(qualRepo, stagingRelDirForTx(symTx)), 'not a regular dir');
  assert(fs.readFileSync(symKeep, 'utf8') === 'ok'); fs.unlinkSync(symAbs);
  const basePayload = JSON.parse(JSON.stringify(createSyntheticQualificationBundle(), (k, v) => (k === 'isSyntheticSelfTest' ? undefined : typeof v === 'string' && /^([0-9a-f])\1{63}$/.test(v) ? sha256Hex(v[0]) : v)));
  const origPkg = toJsonDoc({ name: PACKAGE_NAME, version: PACKAGE_VERSION }), stubSha = safeWriteFile(qualRepo, HARNESS_REL, '// stub-f005\n');
  safeWriteFile(qualRepo, 'package.json', origPkg);
  const preId = await capturePreJourneyIdentity(qualRepo, { expectedHarnessSha256: stubSha }), preReqSha = safeWriteFile(qualRepo, REQUEST_REL, '{"preserved":true}\n');
  const restorePre = () => writeRepoFilesSync(qualRepo, [[HARNESS_REL, '// stub-f005\n'], ['package.json', origPkg], [REQUEST_REL, '{"preserved":true}\n']]);
  for (const [mutFn, restFn] of [
   [() => safeWriteFile(qualRepo, 'package.json', toJsonDoc({ name: PACKAGE_NAME, version: PACKAGE_VERSION, description: 'drifted' })), restorePre],
   [() => runGitSync(qualRepo, ['commit', '--allow-empty', '-m', 'drift']), () => { runGitSync(qualRepo, ['reset', '--hard', preId.initialWs.headOid]); restorePre(); }],
   [() => runGitSync(qualRepo, ['checkout', '-b', 'drifted-branch']), () => runGitSync(qualRepo, ['checkout', 'main'])],
  ]) { mutFn(); await expectThrows(() => emitBoundSigningRequest(preId, basePayload)); assert(reqShaOf(qualRepo) === preReqSha); restFn(); }
  await emitBoundSigningRequest(preId, basePayload);
  const emReq = readSafeJson(qualRepo, REQUEST_REL);
  assert(emReq.sourceWorktreeId === preId.initialWs.sourceWorktreeId && canonicalizeJcs(emReq.sourceCheckout) === canonicalizeJcs(preId.initialWs.sourceCheckout) && emReq.packageName === PACKAGE_NAME && emReq.packageVersion === PACKAGE_VERSION);
  const qWs = await resolveQualificationWorkspace(qualRepo), expectQFail = (sub = null) => expectThrows(() => recoverQualificationTargetJournals(qualRepo, qWs), sub);
  const stageQ = (op, phase, targetRel, pfx, prior, next, extra = {}) => {
   const tx = crypto.randomUUID(); safeUnlinkSync(qualRepo, targetRel); if (prior !== null) safeWriteFile(qualRepo, targetRel, prior);
   return { journal: stageJournalSync(qualRepo, qWs, tx, op, QUAL_TARGET, [[targetRel, next]], pfx, ([e]) => ({ priorSha256: e.priorSha256, nextSha256: e.nextSha256, ...extra }), null, phase).journal, tx };
  };
  for (const prior of [null, '{"prior":true}\n']) {
   const { journal, tx } = stageQ(OP_WRITE_REQ, 'prepared', REQUEST_REL, RUNTIME_REL, prior, '{"next":true}\n'), newer = safeWriteFile(qualRepo, REQUEST_REL, `{"n":${prior ? 2 : 1}}\n`);
   await expectQFail('unrecognized SHA-256'); assert(reqShaOf(qualRepo) === newer && gitJournalExistsSync(qWs.missionSpecGitDir, tx));
   await expectThrows(() => commitQualReq(qWs), 'Conflicting pending journal'); journal.retire();
  }
  for (const [patch, sub] of [[{ stagingRelDir: RUNTIME_REL }, 'stagingRelDir'], [{ headOid: '0'.repeat(40) }, 'precondition']]) {
   const tx = crypto.randomUUID(); writeGitJournalSync(qWs.missionSpecGitDir, tx, { ...createJournalRecord(qWs, tx, OP_WRITE_REQ, QUAL_TARGET, stagingRelDirForTx(tx), { priorSha256: null, nextSha256: 'a'.repeat(64), entries: [] }), ...patch });
   await expectQFail(sub); unlinkJournal(qWs, tx);
  }
  assert(safeExists(qualRepo, REQUEST_REL)); safeWriteFile(qualRepo, HARNESS_REL, '// stub\n');
  const keepSha = safeWriteFile(qualRepo, REQUEST_REL, '{"k":1}\n'), badJson = '{"bad":1}\n', nextJson = '{"next":1}\n';
  const stageB = (phase, prior, next, priorH) => { const ctx = stageQ(OP_APPLY_SIG, phase, BUNDLE_REL, QUAL_DIR_REL, prior, next, { requestSha256: keepSha, priorHarnessScriptSha256: priorH }); safeWriteFile(qualRepo, BUNDLE_REL, next); return ctx; };
  const checkB = (exp, tx, hasJ) => assert(safeReadFile(qualRepo, BUNDLE_REL) === exp && gitJournalExistsSync(qWs.missionSpecGitDir, tx) === hasJ);
  const pBad = stageB('prepared', '{"u":1}\n', nextJson, sha256Hex('p')); await expectQFail(); checkB(nextJson, pBad.tx, true); pBad.journal.retire();
  const { publicKey: pubK, privateKey: privK } = crypto.generateKeyPairSync('ed25519'), pubPem = pubK.export({ type: 'spki', format: 'pem' }).toString(), priorH = sha256Hex('valid-h');
  const uReq = createUnsignedQualificationSigningRequest(basePayload, { harnessScriptSha256: priorH }), sigB = crypto.sign(null, Buffer.from(canonicalizeJcs(uReq.qualificationAttestation), 'utf8'), privK).toString('base64');
  const validPrior = toJsonDoc({ ...uReq, qualificationAttestation: { ...uReq.qualificationAttestation, publicKeyPem: pubPem, signatureBase64: sigB } });
  const verifyTrust = async (ctx) => { await recoverQualJournalsWithKey(pubPem, qualRepo, qWs); checkB(validPrior, ctx.tx, false); };
  const pOk = stageB('prepared', validPrior, nextJson, priorH); await expectQFail(); checkB(nextJson, pOk.tx, true); await verifyTrust(pOk);
  const pSec = stageB('prepared', validPrior, nextJson, priorH); safeWriteFile(qualRepo, BUNDLE_REL, validPrior); cleanupStagingDirSync(qualRepo, pSec.journal.stagingRelDir); await verifyTrust(pSec);
  const pNull = stageB('prepared', null, nextJson, null); safeUnlinkSync(qualRepo, BUNDLE_REL); cleanupStagingDirSync(qualRepo, pNull.journal.stagingRelDir);
  await recoverQualificationTargetJournals(qualRepo, qWs); assert(!safeExists(qualRepo, BUNDLE_REL) && !gitJournalExistsSync(qWs.missionSpecGitDir, pNull.tx));
  const cBad = stageB('committing', null, badJson, null); await expectQFail(); assert(safeExists(qualRepo, REQUEST_REL) && gitJournalExistsSync(qWs.missionSpecGitDir, cBad.tx));
  const cBadSha = journalSha(qWs, cBad.tx), bSha = bundleShaOf(qualRepo), rSha = reqShaOf(qualRepo);
  for (const [cChg, cOp, errSub] of [[QUAL_TARGET, OP_WRITE_REQ, 'Multiple conflicting qualification journals'], ['other-change', 'archive', 'blocks recovery of']]) {
   const { tx, sha } = writePendingGitJournalSync(qWs, cOp, cChg); await expectQFail(errSub);
   assert(bundleShaOf(qualRepo) === bSha && reqShaOf(qualRepo) === rSha && journalSha(qWs, cBad.tx) === cBadSha && journalSha(qWs, tx) === sha); unlinkJournal(qWs, tx);
  }
  cBad.journal.retire(); safeUnlinkSync(qualRepo, BUNDLE_REL); safeUnlinkSync(qualRepo, REQUEST_REL);
  const repChg = 'repeat-init';
  await newChange(qualRepo, repChg, 'Recovery');
  await expectThrows(() => populateChange(qualRepo, repChg, { ...buildSpecCfg({ proposalMd: proposalMd('F-008'), title: 'T', statement: 'S.', tasks: defaultTasks() }), faultStage: 'after-proposal' }), 'SIMULATED_POPULATE_FAULT_AFTER_PROPOSAL');
  const { tx: otherTx, rec: otherRec, sha: otherSha } = writePendingGitJournalSync(qWs, 'populate-change', 'other-change');
  writeRepoFilesSync(qualRepo, [[`${JOURNALS_REL}/${otherTx}.json`, toJsonDoc(otherRec)], [`${otherRec.stagingRelDir}/other.txt`, 'keep\n']]);
  assert((await recoverPopulateChange(qualRepo, repChg)) === true && journalSha(qWs, otherTx) === otherSha && safeExists(qualRepo, `${JOURNALS_REL}/${otherTx}.json`) && safeReadFile(qualRepo, `${otherRec.stagingRelDir}/other.txt`) === 'keep\n');
  const reqRel = `${CHANGES_REL}/${repChg}/requirements.json`, reqBefore = safeSha256File(qualRepo, reqRel), { tx: popTx, sha: popSha } = writePendingGitJournalSync(qWs, 'populate-change', repChg);
  for (const [cChg, cOp, errSub] of [['other-change', 'archive', 'blocks recovery of'], [repChg, 'amend-proposal', 'blocks recovery of'], [repChg, 'populate-change', 'Multiple conflicting populate-change journals']]) {
   const { tx: cTx, sha: cSha } = writePendingGitJournalSync(qWs, cOp, cChg);
   await expectThrows(() => recoverPopulateChange(qualRepo, repChg), errSub);
   assert(safeSha256File(qualRepo, reqRel) === reqBefore && journalSha(qWs, popTx) === popSha && journalSha(qWs, cTx) === cSha);
   unlinkJournal(qWs, cTx);
  }
 } finally { cleanupTempDirsSync(qualRepo, badRoot, scratchDir); }
}
export async function runReapprovalAndArchiveRecovery() {
 await runSecurityAndJournalSelfTests();
 const repo = createTempGitRepo('ms-reapproval-recovery-'), driftRepo = createTempGitRepo('qual-reapproval-drift-'), chg = 'reapproval-flow', proposalRel = `${CHANGES_REL}/${chg}/proposal.md`;
 try {
  await initRepo(repo); await newChange(repo, chg, 'Reapproval');
  const baseCfg = buildSpecCfg({ proposalMd: proposalMd('Reapproval', 'Snapshots R1.'), title: 'Reapproval', statement: 'Preserves history.', tasks: defaultTasks('Task') });
  for (const [faultStage, msg] of [['after-proposal', 'SIMULATED_POPULATE_FAULT_AFTER_PROPOSAL'], ['after-mirror', 'SIMULATED_RETIRE_FAULT_AFTER_MIRROR_REMOVAL'], ['before-cleanup', 'SIMULATED_POPULATE_FAULT_AFTER_TARGETS_BEFORE_CLEANUP']]) {
   await assertThrowsExpectedError(() => populateChange(repo, chg, { ...baseCfg, faultStage }), msg);
   if (faultStage === 'after-mirror') assert(safeExists(repo, POPULATE_STG_REL));
   assert((await recoverPopulateChange(repo, chg)) === true && !safeExists(repo, POPULATE_STG_REL));
  }
  const orphanTx = crypto.randomUUID(), orphanMirror = `${JOURNALS_REL}/${orphanTx}.json`, orphanStg = `${POPULATE_STG_REL}/${orphanTx}`;
  writeRepoFilesSync(repo, [[orphanMirror, toJsonDoc({ schemaVersion: 1, transactionFormatVersion: 1, transactionId: orphanTx })], [`${orphanStg}/orphan.txt`, 'orphan\n']]);
  assert((await recoverPopulateChange(repo, chg)) === false && !safeExists(repo, orphanMirror) && !safeExists(repo, orphanStg));
  const { revision: driftRev } = await bootstrapAndApproveChange(driftRepo, ALL_FAMILIES, chg, 'Reapproval', baseCfg);
  const driftSess = makeSessionUuid('0', 'eeee0000'), { gen: driftGen } = await claimChangeSession(driftRepo, chg, driftRev, driftSess);
  const driftOwner = readSafeJson(driftRepo, '.git/missionspec/writer.json').owner, origProposal = safeReadFile(repo, proposalRel), nextProposal = `${origProposal}\nUpdated R2.\n`;
  const amend = (r, txt, owner, rev, gen, faultStage = null) => amendProposalWithJournal(r, chg, txt, { expectedStartingRevision: rev, expectedOwner: owner, expectedGeneration: Number(gen), faultStage });
  for (const [txt, owner] of [[origProposal, driftOwner], [nextProposal, null]]) await assertThrowsExpectedError(() => amend(driftRepo, txt, owner, driftRev, driftGen));
  await assertThrowsExpectedError(() => amend(driftRepo, nextProposal, driftOwner, driftRev, driftGen, 'after-mirror'), 'SIMULATED_RETIRE_FAULT_AFTER_MIRROR_REMOVAL');
  assert(safeExists(driftRepo, POPULATE_STG_REL)); await recoverProposalAmend(driftRepo, chg);
  assert(!safeExists(driftRepo, POPULATE_STG_REL) && safeReadFile(driftRepo, proposalRel) === nextProposal);
  const staleTaskClaimed = await fencedTask(driftRepo, chg, DEFAULT_TASK_ID, 'start', driftRev, driftSess, driftGen), staleArchClaimed = await invokeFencedCli(driftRepo, ['archive', chg], driftRev, driftSess, driftGen);
  const initialRevision = await getStatusRevision(repo, chg), { headlessApproveRejected: rej1 } = await approveWithDeveloperTerminal(repo, chg, initialRevision);
  const sess1 = makeSessionUuid('1', 'eeee1111'), { gen: gen1 } = await claimChangeSession(repo, chg, initialRevision, sess1), { checkpointId: cpId, handoffRef: hRef } = await pauseChangeSession(repo, chg, initialRevision, sess1, gen1, 'Revise');
  for (const [faultStage, msg, expTxt] of [['prepared', 'SIMULATED_AMEND_PROPOSAL_FAULT_PREPARED', origProposal], ['committing', 'SIMULATED_AMEND_PROPOSAL_FAULT_COMMITTING', nextProposal]]) {
   await assertThrowsExpectedError(() => amend(repo, nextProposal, null, initialRevision, gen1, faultStage), msg);
   await recoverProposalAmend(repo, chg); assert(safeReadFile(repo, proposalRel) === expTxt);
  }
  const staleResume = await invokeCli(repo, buildClaimArgs(chg, makeSessionUuid('9', 'eeee9999'), initialRevision, ['--handoff-ref', hRef]));
  const staleRevisionRejected = [staleTaskClaimed, staleArchClaimed, await invokeFencedCli(repo, ['archive', chg], initialRevision, sess1, gen1)].every((res) => hasCliError(res, 3, 'REVISION_MISMATCH')) && isCliFailure(staleResume) && hasCliError(await fencedTask(repo, chg, DEFAULT_TASK_ID, 'start', initialRevision, sess1, gen1), 4, 'WRITER_STALE');
  assert(staleRevisionRejected);
  const reapprovedRevision = await getStatusRevision(repo, chg), { headlessApproveRejected: rej2, approveRes } = await approveWithDeveloperTerminal(repo, chg, reapprovedRevision, ['--from-checkpoint', cpId]);
  const historyPreserved = [[initialRevision, origProposal], [reapprovedRevision, nextProposal]].every(([rev, txt]) => safeReadFile(repo, `${CHANGES_REL}/${chg}/history/${rev}/plan/proposal.md`) === txt);
  assert(historyPreserved);
  const sess2 = makeSessionUuid('2', 'eeee2222'), { gen: gen2 } = await claimChangeSession(repo, chg, reapprovedRevision, sess2, null, cliData(approveRes).handoffRef);
  await completeTaskAndCommit(repo, chg, DEFAULT_TASK_ID, reapprovedRevision, sess2, gen2, 'complete');
  const crashedArch = await withTempEnv({ NODE_ENV: 'test' }, async () => {
   try { for (const fi of [activeFaultInjector, distFaultInjector]) fi.armCrash('archive_after_canonical_replace', 1); return await invokeFencedCli(repo, ['archive', chg], reapprovedRevision, sess2, gen2); }
   finally { for (const fi of [activeFaultInjector, distFaultInjector]) fi.clearAll(); }
  });
  const ws = await resolveWorkspace(repo), pending = listTransactionJournals(ws.missionSpecGitDir), rtDir = safeWorktreePath(repo, JOURNALS_REL);
  const rtJournals = () => (fs.existsSync(rtDir) ? fs.readdirSync(rtDir).filter((f) => f.endsWith('.json')) : []);
  assert(isCliFailure(crashedArch) && pending.length === 1 && pending[0].operation === 'archive' && pending[0].changeId === chg && rtJournals().length === 1 && hasCliError(await invokeFencedCli(repo, ['archive', chg], reapprovedRevision, sess2, gen2), 4, 'RECOVERY_REQUIRED'));
  requireTty();
  const recRes = await cliOk(repo, ['archive', 'recover', 'finish']);
  const interruptedArchiveRecovered = recRes.envelope?.ok === true && cliData(recRes)?.phase === 'completed' && !listTransactionJournals(ws.missionSpecGitDir).length && !rtJournals().length && readSafeJson(repo, '.missionspec/specs/installer.json')?.requirements?.[0]?.id === DEFAULT_REQ_ID && readSafeJson(repo, `.missionspec/archive/${chg}/approval.json`)?.revision === reapprovedRevision && !safeExists(repo, `${CHANGES_REL}/${chg}`);
  assert(interruptedArchiveRecovered);
  return { outcome: 'passed', executionMode: EXEC_MODE, headlessApproveRejected: rej1 && rej2, initialRevision, reapprovedRevision, staleRevisionRejected, historyPreserved, interruptedArchiveRecovered, archived: true };
 } finally { cleanupTempDirsSync(driftRepo, repo); }
}
export function extractAndVerifyTarballFromBuffer(tarballBytes, extractDir) {
 const { manifest, entries } = validateAndParseNpmTarballSync(tarballBytes);
 assert(manifest.name === PACKAGE_NAME && manifest.version === PACKAGE_VERSION && entries.some((entry) => !entry.isDir));
 for (const entry of entries) if (entry.isDir) safeMkdir(extractDir, entry.relPath, 'package');
 for (const entry of entries) if (!entry.isDir) safeWriteBuffer(extractDir, entry.relPath, entry.data, 'package', entry.mode);
}
const readHarnessSha256Sync = (root) => safeSha256File(root, HARNESS_REL);
async function prepareQualificationRoot(rawRoot) {
 const canonicalRoot = resolveCanonicalDirSync(rawRoot), { gitAdminDir } = verifyWorktreeGitAdminBindingsSync(canonicalRoot), baseWs = await resolveWorkspace(canonicalRoot);
 assert(nativeRealpath(baseWs.gitAdminDir) === gitAdminDir);
 const msGitDir = safeMkdir(gitAdminDir, 'missionspec');
 if (readGitAdminTextSync(msGitDir, 'worktree-id.json') === null) await withOrderedLocks(msGitDir, [{ kind: 'bootstrap' }], async () => { assertWriteCompatibility(baseWs); if (readGitAdminTextSync(msGitDir, 'worktree-id.json') === null) safeWriteFile(msGitDir, 'worktree-id.json', toJsonDoc({ schemaVersion: 1, sourceWorktreeId: crypto.randomUUID().toLowerCase() })); });
 await recoverQualificationTargetJournals(canonicalRoot, await resolveQualificationWorkspace(canonicalRoot));
 return { canonicalRoot, ws: await resolveQualificationWorkspace(canonicalRoot) };
}
async function capturePreJourneyIdentity(repoRoot, { expectedPackageName = PACKAGE_NAME, expectedPackageVersion = PACKAGE_VERSION, expectedHarnessSha256 = HARNESS_SHA256 } = {}) {
 const { canonicalRoot, ws: initialWs } = await prepareQualificationRoot(repoRoot), initialPkgBytes = readRegularFileNoFollowSync(canonicalRoot, 'package.json');
 const initialPackageJsonSha256 = sha256Hex(initialPkgBytes), pkg = parseStrictJson(initialPkgBytes.toString('utf8'), 'package.json');
 assert(isPlainObject(pkg) && pkg.name === expectedPackageName && pkg.version === expectedPackageVersion && readHarnessSha256Sync(canonicalRoot) === expectedHarnessSha256);
 return { canonicalRoot, initialWs, initialPackageJsonSha256, packageName: pkg.name, packageVersion: pkg.version, expectedHarnessSha256 };
}
async function emitBoundSigningRequest(preJourney, basePayload) {
 const { canonicalRoot, initialWs, initialPackageJsonSha256, packageName, packageVersion, expectedHarnessSha256 } = preJourney, txId = assertValidTxIdSync(crypto.randomUUID());
 return await withOrderedLocks(initialWs.missionSpecGitDir, qualificationBundleLocks(txId), async () => {
  const lockedWs = readLockedWorkspaceIdentitySync(canonicalRoot, initialWs);
  assert(lockedWs.sourceWorktreeId === initialWs.sourceWorktreeId && canonicalizeJcs(lockedWs.sourceCheckout) === canonicalizeJcs(initialWs.sourceCheckout) && lockedWs.headOid === initialWs.headOid);
  assertWriteCompatibility(lockedWs); assertNoJournalConflictsSync(lockedWs, QUAL_TARGET, txId);
  const pkgBytes = readRegularFileNoFollowSync(canonicalRoot, 'package.json'), pkg = parseStrictJson(pkgBytes.toString('utf8'), 'package.json');
  assert(sha256Hex(pkgBytes) === initialPackageJsonSha256 && pkg.name === packageName && pkg.version === packageVersion && readHarnessSha256Sync(canonicalRoot) === expectedHarnessSha256);
  const bound = { ...basePayload, sourceWorktreeId: initialWs.sourceWorktreeId, sourceCheckout: initialWs.sourceCheckout, headOid: initialWs.headOid, packageName, packageVersion };
  const chk = verifyQualificationPayload(bound, { allowSynthetic: false }); assert(chk.valid, chk.errors.join('; '));
  return commitQualTargetSync(canonicalRoot, lockedWs, txId, OP_WRITE_REQ, REQUEST_REL, RUNTIME_REL, toJsonDoc(createUnsignedQualificationSigningRequest(bound, { harnessScriptSha256: expectedHarnessSha256 })));
 });
}
const mapSeq = async (items, fn, keyFn = (item) => item) => { const out = {}; for (const item of items) out[keyFn(item)] = await fn(item); return out; };
async function runQualificationSuite() {
 requireTty();
 assert(FROM_SNAPSHOT === true && isNonRepeatedHex64(HARNESS_SHA256) && process.env[ENV_HASH] === HARNESS_SHA256 && EXECUTING_HARNESS_ABS === path.join(SNAPSHOT_DIR, HARNESS_REL));
 readPinnedFdFileSync(EXECUTING_HARNESS_ABS, { expectedSha256: HARNESS_SHA256 });
 const preJourney = await capturePreJourneyIdentity(REPO_ROOT), packTmp = mkOutsideTempDir('ms-pack-', 0o700);
 try {
  const packOut = execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', packTmp], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  let tgzName = '';
  try { tgzName = JSON.parse(packOut)?.[0]?.filename?.trim() ?? ''; } catch { tgzName = packOut.split(/\r?\n/).pop()?.trim() ?? ''; }
  assert(Boolean(tgzName) && !/[/\\]/.test(tgzName) && !tgzName.includes('..') && tgzName.endsWith('.tgz'));
  const packedBytes = readSafeBytes(packTmp, tgzName), packageTarballSha256 = sha256Hex(packedBytes);
  safeUnlinkSync(packTmp, tgzName);
  const [extractDir, snapDir, prefix] = ['ex', 'snap', 'inst'].map((sub) => { const dir = resolveSafeWorktreePath(packTmp, sub); fs.mkdirSync(dir, { recursive: false, mode: 0o700 }); fs.chmodSync(dir, 0o700); return dir; });
  extractAndVerifyTarballFromBuffer(packedBytes, extractDir);
  assert(countSnapshotMutations(captureFilesystemSnapshot(safeWorktreePath(extractDir, 'package/dist', 'package')), captureFilesystemSnapshot(safeWorktreePath(REPO_ROOT, 'dist')), { compareMtime: false }) === 0);
  const snapTgz = resolveSafeWorktreePath(snapDir, tgzName);
  safeWriteBuffer(snapDir, tgzName, packedBytes, undefined, 0o444);
  execFileSync('npm', 'install --ignore-scripts --no-save --no-package-lock --no-audit --no-fund --silent --prefix'.split(' ').concat([prefix, snapTgz]), { cwd: prefix, encoding: 'utf8' });
  readPinnedFdFileSync(snapTgz, { expectedSha256: packageTarballSha256 });
  assert(countSnapshotMutations(captureFilesystemSnapshot(safeWorktreePath(extractDir, 'package', 'package')), captureFilesystemSnapshot(safeWorktreePath(prefix, `node_modules/${PACKAGE_NAME}`)), { compareMtime: false, compareMode: false }) === 0);
  const installedIdx = safeWorktreePath(prefix, `node_modules/${PACKAGE_NAME}/dist/index.js`);
  assert(sha256File(installedIdx) === safeSha256File(REPO_ROOT, 'dist/index.js'));
  const installedMod = await import(pathToFileURL(installedIdx).href);
  assert(typeof installedMod.runCli === 'function');
  activeRunCli = installedMod.runCli;
  if (typeof installedMod.configureAdapterSupervisor === 'function') activeConfigureAdapterSupervisor = installedMod.configureAdapterSupervisor;
  if (installedMod.faultInjector) activeFaultInjector = installedMod.faultInjector;
  assert(cliData(await cliOk(prefix, ['--version']))?.version === PACKAGE_VERSION);
  const clients = detectClientBuilds(), e2e1RepeatInit = await mapSeq(REQUIRED_CLIENTS, runE2e1), e2e2ExistingRepo = await mapSeq(REQUIRED_CLIENTS, runE2e2);
  const desktopLookup = await mapSeq(DESKTOP_CLIENTS, runDl1), adapterQualification = await mapSeq(DESKTOP_CLIENTS, runAdapterScenarios), directedHandoffs = await mapSeq(EXPECTED_DIRECTED_HANDOFFS, runHandoffMatrix, (spec) => spec.id);
  const roundTripA34 = await runContinuousRoundTripA34(), reapprovalAndArchiveRecovery = await runReapprovalAndArchiveRecovery();
  const payload = { schemaVersion: 1, executionMode: EXEC_MODE, qualifiedAt: new Date().toISOString(), packageName: preJourney.packageName, packageVersion: preJourney.packageVersion, packageTarballSha256, nodeVersion: process.version, os: `${process.platform}-${process.arch}`, clients, journeys: { e2e1RepeatInit, e2e2ExistingRepo, desktopLookup }, adapterQualification, directedHandoffs, roundTripA34, reapprovalAndArchiveRecovery };
  const reqSha = await emitBoundSigningRequest(preJourney, payload);
  process.stderr.write(`[qualify] Wrote unsigned signing request to ${safeWorktreePath(REPO_ROOT, REQUEST_REL)} (sha256: ${reqSha})\n`);
 } finally { activeRunCli = distRunCli; activeConfigureAdapterSupervisor = distConfigureAdapterSupervisor; activeFaultInjector = distFaultInjector; cleanupTempDirsSync(packTmp); }
}
const qualificationBundleLocks = (txId) => changeTransactionLocks(QUAL_TARGET, txId);
function verifySignedBundleBytesSync(bundleBytes, expectedHarnessScriptSha256, expectedPublicKeyPem = TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM) {
 assert(isNonRepeatedHex64(expectedHarnessScriptSha256));
 const parsed = parseStrictJson(bundleBytes.toString('utf8'), BUNDLE_REL);
 const res = expectedPublicKeyPem.trim() === TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM.trim() ? verifyQualificationBundle(parsed, { requireProductionAttestation: true, expectedHarnessScriptSha256 }) : createTestOnlyQualificationBundleVerifier(expectedPublicKeyPem).verifyBundle(parsed, { requireProductionAttestation: true, expectedHarnessScriptSha256 });
 assert(res.valid, res.errors.join('; ')); return parsed;
}
function commitQualTargetSync(realRoot, lockedWs, txId, operation, targetRel, targetPrefix, nextContent, extraFields = {}, beforeRetire = null) {
 assertWriteCompatibility(lockedWs); assertNoJournalConflictsSync(lockedWs, QUAL_TARGET, txId);
 return runJournaledWriteSync(realRoot, lockedWs, txId, operation, QUAL_TARGET, [[targetRel, nextContent]], targetPrefix, {
  buildExtra: ([entry]) => ({ priorSha256: entry.priorSha256, nextSha256: entry.nextSha256, ...extraFields }),
  beforeRetire: (_stg, [staged], writtenSha256) => { assert(writtenSha256 === staged.entry.nextSha256 && safeSha256File(realRoot, targetRel) === staged.entry.nextSha256); if (beforeRetire) beforeRetire(); },
 });
}
function recoverSingleQualTargetSync(realRoot, stgDir, journal, targetRel, targetPrefix, checkNext = null, checkPrior = null) {
 const txId = assertValidTxIdSync(journal?.transactionId), [target] = recoverJournalEntriesSync(realRoot, stgDir, journal, txId, [targetRel], targetPrefix, checkNext, checkPrior);
 assert(target.priorSha256 === journal.priorSha256 && target.nextSha256 === journal.nextSha256);
}
async function recoverQualJournalsWithKey(expectedPublicKeyPem, realRoot, ws) {
 const matchPred = ({ journal }) => journal.changeId === QUAL_TARGET || isQualJournalOp(journal.operation), multErr = `Multiple conflicting qualification journals block recovery for "${QUAL_TARGET}"`;
 await runLockedJournalRecovery(realRoot, ws, QUAL_TARGET, true, matchPred, multErr, async () => {
  await withOrderedLocks(ws.missionSpecGitDir, qualificationBundleLocks(crypto.randomUUID()), async () => { assertWriteCompatibility(readLockedWorkspaceIdentitySync(realRoot, ws)); });
 }, ({ stgDir, journal }) => {
  assert(isQualJournalOp(journal.operation));
  if (journal.operation === OP_APPLY_SIG) {
   assert(isValidHex64(journal.requestSha256) && (journal.priorSha256 === null ? journal.priorHarnessScriptSha256 === null : isNonRepeatedHex64(journal.priorHarnessScriptSha256)));
   const verifyFor = (hash) => (bytes) => verifySignedBundleBytesSync(bytes, hash, expectedPublicKeyPem);
   recoverSingleQualTargetSync(realRoot, stgDir, journal, BUNDLE_REL, QUAL_DIR_REL, verifyFor(readHarnessSha256Sync(realRoot)), verifyFor(journal.priorHarnessScriptSha256));
   if (journal.phase === 'committing' && safeExists(realRoot, REQUEST_REL) && safeSha256File(realRoot, REQUEST_REL) === journal.requestSha256) safeUnlinkSync(realRoot, REQUEST_REL);
  } else recoverSingleQualTargetSync(realRoot, stgDir, journal, REQUEST_REL, RUNTIME_REL);
 });
}
const recoverQualificationTargetJournals = (realRoot, ws) => recoverQualJournalsWithKey(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, realRoot, ws);
export async function applyExternalQualificationSignature(realRoot, signatureBase64, expectedRequestSha256) {
 assert(typeof signatureBase64 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signatureBase64.trim()));
 const trimmed = signatureBase64.trim(), { canonicalRoot, ws } = await prepareQualificationRoot(realRoot);
 const normReq = typeof expectedRequestSha256 === 'string' ? expectedRequestSha256.trim().toLowerCase() : null;
 const targetSha = expectedRequestSha256 !== undefined ? (isValidHex64(normReq) ? normReq : fail('Bad request SHA-256.')) : safeSha256File(canonicalRoot, REQUEST_REL);
 const txId = assertValidTxIdSync(crypto.randomUUID());
 return await withOrderedLocks(ws.missionSpecGitDir, qualificationBundleLocks(txId), async () => {
  const lockedWs = readLockedWorkspaceIdentitySync(canonicalRoot, ws);
  assertWriteCompatibility(lockedWs); assertNoJournalConflictsSync(lockedWs, QUAL_TARGET, txId);
  const reqBytes = readSafeBytes(canonicalRoot, REQUEST_REL), lockedSha = sha256Hex(reqBytes);
  assert(lockedSha === targetSha);
  const unsignedReq = parseStrictJson(reqBytes.toString('utf8'), REQUEST_REL), harnessSha = readHarnessSha256Sync(canonicalRoot);
  assert(isPlainObject(unsignedReq) && unsignedReq?.qualificationAttestation?.harnessScriptSha256 === harnessSha);
  if (unsignedReq.sourceWorktreeId !== undefined || unsignedReq.sourceCheckout !== undefined || unsignedReq.headOid !== undefined) {
   assert(unsignedReq.sourceWorktreeId === lockedWs.sourceWorktreeId && canonicalizeJcs(unsignedReq.sourceCheckout) === canonicalizeJcs(lockedWs.sourceCheckout) && (unsignedReq.headOid === undefined || unsignedReq.headOid === lockedWs.headOid));
  }
  const priorHarnessScriptSha256 = safeExists(canonicalRoot, BUNDLE_REL) ? readSafeJson(canonicalRoot, BUNDLE_REL)?.qualificationAttestation?.harnessScriptSha256 : null;
  assert(priorHarnessScriptSha256 === null || isNonRepeatedHex64(priorHarnessScriptSha256));
  const signedBundle = incorporateExternalQualificationSignature(unsignedReq, trimmed, { expectedHarnessScriptSha256: harnessSha });
  const outSha = commitQualTargetSync(canonicalRoot, lockedWs, txId, OP_APPLY_SIG, BUNDLE_REL, QUAL_DIR_REL, toJsonDoc(signedBundle), { requestSha256: lockedSha, priorHarnessScriptSha256 }, () => {
   assert(safeSha256File(canonicalRoot, REQUEST_REL) === lockedSha); safeUnlinkSync(canonicalRoot, REQUEST_REL);
  });
  process.stderr.write(`[qualify] Wrote signed bundle to ${safeWorktreePath(canonicalRoot, BUNDLE_REL)} (sha256: ${outSha})\n`);
  return signedBundle;
 });
}
if (isMainEntry) {
 const cliArgs = process.argv.slice(2), dieUsage = (msg) => { process.stderr.write(`${msg}\n`); process.exit(2); };
 if (!cliArgs.length) await runQualificationSuite();
 else if (cliArgs.includes('--incorporate-signature')) {
  let sigBase64, reqSha256, ok = true;
  for (let i = 0; i < cliArgs.length; i++) if (cliArgs[i] === '--incorporate-signature' && sigBase64 === undefined) sigBase64 = cliArgs[++i]; else if (cliArgs[i] === '--request-sha256' && reqSha256 === undefined) reqSha256 = cliArgs[++i]; else ok = false;
  if (!ok || !sigBase64?.trim() || !isValidHex64(reqSha256?.trim().toLowerCase())) dieUsage(`Usage: node ${HARNESS_REL} --incorporate-signature <base64> --request-sha256 <64-hex>`);
  await applyExternalQualificationSignature(REPO_ROOT, sigBase64, reqSha256);
 } else dieUsage(`Usage: node ${HARNESS_REL} [--incorporate-signature <base64> --request-sha256 <64-hex>]`);
}
