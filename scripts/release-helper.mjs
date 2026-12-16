import { Buffer } from 'node:buffer'; import { execFileSync } from 'node:child_process'; import * as crypto from 'node:crypto'; import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path'; import process from 'node:process'; import { URL, fileURLToPath } from 'node:url';
import { canonicalizeJcs as jcs, loadAndVerifyQualificationBundle as loadBundle, parseStrictJson as parseJson, readRegularNonSymlinkWorktreeFile as readWtFile, resolveSafeWorktreePath as safeWtPath, sha256Hex, validateAndParseNpmTarballSync as parseTarball, verifyQualificationBundle as verifyBundle } from './verify-qualification-bundle.mjs';
const { closeSync, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } = fs, { basename: bn, dirname: dn, join: pj, resolve: pres } = path;
const defaultRoot = pres(fileURLToPath(new URL('..', import.meta.url))), BFILE = 'v1-qualification-bundle.json', QDIR = 'docs/qualification', BREL = `${QDIR}/${BFILE}`, MFILE = 'release-stage-manifest.json';
const K_CAND = 'CANDIDATE_COMMIT_SHA', K_BASE = 'TRUSTED_PROTECTED_BASE_SHA', K_SHA = 'GITHUB_SHA', MANIFEST_ID_KEYS = 'packageName packageVersion githubRepo expectedTag headCommit qualificationBundleSha256'.split(' '), RELEASE_ID_KEYS = [...MANIFEST_ID_KEYS, 'packageJsonSha256'];
export const CANONICAL_NPM_REGISTRY = 'https://registry.npmjs.org', ALLOWED_MANIFEST_KEYS = new Set(['schemaVersion', ...MANIFEST_ID_KEYS, 'filename', 'checksumFilename', 'digests']);
const REG = CANONICAL_NPM_REGISTRY, SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, SHA_RE = /^[0-9a-f]{40}$/i, HEX40_RE = /^[0-9a-f]{40}$/, HEX64_RE = /^[0-9a-f]{64}$/i, TGZ_RE = /^[a-z0-9._-]+\.tgz$/i, NAME_RE = /^[a-zA-Z0-9._-]+$/, SLUG_RE = /^[A-Za-z0-9_.-]+$/;
const GH_CAP = '([A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+?)(?:\\.git)?', PKG_GH_RE = new RegExp(`^(?:git\\+)?https:\\/\\/github\\.com\\/${GH_CAP}\\/?$`), GH_SSH_RE = new RegExp(`^git@github\\.com:${GH_CAP}$`);
const GH_ENV_ALLOW = 'PATH HOME TMPDIR TMP TEMP SYSTEMROOT COMSPEC WINDIR'.split(' '), VALID_STEPS = new Set('pack stage-npm publish-github'.split(' ')), STRIP_ENV = 'GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN NPM_TOKEN ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL NPM_CONFIG_TOKEN npm_config__authToken npm_config__auth'.split(' ');
export const RELEASE_GIT_ENV_ALLOWLIST = [...GH_ENV_ALLOW, ...'USER LOGNAME LANG LC_ALL SSH_AUTH_SOCK'.split(' ')];
const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL } = fs.constants, NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0, DIR_FLAGS = O_RDONLY | NOFOLLOW | (fs.constants.O_DIRECTORY ?? 0), EXCL_WRITE = O_WRONLY | O_CREAT | O_EXCL | NOFOLLOW;
const BINDINGS = new Map(), IS_WIN = process.platform === 'win32', rp = (p) => fs.realpathSync.native(p), errMsg = (e) => (e instanceof Error ? e.message : String(e)), errCode = (e) => (e && typeof e === 'object' && 'code' in e ? e.code : '');
const fail = (m) => { throw new Error(m); }, badParentId = (p) => fail(`Stage parent directory identity changed for "${p}".`), badDirId = (p) => fail(`Stage directory identity changed for "${p}".`);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v), trimStr = (v) => (typeof v === 'string' ? v.trim() : ''), nonEmpty = (v) => Boolean(trimStr(v)), matches = (v, re) => typeof v === 'string' && re.test(v), jStr = JSON.stringify;
const isRegDir = (s) => Boolean(s && !s.isSymbolicLink() && s.isDirectory()), isRegFile = (s) => Boolean(s && !s.isSymbolicLink() && s.isFile()), badUid = (s) => typeof process.getuid === 'function' && s.uid !== process.getuid();
const sameFile = (a, b) => isRegFile(a) && isRegFile(b) && a.dev === b.dev && a.ino === b.ino, sameDir = (a, b) => isRegDir(a) && isRegDir(b) && a.dev === b.dev && a.ino === b.ino, isDirIno = (st, d, i) => isRegDir(st) && st.dev === d && st.ino === i, mustDirIno = (st, d, i, onBad) => { if (!isDirIno(st, d, i)) onBad(); };
const sameIdentity = (a, b) => RELEASE_ID_KEYS.every((k) => a[k] === b[k]), closeQuietly = (fd) => { if (fd !== null) { try { closeSync(fd); } catch { /**/ } } }, unlinkQuietly = (p) => { try { unlinkSync(p); } catch { /**/ } };
const checkBasename = (n) => (typeof n !== 'string' || !n || n === '.' || n === '..' || n.includes('\0') || n.includes('/') || n.includes('\\') || path.posix.basename(n) !== n || path.win32.basename(n) !== n) ? fail(`Bad basename "${String(n)}".`) : n;
const checkTgzName = (f, l = 'tarball') => matches(f, TGZ_RE) ? f : fail(`Bad ${l} "${String(f)}".`), checkSimpleName = (n, l = 'filename') => (matches(n, NAME_RE) && n !== '.' && n !== '..') ? n : fail(`Bad ${l} "${String(n)}".`), splitLines = (s) => String(s).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const lstatOpt = (p) => { try { return lstatSync(p); } catch (e) { if (errCode(e) === 'ENOENT') return null; throw e; } }, checkPrivDir = (st, l) => (!isRegDir(st) ? fail(`Bad stage dir "${l}".`) : badUid(st) ? fail(`Untrusted owner on "${l}".`) : !IS_WIN && (st.mode & 0o077) !== 0 ? fail(`Stage dir "${l}" must be 0o700.`) : st);
const openPinnedDir = (p, exp) => { const l = lstatOpt(p); if (!isRegDir(l)) fail(`Bad dir "${p}".`); const fd = openSync(p, DIR_FLAGS); try { const st = fstatSync(fd); return (!sameDir(st, l) || (exp && !sameDir(st, exp))) ? badDirId(p) : st; } finally { closeQuietly(fd); } };
function withPinnedParent(pp, pDev, pIno, errP, fn) {
 const saved = process.cwd(), fds = [], mustSame = (a, b, onBad = () => badDirId(errP)) => { if (!sameDir(a, b)) onBad(); }, chkDot = (st, onBad) => mustSame(lstatSync('.'), st, onBad); let ok = false;
 const openDir = (p, onBad = () => badDirId(errP)) => { const l = lstatOpt(p); if (!isRegDir(l)) onBad(); const fd = openSync(p, DIR_FLAGS); fds.push(fd); const st = fstatSync(fd); mustSame(st, l, onBad); return [fd, st]; }, closeFd = (fd) => { const i = fds.indexOf(fd); if (i >= 0) fds.splice(i, 1); closeQuietly(fd); };
 try { const [pFd, pSt] = openDir(pp, () => badParentId(errP)); mustDirIno(pSt, pDev, pIno, () => badParentId(errP)); process.chdir(pp); chkDot(pSt, () => badParentId(errP)); const res = fn({ pFd, pSt, openDir, closeFd, chkDot, mustSame }); process.chdir(saved); ok = true; return res; }
 finally { while (fds.length) closeQuietly(fds.pop()); if (!ok) { try { process.chdir(saved); } catch { /**/ } } }
}
const copyEnv = (dst, src, keys) => { for (const k of keys) { const v = src?.[k] ?? process.env[k]; if (typeof v === 'string') dst[k] = v; } return dst; };
const fsyncFd = (fd) => { if (!IS_WIN) { try { fsyncSync(fd); } catch (e) { if (!'EINVAL EBADF ENOTSUP'.split(' ').includes(errCode(e))) throw e; } } }, fsyncDir = (p) => { if (!IS_WIN) { let fd = null; try { fd = openSync(p, DIR_FLAGS); fsyncFd(fd); } finally { closeQuietly(fd); } } };
export const createSanitizedReleaseGitEnv = (src = process.env) => copyEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: IS_WIN ? 'NUL' : '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' }, src, RELEASE_GIT_ENV_ALLOWLIST);
const mkGitEnv = createSanitizedReleaseGitEnv, runCmd = (ex, bin, args, cwd, env) => ex(bin, args, { cwd, encoding: 'utf8', shell: false, ...(env ? { env } : {}) }), gitText = (ex, root, args, gEnv = mkGitEnv()) => String(runCmd(ex, 'git', args, root, gEnv)).trim();
const runBuf = (ex, bin, args, cwd, env) => { const o = ex(bin, args, { cwd, shell: false, ...(env ? { env } : {}) }); return Buffer.isBuffer(o) ? o : o instanceof Uint8Array ? Buffer.from(o) : typeof o === 'string' ? Buffer.from(o, 'utf8') : fail(`Bad ${bin} output.`); };
export const gitShowSha256 = (ex, root, args, gEnv = mkGitEnv()) => sha256Hex(runBuf(ex, 'git', args, root, gEnv));
const isOutside = (root, p) => { const r = path.relative(root, p); return Boolean(r) && (r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)); };
export function assertExternalStagePathBoundarySync(cand, wt) {
 if (!nonEmpty(cand)) fail('Invalid stage path.');
 const res = pres(cand), { root } = path.parse(res), segs = res.slice(root.length).split(path.sep).filter(Boolean); let cur = root;
 for (let i = 0; i < segs.length; i++) { cur = pj(cur, segs[i]); const st = i < segs.length - 1 ? lstatSync(cur) : lstatOpt(cur); if (st && !isRegDir(st)) fail(`${st.isSymbolicLink() ? 'Symlink is not permitted' : 'Non-directory'} in "${cand}".`); }
 const p = dn(res); if (!isRegDir(lstatSync(p))) fail(`Invalid parent "${p}".`);
 const t = pj(rp(p), bn(res)); if (wt) { const w = rp(wt); if (!isOutside(w, res) || !isOutside(w, t)) fail(`Stage dir "${cand}" is inside worktree.`); } return t;
}
const checkBoundary = assertExternalStagePathBoundarySync;
export const assertPrivateExternalDirSync = (d, wt) => { checkBoundary(d, wt); const st = checkPrivDir(lstatSync(d), d); return wt && !isOutside(rp(wt), rp(d)) ? fail(`Stage dir "${d}" is inside worktree.`) : st; };
const setBinding = (k, pp, pSt, leaf, dSt, wt) => BINDINGS.set(k, { pp, pDev: pSt.dev, pIno: pSt.ino, leaf, dDev: dSt.dev, dIno: dSt.ino, wt: wt ? rp(wt) : undefined }), mkTempStage = (wt) => mkSiblingTmp(checkBoundary(rp(os.tmpdir()), wt), 'missionspec-release-', wt);
const findBinding = (res) => { if (BINDINGS.has(res)) return [res, BINDINGS.get(res)]; try { const t = checkBoundary(res), r = lstatOpt(t) ? rp(t) : t; if (BINDINGS.has(r)) return [r, BINDINGS.get(r)]; } catch { /**/ } return [null, null]; };
const bindStageDir = (d, wt, expPSt) => { assertPrivateExternalDirSync(d, wt); const r = rp(d), pp = dn(r), leaf = checkBasename(bn(r)); checkBoundary(r, wt); setBinding(r, pp, openPinnedDir(pp, expPSt), leaf, checkPrivDir(openPinnedDir(r), r), wt); return r; };
const checkBoundDir = (d, wt) => { const st = assertPrivateExternalDirSync(d, wt); if (findBinding(pres(d))[1]) withBoundStage(d, () => {}); return st; };
function readPinnedFile(n, errP, expSt) { checkBasename(n); const st = expSt ?? lstatSync(n); if (!isRegFile(st) || (expSt && !sameFile(lstatSync(n), expSt))) fail(expSt ? `Stage directory identity changed for "${errP}".` : `Expected file "${n}".`); let fd = null; try { fd = openSync(n, O_RDONLY | NOFOLLOW); if (!sameFile(fstatSync(fd), st)) badDirId(errP); const b = readFileSync(fd); return (!sameFile(fstatSync(fd), st) || !sameFile(lstatSync(n), st)) ? badDirId(errP) : b; } finally { closeQuietly(fd); } }
function writeExclSync(n, c, m, rmErr) { let fd = null, cr = false; try { fd = openSync(n, EXCL_WRITE, m); cr = true; writeFileSync(fd, c); fsyncSync(fd); if (!IS_WIN) fchmodSync(fd, m); const st = fstatSync(fd); return isRegFile(st) ? st : fail(`Bad file "${n}".`); } catch (e) { closeQuietly(fd); fd = null; if (cr && rmErr) unlinkQuietly(n); throw e; } finally { closeQuietly(fd); } }
function withBoundStage(sd, fn, o = {}) {
 if (!nonEmpty(sd)) fail('Invalid stage path.');
 const res = pres(sd), [bKey, b] = findBinding(res), unbind = () => { if (bKey) BINDINGS.delete(bKey); BINDINGS.delete(res); }; if (!b) fail(o.msg ?? `Refusing unbound stage directory "${sd}".`);
 try { checkBoundary(res, b.wt); } catch (e) { if (errCode(e) === 'ENOENT') badParentId(res); throw e; } if (dn(res) !== b.pp || checkBasename(bn(res)) !== b.leaf) badDirId(res);
 return withPinnedParent(b.pp, b.pDev, b.pIno, res, (ctx) => {
  const lSt = lstatOpt(b.leaf); if (!lSt) return o.okGone ? fn({ res, unbind, b, noLeaf: true, ...ctx }) : badDirId(res);
  const chk = (s) => mustDirIno(checkPrivDir(s, res), b.dDev, b.dIno, () => badDirId(res)); chk(lSt); const [dFd, dSt] = ctx.openDir(b.leaf, () => badDirId(res)); chk(dSt); process.chdir(b.leaf);
  const pin = () => { ctx.chkDot(dSt); mustDirIno(fstatSync(ctx.pFd), b.pDev, b.pIno, () => badParentId(res)); mustDirIno(fstatSync(dFd), b.dDev, b.dIno, () => badDirId(res)); };
  pin(); const out = fn({ res, unbind, b, dFd, dSt, pin, ...ctx }); if (!o.dropLeaf) pin(); return out;
 });
}
export function readRegularFileBytesNoFollowSync(root, rel, pfx) { const res = nonEmpty(root) ? pres(root) : ''; return (!res || !findBinding(res)[1]) ? readWtFile(root, rel, pfx) : withBoundStage(res, ({ pin }) => { const out = pfx === undefined && nonEmpty(rel) && !rel.includes('/') && !rel.includes('\\') ? (() => { const bytes = readPinnedFile(rel, res); return { bytes, sha256: sha256Hex(bytes) }; })() : readWtFile('.', rel, pfx); pin(); return out; }); }
const readFileNoFollow = readRegularFileBytesNoFollowSync;
export function writeStageFileSync(sd, fn, c, expSha) { checkSimpleName(fn); const bytes = Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8'), exp = expSha ?? sha256Hex(bytes); return withBoundStage(sd, ({ res, dFd, pin }) => { const wSt = writeExclSync(fn, bytes, 0o444); pin(); const v = readPinnedFile(fn, res, wSt), fp = pj(res, fn); if (sha256Hex(v) !== exp) fail(`Digest mismatch on "${fp}".`); fsyncFd(dFd); return { path: fp, bytes: v, sha256: exp }; }); }
const mkdirBoundStage = (sd, sub) => (checkSimpleName(sub, 'directory'), withBoundStage(sd, ({ res, dFd }) => { const p = pj(res, sub); mkdirSync(sub, { recursive: false, mode: 0o700 }); checkPrivDir(lstatSync(sub), p); fsyncFd(dFd); return p; }));
export function cleanStageDirSync(dir) {
 withBoundStage(dir, ({ res, unbind, b, noLeaf, pFd, pSt, dFd, dSt, openDir, closeFd, chkDot, mustSame }) => {
  if (noLeaf) return unbind();
  const chkFd = (fd, p, st) => { mustSame(fstatSync(fd), st); mustSame(lstatSync(p), st); }, emptyDir = (cur) => {
   chkDot(cur);
   for (const ent of readdirSync('.')) {
    checkBasename(ent); chkDot(cur); const st = lstatSync(ent);
    if (isRegDir(st)) { if (badUid(st)) fail(`Untrusted owner in "${res}".`); const [cFd, cSt] = openDir(ent); mustSame(cSt, st); process.chdir(ent); emptyDir(cSt); process.chdir('..'); chkDot(cur); chkFd(cFd, ent, cSt); closeFd(cFd); rmdirSync(ent); }
    else { try { unlinkSync(ent); } catch (err) { if (!IS_WIN || !['EPERM', 'EACCES'].includes(errCode(err)) || !isRegFile(st) || st.nlink !== 1) throw err; let fd = null; try { fd = openSync(ent, O_RDWR | NOFOLLOW); if (!sameFile(fstatSync(fd), st)) badDirId(res); fchmodSync(fd, 0o600); } finally { closeQuietly(fd); } chkDot(cur); if (!sameFile(lstatSync(ent), st)) badDirId(res); unlinkSync(ent); } }
   }
  };
  emptyDir(dSt); process.chdir('..'); checkBoundary(res, b.wt); if (!sameDir(lstatOpt(b.pp), pSt)) badParentId(res); chkFd(pFd, '.', pSt); chkFd(dFd, b.leaf, dSt); closeFd(dFd); rmdirSync(b.leaf); unbind();
 }, { okGone: true, msg: `Refusing to clean unbound directory "${dir}".`, dropLeaf: true });
}
const cleanStage = cleanStageDirSync;
export const computeArtifactDigests = (buf) => ({ sha256: sha256Hex(buf), sha1: crypto.hash('sha1', buf, 'hex'), integrity: `sha512-${crypto.hash('sha512', buf, 'base64')}` });
export const formatSha256ChecksumLine = (sha256, filename) => `${sha256}  ${checkTgzName(filename)}\n`;
export function normalizeRegistryUrl(rawUrl, src = 'registry') {
 const bad = () => fail(`Invalid or non-canonical npm registry configured in ${src}.`); if (!nonEmpty(rawUrl)) bad();
 let u; try { u = new URL(rawUrl.trim()); } catch { bad(); }
 return (u.protocol !== 'https:' || u.hostname !== 'registry.npmjs.org' || u.port || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) ? bad() : REG;
}
export const assertCanonicalNpmRegistryUrl = (rawUrl, src) => { normalizeRegistryUrl(rawUrl, src); };
const checkPkgPubCfg = (pkg) => { if (pkg.publishConfig !== undefined) { if (!isObj(pkg.publishConfig)) fail('Bad publishConfig.'); for (const [k, v] of Object.entries(pkg.publishConfig)) { if (k === 'registry' || k.endsWith(':registry')) normalizeRegistryUrl(v, `publishConfig.${k}`); else if (k === 'access' ? v !== 'public' : k === 'tag' ? !nonEmpty(v) : fail(`Unsupported publishConfig key "${k}".`)) fail(`Bad publishConfig.${k}.`); } } };
function checkNpmConfig(root, pkg, env) {
 checkPkgPubCfg(pkg); const st = lstatOpt(safeWtPath(rp(root), '.npmrc'));
 if (st !== null) { if (!isRegFile(st)) fail('Invalid .npmrc in worktree.'); const ls = readFileNoFollow(root, '.npmrc').bytes.toString('utf8').split(/\r?\n/); for (let i = 0; i < ls.length; i++) { const t = ls[i].trim(); if (t && !t.startsWith('#') && !t.startsWith(';') && (/registry/i.test(t) || t.startsWith('//') || /\/\/[^/]+:/.test(t) || /(?:^|:|_)(?:auth|token|password)/i.test(t)) && !/^(?:@msn-control:)?registry=https:\/\/registry\.npmjs\.org\/?$/.test(t)) fail(`Disallowed registry or auth setting in .npmrc at line ${i + 1}.`); } }
 for (const [k, v] of Object.entries(env ?? {})) if (/^npm_config_(?:.*_)?registry$/i.test(k) && nonEmpty(v)) normalizeRegistryUrl(v, `env.${k}`);
}
const checkGhSlug = (s, l) => { if (!nonEmpty(s)) fail(`Bad GitHub slug in ${l}.`); const p = s.split('/'), [o, r] = p; return (p.length !== 2 || !o || !r || o === '.' || o === '..' || r === '.' || r === '..' || r.toLowerCase().endsWith('.git') || !SLUG_RE.test(o) || !SLUG_RE.test(r)) ? fail(`Bad GitHub slug "${s}" in ${l}.`) : `${o}/${r}`; };
const matchGhUrl = (u, gitPlus) => { const s = trimStr(u); return (!s || (!gitPlus && s.startsWith('git+'))) ? null : (PKG_GH_RE.exec(s) ?? GH_SSH_RE.exec(s)); };
export function parseCanonicalGitHubRepoSlug(pkg, env) {
 if (!isObj(pkg)) fail('Invalid package.json repository.');
 const raw = trimStr(typeof pkg.repository === 'string' ? pkg.repository : isObj(pkg.repository) ? pkg.repository.url : ''); if (!raw) fail('Missing package.json repository URL.');
 const m = matchGhUrl(raw, true); if (!m) fail('Invalid package.json repository URL: expected github.com.');
 const repo = checkGhSlug(m[1], 'package.json repository'), gr = env?.GITHUB_REPOSITORY;
 if (gr !== undefined) { if (typeof gr !== 'string' || (gr.length > 0 && !gr.trim())) fail('Invalid GITHUB_REPOSITORY.'); if (gr.trim() && checkGhSlug(gr.trim(), 'GITHUB_REPOSITORY').toLowerCase() !== repo.toLowerCase()) fail(`GITHUB_REPOSITORY != ${repo}.`); }
 return repo;
}
const originGhSlug = (u) => { const m = matchGhUrl(u, false); return m ? checkGhSlug(m[1], 'origin') : fail('Origin remote URL is not github.com.'); };
const readCheckoutPkg = (root) => { const { bytes, sha256 } = readFileNoFollow(root, 'package.json'), pkg = parseJson(bytes.toString('utf8'), 'package.json'); return (!isObj(pkg) || !nonEmpty(pkg.name) || !matches(pkg.version, SEMVER_RE)) ? fail('Bad package.json.') : { pkg, sha256 }; };
const reqSha = (v, n) => { const s = trimStr(v).toLowerCase(); return SHA_RE.test(s) ? s : fail(`Invalid ${n}: expected 40-hex SHA.`); };
const gitHeadSha = (ex, root, gEnv) => reqSha(gitText(ex, root, ['rev-parse', 'HEAD'], gEnv), 'HEAD');
const checkBundlePkg = (b, name, ver, pkgSha) => { if (b.packageName !== name || b.packageVersion !== ver) fail(`Qualification bundle mismatch for ${name}@${ver}.`); if (b.packageJsonSha256 !== pkgSha) fail('Qualification bundle packageJsonSha256 mismatch.'); if (!matches(b.headOid, HEX40_RE)) fail('Bad bundle headOid.'); };
const assertCommitAncestor = (ex, root, gEnv, anc, desc) => { if (!matches(anc, HEX40_RE) || !matches(desc, SHA_RE)) fail('Bad bundle headOid.'); try { runCmd(ex, 'git', ['merge-base', '--is-ancestor', anc, desc.toLowerCase()], root, gEnv); } catch { fail(`Bundle headOid (${anc}) is not an ancestor of (${desc}).`); } };
export function verifyReleaseTagAndCommit({ realRoot, env, expectedTag: expTagIn, execFileImpl: ex }) {
 const root = rp(realRoot), gEnv = mkGitEnv(env), git = (...a) => gitText(ex, root, a, gEnv), gd0 = safeWtPath(root, '.git'), badGit = () => fail(`Git worktree boundary mismatch for "${root}".`);
 if (!isRegDir(lstatOpt(gd0)) || lstatOpt(pj(gd0, 'commondir')) !== null) badGit();
 const gd = rp(gd0); for (const f of ['--show-toplevel', '--git-dir', '--git-common-dir']) { const o = git('rev-parse', f); if (!o || rp(pres(root, o)) !== (f === '--show-toplevel' ? root : gd)) badGit(); }
 const { pkg, sha256: pkgSha } = readCheckoutPkg(root), repo = parseCanonicalGitHubRepoSlug(pkg, env); checkNpmConfig(root, pkg, env);
 const { bundleSha256: bSha, bundle: wtB } = loadBundle(root, BREL), tag = `v${pkg.version}`; checkBundlePkg(wtB, pkg.name, pkg.version, pkgSha);
 const refTag = env?.GITHUB_REF_TYPE === 'tag' ? trimStr(env.GITHUB_REF_NAME) : '', inTag = trimStr(env?.INPUT_RELEASE_TAG), expTag = expTagIn !== undefined ? String(expTagIn).trim() : undefined;
 for (const [on, t, l] of [[expTag !== undefined, expTag, 'Explicit expectedTag'], [env?.GITHUB_REF_TYPE === 'tag', refTag, 'Release tag'], [Boolean(inTag), inTag, 'Release tag']]) if (on && (!TAG_RE.test(t) || t !== tag)) fail(`${l} (${t}) != (${tag}).`);
 if (expTag === undefined && env?.GITHUB_REF_TYPE !== 'tag' && !inTag) fail(`Missing release tag (${tag}).`);
 runCmd(ex, 'git', ['show-ref', '--verify', '--quiet', `refs/tags/${tag}`], root, gEnv);
 const peeled = git('rev-parse', `refs/tags/${tag}^{commit}`).toLowerCase(), hc = reqSha(git('rev-parse', 'HEAD'), 'HEAD');
 if (!SHA_RE.test(peeled) || peeled !== hc) fail(`Tag ${tag} != HEAD.`);
 for (const [k, exp, skip] of [[K_CAND, hc, 0], [K_SHA, hc, 1], [K_BASE, peeled, 0]]) if (env?.[k] !== undefined && (!skip || env[k] !== '') && exp !== reqSha(env[k], k)) fail(`Commit != ${k}.`);
 for (const [rel, sha] of [['package.json', pkgSha], [BREL, bSha]]) if (gitShowSha256(ex, root, ['show', `refs/tags/${tag}:${rel}`], gEnv) !== sha) fail(`${rel} != ${tag}.`);
 assertCommitAncestor(ex, root, gEnv, wtB.headOid, hc);
 const urls = [git('remote', 'get-url', 'origin').trim(), ...splitLines(git('remote', 'get-url', '--all', 'origin'))].filter(Boolean);
 if (urls.length < 2 || urls.some((u) => originGhSlug(u).toLowerCase() !== repo.toLowerCase())) fail(`Origin remote URL mismatch for "${repo}".`);
 const ls = splitLines(git('ls-remote', '--exit-code', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`)), remSha = ((ls.find((l) => l.endsWith(`refs/tags/${tag}^{}`)) ?? ls[0] ?? '').split(/\s+/)[0] ?? '').toLowerCase();
 if (!SHA_RE.test(remSha) || remSha !== peeled) fail(`Origin ${tag} != ${peeled}.`);
 return { packageName: pkg.name, packageVersion: pkg.version, githubRepo: repo, expectedTag: tag, headCommit: hc, packageJsonSha256: pkgSha, qualificationBundleSha256: bSha };
}
const verifyTag = verifyReleaseTagAndCommit, stageArgs = (o) => { const stageDir = o.stageDir ?? dn(o.tarballPath), filename = o.filename ?? bn(o.tarballPath); return { stageDir, filename, checksumFilename: o.checksumFilename ?? `${filename}.sha256` }; };
const checkReleaseOpts = (o, t) => { for (const k of 'packageName packageVersion githubRepo'.split(' ')) if (o[k] !== undefined && o[k] !== t[k]) fail(`Explicit ${k} (${o[k]}) != (${t[k]}).`); if (o.qualificationBundleSha256 !== undefined && o.qualificationBundleSha256 !== t.qualificationBundleSha256) fail('Qualification bundle digest mismatch.'); };
const reverifyTagSync = (realRoot, env, tag0, execFileImpl, bSha) => { const cur = verifyTag({ realRoot, env, expectedTag: tag0.expectedTag, execFileImpl }); return (!sameIdentity(cur, tag0) || (bSha && cur.qualificationBundleSha256 !== bSha)) ? fail('Bundle or release tag drifted.') : cur; };
export const extractTarballPackageManifestSync = (tarballBytes) => parseTarball(tarballBytes).manifest;
function verifyStageSync({ realRoot, stageDir, filename, checksumFilename: csFile, packageName: pkgName, packageVersion: pkgVer, digests, qualificationBundleSha256: bSha, env, headCommit, execFileImpl: ex = execFileSync }) {
 const root = rp(realRoot); checkBoundDir(stageDir, root);
 if (!nonEmpty(pkgName) || !matches(pkgVer, SEMVER_RE) || (checkTgzName(filename, 'artifact') && csFile !== `${filename}.sha256`)) fail('Bad stage identity.');
 const { bytes: tgz } = readFileNoFollow(stageDir, filename), act = computeArtifactDigests(tgz);
 if (act.sha256 !== digests.sha256 || act.sha1 !== digests.sha1 || act.integrity !== digests.integrity) fail('Staged tarball digest mismatch.');
 const { bytes: csBytes, sha256: checksumSha256 } = readFileNoFollow(stageDir, csFile);
 if (csBytes.toString('utf8') !== formatSha256ChecksumLine(digests.sha256, filename)) fail('Staged checksum mismatch.');
 const { bytes: bBytes, sha256: bundleSha256 } = readFileNoFollow(stageDir, BFILE), { bundleBytes: wtBytes, bundle: wtB } = loadBundle(root, BREL);
 if (bundleSha256 !== sha256Hex(wtBytes) || (bSha !== undefined && (!matches(bSha, HEX64_RE) || bundleSha256 !== bSha.toLowerCase()))) fail('Staged qualification bundle digest mismatch.');
 const sb = parseJson(bBytes.toString('utf8'), BFILE), { pkg: wtPkg, sha256: pkgSha } = readCheckoutPkg(root);
 if (!verifyBundle(sb, { requireProductionAttestation: true }).valid || [sb, wtB].some((b) => b.packageName !== pkgName || b.packageVersion !== pkgVer || b.packageTarballSha256 !== digests.sha256)) fail(`Qualification bundle mismatch for ${pkgName}@${pkgVer}.`);
 checkBundlePkg(wtB, pkgName, pkgVer, pkgSha); if (sb.packageJsonSha256 !== pkgSha || sb.headOid !== wtB.headOid) fail('Qualification bundle packageJsonSha256/headOid mismatch.');
 const gEnv = mkGitEnv(env); assertCommitAncestor(ex, root, gEnv, wtB.headOid, headCommit ? reqSha(headCommit, 'headCommit') : gitHeadSha(ex, root, gEnv));
 const tPkg = extractTarballPackageManifestSync(tgz); checkNpmConfig(root, wtPkg, env); checkPkgPubCfg(tPkg);
 if (tPkg.name !== pkgName || tPkg.name !== wtPkg.name || tPkg.version !== pkgVer || tPkg.version !== wtPkg.version || Boolean(tPkg.private || wtPkg.private) || !'publishConfig repository bin'.split(' ').every((k) => jcs(tPkg[k] ?? null) === jcs(wtPkg[k] ?? null))) fail(`Tarball package/package.json mismatch for ${pkgName}@${pkgVer}.`);
 return { tarballBytes: tgz, checksumBytes: csBytes, bundleBytes: bBytes, tarballSha256: act.sha256, checksumSha256, bundleSha256 };
}
export function withImmutablePublicationSnapshot(o, cb) {
 const root = rp(o.realRoot), { pkg: wtPkg } = readCheckoutPkg(root); checkReleaseOpts(o, { ...o, packageName: wtPkg.name, packageVersion: wtPkg.version });
 const { stageDir, filename, checksumFilename } = stageArgs(o), { tarballBytes, checksumBytes, bundleBytes, ...shas } = verifyStageSync({ ...o, realRoot: root, stageDir, filename, checksumFilename, packageName: wtPkg.name, packageVersion: wtPkg.version });
 const snap = mkTempStage(root); let isAsync = false;
 try {
  const put = (n, c, s) => writeStageFileSync(snap, n, c, s).path, userNpmrcPath = put('user.npmrc', `registry=${REG}/\n@msn-control:registry=${REG}/\n`), globalNpmrcPath = put('global.npmrc', '# empty\n');
  const res = cb({ snapshotDir: snap, tarballPath: put(filename, tarballBytes, shas.tarballSha256), checksumPath: put(checksumFilename, checksumBytes, shas.checksumSha256), qualificationBundlePath: put(BFILE, bundleBytes, shas.bundleSha256), userNpmrcPath, globalNpmrcPath, ...shas, digests: o.digests });
  if (res && typeof res.then === 'function') { isAsync = true; return res.finally(() => cleanStage(snap)); }
  return res;
 } finally { if (!isAsync) cleanStage(snap); }
}
const isPidDead = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return false; } catch (e) { return errCode(e) === 'ESRCH'; } };
const mkSiblingTmp = (pReal, pfx, wtRoot, expPSt) => { checkBoundary(pReal, wtRoot); const pSt = openPinnedDir(pReal, expPSt), d = mkdtempSync(pj(pReal, pfx)); if (!IS_WIN) { const fd = openSync(d, DIR_FLAGS); try { fchmodSync(fd, 0o700); } finally { closeQuietly(fd); } } return bindStageDir(d, wtRoot, pSt); };
const journalName = (leaf) => `${leaf}.replace-journal.json`, dropJournal = (jLeaf, pFd) => { unlinkQuietly(jLeaf); fsyncFd(pFd); };
const hasStageFiles = (names, m) => { const exp = new Set([m.filename, m.checksumFilename, BFILE, MFILE]); return names.length === 4 && names.every((n) => exp.has(n)); };
const openEmptyChild = (ctx, leaf, errP) => { if (!lstatOpt(leaf)) return null; checkPrivDir(lstatSync(leaf), errP); const [fd, st] = ctx.openDir(leaf, () => badDirId(errP)); process.chdir(leaf); ctx.chkDot(st); const n = readdirSync('.').length; process.chdir('..'); ctx.chkDot(ctx.pSt); ctx.closeFd(fd); return n > 0 ? fail(`Stage dir "${errP}" must be absent or empty.`) : st; };
function prepStageTarget(dirIn, wtRoot) { const finalDir = checkBoundary(dirIn, wtRoot), pReal = rp(dn(finalDir)), fLeaf = checkBasename(bn(finalDir)); checkBoundary(pReal, wtRoot); if (lstatOpt(journalName(finalDir))) recoverStageReplaceJournalSync(finalDir, wtRoot); const pSt = openPinnedDir(pReal); return { finalDir, pReal, pSt, finalStat: withPinnedParent(pReal, pSt.dev, pSt.ino, finalDir, (ctx) => openEmptyChild(ctx, fLeaf, finalDir)) }; }
export function acquireShortStageCommitLockSync(sd, wtRoot, hooks) {
 const res = checkBoundary(sd, wtRoot), pDir = dn(res), lp = `${res}.lock`, recDir = `${lp}.reclaim`, stale = pj(recDir, 'stale.lock'), contended = () => fail(`Concurrent release staging lock is already held at "${lp}".`);
 for (let att = 0; att < 2; att++) {
  try { const held = writeExclSync(lp, `${jStr({ pid: process.pid, createdAt: Date.now() })}\n`, 0o600, true); fsyncDir(pDir); return () => { if (sameFile(lstatOpt(lp), held)) unlinkQuietly(lp); }; }
  catch (err) {
   if (errCode(err) !== 'EEXIST') throw err; if (att > 0) contended(); try { mkdirSync(recDir, { recursive: false, mode: 0o700 }); } catch { contended(); }
   let iFd = null, done = false; const cleanRec = () => { if (!done) { done = true; unlinkQuietly(stale); try { rmdirSync(recDir); } catch { /**/ } } };
   try {
    const pre = lstatOpt(lp); if (!pre) { cleanRec(); continue; } if (!isRegFile(pre)) contended();
    try { iFd = openSync(lp, O_RDONLY | NOFOLLOW); } catch (oe) { if (errCode(oe) === 'ENOENT') { cleanRec(); continue; } contended(); }
    const fSt = fstatSync(iFd), buf = Buffer.alloc(4096); if (!sameFile(fSt, pre) || badUid(fSt) || fSt.size <= 0 || fSt.size >= buf.length || readSync(iFd, buf, 0, buf.length, 0) !== fSt.size) contended();
    let rec = null; try { rec = parseJson(buf.subarray(0, fSt.size).toString('utf8'), lp); } catch { rec = null; }
    if (!isObj(rec) || !isPidDead(rec.pid)) contended(); hooks?.onStaleLockObserved?.({ lockPath: lp, reclaimDir: recDir });
    if (!sameFile(lstatOpt(lp), fSt) || !sameFile(fstatSync(iFd), fSt)) contended();
    if (IS_WIN) { closeQuietly(iFd); iFd = null; } try { renameSync(lp, stale); } catch { contended(); }
    closeQuietly(iFd); iFd = null; unlinkSync(stale); rmdirSync(recDir); done = true; fsyncDir(pDir);
   } finally { closeQuietly(iFd); cleanRec(); }
  }
 }
 contended();
}
const lockStage = acquireShortStageCommitLockSync, rmBoundChild = (pReal, pSt, leaf, dSt, wtReal, chkDot) => { const p = pj(pReal, leaf); setBinding(p, pReal, pSt, leaf, dSt, wtReal); cleanStage(p); chkDot(pSt); };
function recoverJournalLocked(pReal, fLeaf, rFinal, wtReal, ctx, exLeaf) {
 const jLeaf = journalName(fLeaf), jPre = lstatOpt(jLeaf); if (!jPre) return null;
 if (!isRegFile(jPre) || badUid(jPre) || (!IS_WIN && (jPre.mode & 0o077) !== 0) || jPre.size <= 0 || jPre.size > 4096) fail(`Bad journal "${jLeaf}".`);
 const j = parseJson(readPinnedFile(jLeaf, rFinal, jPre).toString('utf8'), jLeaf);
 if (!isObj(j) || j.version !== 1 || j.finalLeaf !== fLeaf || !checkBasename(j.backupLeaf).startsWith('.missionspec-stage-prev-') || [fLeaf, exLeaf].includes(j.backupLeaf) || !['.missionspec-stage-build-', '.missionspec-dl-stage-'].some((p) => checkBasename(j.nextLeaf).startsWith(p)) || [fLeaf, j.backupLeaf, exLeaf].includes(j.nextLeaf)) fail(`Bad journal "${jLeaf}".`);
 const vDir = (l) => { const s = lstatOpt(l); return s && checkPrivDir(s, pj(pReal, l)) ? openPinnedDir(l, s) : null; }, rm = (l, s) => rmBoundChild(pReal, ctx.pSt, l, s, wtReal, ctx.chkDot);
 ctx.chkDot(ctx.pSt); let fSt = vDir(fLeaf), bSt = vDir(j.backupLeaf), nSt = vDir(j.nextLeaf), nOk = false, restored = null; const nPath = pj(pReal, j.nextLeaf);
 if (nSt) { setBinding(nPath, pReal, ctx.pSt, j.nextLeaf, nSt, wtReal); try { const m = readStageManifestSync(nPath, wtReal); nOk = withBoundStage(nPath, () => { const es = readdirSync('.'); return hasStageFiles(es, m) && es.every((fn) => isRegFile(lstatOpt(fn))); }); } catch { nOk = false; } ctx.chkDot(ctx.pSt); }
 if (!fSt && nOk && nSt) { renameSync(j.nextLeaf, fLeaf); BINDINGS.delete(nPath); fSt = vDir(fLeaf); setBinding(rFinal, pReal, ctx.pSt, fLeaf, fSt, wtReal); }
 else { if (nSt) rm(j.nextLeaf, nSt); if (!fSt && bSt) { renameSync(j.backupLeaf, fLeaf); restored = fSt = vDir(fLeaf); bSt = null; } }
 if (!fSt) fail(`Unrecoverable stage "${rFinal}".`); if (bSt) rm(j.backupLeaf, bSt); dropJournal(jLeaf, ctx.pFd); return restored;
}
export function recoverStageReplaceJournalSync(sd, wtRoot) { const wtReal = resolveRoot(wtRoot), rFinal = checkBoundary(sd, wtReal), pReal = rp(dn(rFinal)), fLeaf = checkBasename(bn(rFinal)); checkBoundary(pReal, wtReal); const unlock = lockStage(rFinal, wtReal); try { const pSt = openPinnedDir(pReal); return withPinnedParent(pReal, pSt.dev, pSt.ino, rFinal, (ctx) => recoverJournalLocked(pReal, fLeaf, rFinal, wtReal, ctx)); } finally { unlock(); } }
function commitStageSync(tmpDir, loc, wtRoot, preCheck, hooks) {
 const rTemp = pres(tmpDir), rFinal = pres(loc.finalDir), tLeaf = checkBasename(bn(rTemp)), fLeaf = checkBasename(bn(rFinal)), [tbKey, tb] = findBinding(rTemp);
 if (!tb || !wtRoot || tb.pp !== loc.pReal || dn(rFinal) !== loc.pReal || tb.leaf !== tLeaf) badDirId(rFinal);
 mustDirIno(openPinnedDir(loc.pReal, loc.pSt), tb.pDev, tb.pIno, () => badParentId(rFinal));
 fsyncDir(rTemp); const unlock = lockStage(rFinal, wtRoot);
 try {
  checkBoundary(rFinal, wtRoot); checkBoundary(rTemp, wtRoot); preCheck?.();
  withPinnedParent(loc.pReal, tb.pDev, tb.pIno, rFinal, (ctx) => {
   const recSt = recoverJournalLocked(loc.pReal, fLeaf, rFinal, tb.wt, ctx, tLeaf), { pFd, pSt, chkDot, mustSame } = ctx;
   const chkTmp = () => { chkDot(pSt); mustDirIno(checkPrivDir(lstatOpt(tLeaf), rTemp), tb.dDev, tb.dIno, () => badDirId(rFinal)); };
   chkTmp(); const fSt = openEmptyChild(ctx, fLeaf, rFinal);
   if (fSt !== null) {
    const expSt = loc.finalStat ?? recSt; if (!expSt) badDirId(rFinal); mustSame(fSt, expSt);
    const bkLeaf = `.missionspec-stage-prev-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, jLeaf = journalName(fLeaf);
    unlinkQuietly(jLeaf); writeExclSync(jLeaf, `${jStr({ version: 1, finalLeaf: fLeaf, backupLeaf: bkLeaf, nextLeaf: tLeaf })}\n`, 0o600);
    fsyncFd(pFd); chkTmp(); mustSame(lstatSync(fLeaf), fSt); renameSync(fLeaf, bkLeaf);
    try { hooks?.onAfterStageBackupRename?.({ finalDir: rFinal, backupLeaf: bkLeaf, journalLeaf: jLeaf, nextLeaf: tLeaf }); chkTmp(); renameSync(tLeaf, fLeaf); fsyncFd(pFd); }
    catch (err) { try { chkDot(pSt); if (!lstatOpt(fLeaf) && isDirIno(lstatOpt(bkLeaf), fSt.dev, fSt.ino)) renameSync(bkLeaf, fLeaf); if (lstatOpt(fLeaf)) dropJournal(jLeaf, pFd); } catch { /**/ } throw err; }
    rmBoundChild(loc.pReal, pSt, bkLeaf, fSt, tb.wt, chkDot); dropJournal(jLeaf, pFd);
   } else { chkTmp(); renameSync(tLeaf, fLeaf); fsyncFd(pFd); }
   const cSt = checkPrivDir(openPinnedDir(fLeaf), rFinal); mustDirIno(cSt, tb.dDev, tb.dIno, () => badDirId(rFinal));
   if (tbKey) BINDINGS.delete(tbKey); BINDINGS.delete(rTemp); setBinding(rFinal, loc.pReal, pSt, fLeaf, cSt, tb.wt);
  });
  fsyncDir(loc.pReal); const sd = rp(loc.finalDir); checkBoundDir(sd, wtRoot); return sd;
 } finally { unlock(); }
}
export async function packAndStageReleaseArtifacts({ realRoot, packageVersion: pv, stageDir: stageIn, env, execFileImpl: ex, hooks }) {
 const root = rp(realRoot), rawStage = stageIn ?? env?.RELEASE_STAGE_DIR, loc = prepStageTarget(rawStage || pj(rp(os.tmpdir()), `missionspec-release-${crypto.randomUUID()}`), root);
 const chkTag = () => verifyTag({ realRoot: root, env, expectedTag: `v${pv}`, execFileImpl: ex }), pre = chkTag(); let tmp = null, pTmp = null;
 try {
  tmp = mkSiblingTmp(loc.pReal, `.missionspec-stage-build-${process.pid}-`, root, loc.pSt); pTmp = mkTempStage(root);
  const pEnv = { ...(env ?? process.env) }; for (const k of STRIP_ENV) delete pEnv[k];
  const rawPack = String(runCmd(ex, 'npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', pTmp], root, pEnv)), post = chkTag(); if (!sameIdentity(post, pre)) fail('Drifted during pack.');
  const parsed = parseJson(rawPack, 'npm pack'), filename = checkTgzName((Array.isArray(parsed) ? parsed[0] : parsed)?.filename, 'filename'), { bytes: tgz } = readFileNoFollow(pTmp, filename), digests = computeArtifactDigests(tgz), csFile = `${filename}.sha256`, { packageJsonSha256: _p, ...mId } = post;
  for (const [n, c] of [[filename, tgz], [csFile, formatSha256ChecksumLine(digests.sha256, filename)], [BFILE, readFileNoFollow(root, BREL, QDIR).bytes], [MFILE, `${jStr({ schemaVersion: 1, ...mId, filename, checksumFilename: csFile, digests })}\n`]]) writeStageFileSync(tmp, n, c);
  if (verifyStageSync({ ...post, realRoot: root, stageDir: tmp, filename, checksumFilename: csFile, digests, env, execFileImpl: ex }).bundleSha256 !== post.qualificationBundleSha256) fail('Bundle drifted.');
  readStageManifestSync(tmp, post, root); const sd = commitStageSync(tmp, loc, root, () => { if (readFileNoFollow(root, 'package.json').sha256 !== post.packageJsonSha256 || readFileNoFollow(root, BREL, QDIR).sha256 !== post.qualificationBundleSha256) fail('Inputs drifted.'); }, hooks);
  tmp = null; const at = (n) => pj(sd, n); return { stageDir: sd, filename, checksumFilename: csFile, tarballPath: at(filename), checksumPath: at(csFile), qualificationBundlePath: at(BFILE), digests };
 } finally { try { if (pTmp) cleanStage(pTmp); } finally { if (tmp) cleanStage(tmp); } }
}
const prepPublishSync = (o, expTag) => { const tag0 = verifyTag({ realRoot: o.realRoot, env: o.env, expectedTag: expTag, execFileImpl: o.execFileImpl }); checkReleaseOpts(o, tag0); return { tag0, ...stageArgs(o) }; }, resolveRoot = (wt, env) => rp(wt ?? env?.RELEASE_WORKTREE_ROOT?.trim() ?? defaultRoot);
export async function stagePublishNpmPackage(o) {
 const { realRoot, packageVersion: pv, env, digests, fetchImpl, execFileImpl: ex } = o, { tag0, stageDir, filename, checksumFilename } = prepPublishSync(o, pv !== undefined ? `v${pv}` : undefined), chk = () => verifyStageSync({ ...tag0, realRoot, stageDir, filename, checksumFilename, digests, env, execFileImpl: ex }); chk();
 const url = `${REG}/${[tag0.packageName, tag0.packageVersion].map(encodeURIComponent).join('/')}`, res = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' } });
 if (res.status === 404) {
  await withImmutablePublicationSnapshot({ ...o, ...tag0 }, async (s) => {
   reverifyTagSync(realRoot, env, tag0, ex, s.bundleSha256); const pEnv = { ...(env ?? process.env) }; for (const k of Object.keys(pEnv)) if (k.toLowerCase().startsWith('npm_config_')) delete pEnv[k];
   for (const [k, v] of [['registry', REG], ['userconfig', s.userNpmrcPath], ['globalconfig', s.globalNpmrcPath]]) pEnv[`npm_config_${k}`] = pEnv[`NPM_CONFIG_${k.toUpperCase()}`] = v;
   runCmd(ex, 'npm', ['stage', 'publish', s.tarballPath, '--provenance', '--access', 'public', '--registry', REG, `--@msn-control:registry=${REG}`, '--userconfig', s.userNpmrcPath, '--globalconfig', s.globalNpmrcPath], s.snapshotDir, pEnv);
  });
  return { action: 'staged-publish', registryUrl: url };
 }
 if (res.status !== 200) fail(`HTTP ${res.status} from ${url}.`);
 const body = await res.text(); reverifyTagSync(realRoot, env, tag0, ex); chk(); const m = parseJson(body, url);
 if ((m?.name !== undefined && m.name !== tag0.packageName) || (m?.version !== undefined && m.version !== tag0.packageVersion) || m?.dist?.shasum !== digests.sha1 || m?.dist?.integrity !== digests.integrity) fail(`Published npm digest mismatch for ${tag0.packageName}@${tag0.packageVersion}.`);
 return { action: 'verified-existing', registryUrl: url };
}
const sanitizedGhEnv = (src, d) => copyEnv({ GH_TOKEN: typeof src?.GH_TOKEN === 'string' ? src.GH_TOKEN : (process.env.GH_TOKEN ?? ''), GH_HOST: 'github.com', GH_CONFIG_DIR: d, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, src, GH_ENV_ALLOW);
export function prepareDownloadedStageDirSync(dlDir, sd, wt, env = process.env, hooks) {
 if (wt !== undefined && !nonEmpty(wt)) fail('Invalid worktreeRoot.');
 const root = resolveRoot(wt, env), src = checkBoundary(dlDir, root); if (!isRegDir(lstatOpt(src))) fail(`Bad download dir "${dlDir}".`);
 const loc = prepStageTarget(sd, root); let tmp = mkSiblingTmp(loc.pReal, '.missionspec-dl-stage-', root, loc.pSt);
 try {
  const es = readdirSync(src).sort(); for (const n of es) writeStageFileSync(tmp, checkSimpleName(n, 'stage file'), readFileNoFollow(src, n).bytes);
  const m = readStageManifestSync(tmp, root); if (!hasStageFiles(es, m)) fail('Unexpected files in downloaded stage.');
  for (const [k, v] of [[K_CAND, env?.[K_CAND]], [K_BASE, env?.[K_BASE]]]) if (v !== undefined && m.headCommit !== reqSha(v, k)) fail(`Downloaded stage headCommit != ${k}.`);
  if (m.headCommit !== gitHeadSha(execFileSync, root, mkGitEnv(env))) fail('Downloaded stage headCommit != HEAD.');
  verifyStageSync({ ...m, realRoot: root, stageDir: tmp, env }); const c = commitStageSync(tmp, loc, root, undefined, hooks); tmp = null; return c;
 } finally { if (tmp) cleanStage(tmp); }
}
export function publishGitHubRelease(o) {
 const { realRoot, expectedTag, env, execFileImpl: ex } = o, { tag0, stageDir, filename, checksumFilename } = prepPublishSync(o, expectedTag), tag = tag0.expectedTag, repo = tag0.githubRepo;
 return withImmutablePublicationSnapshot({ ...o, ...tag0, stageDir, filename, checksumFilename }, (s) => {
  const ghEnv = sanitizedGhEnv(env, mkdirBoundStage(s.snapshotDir, 'gh-config')), runGh = (a) => String(runCmd(ex, 'gh', a, s.snapshotDir, ghEnv)), ghRel = (c, ...r) => runGh(['release', c, tag, '--repo', repo, ...r]), assets = [[filename, s.tarballPath, s.tarballSha256], [checksumFilename, s.checksumPath, s.checksumSha256], [BFILE, s.qualificationBundlePath, s.bundleSha256]];
  const checkRemoteTag = () => {
   const ref = parseJson(runGh(['api', `repos/${repo}/git/ref/tags/${tag}`]), tag); if (!isObj(ref) || (ref.ref !== undefined && ref.ref !== `refs/tags/${tag}`) || !isObj(ref.object)) fail(`Bad tag ref ${repo}@${tag}.`);
   let { type: t, sha } = ref.object; sha = trimStr(sha);
   for (let d = 0; d < 4 && t === 'tag'; d++) { if (!SHA_RE.test(sha)) fail(`Bad tag SHA "${sha}".`); const r = parseJson(runGh(['api', `repos/${repo}/git/tags/${sha}`]), sha); t = r?.object?.type; sha = trimStr(r?.object?.sha); }
   if (t !== 'commit' || !SHA_RE.test(sha) || sha.toLowerCase() !== tag0.headCommit) fail(`GitHub tag ${repo}@${tag} (${sha || 'unknown'}) != (${tag0.headCommit}).`);
  };
  const assertBound = () => { reverifyTagSync(realRoot, env, tag0, ex, s.bundleSha256); checkRemoteTag(); }, missingIn = (raw) => { const cur = parseJson(raw, tag)?.assets ?? [], vd = mkTempStage(realRoot); try { return assets.filter(([n, , sha]) => !Array.isArray(cur) || !cur.some((e) => isObj(e) && e.name === n) ? true : (ghRel('download', '--dir', vd, '--pattern', n), readFileNoFollow(vd, n).sha256 === sha ? false : fail(`Asset "${n}" mismatch.`))); } finally { cleanStage(vd); } };
  const syncAssets = (op, args) => { assertBound(); ghRel(op, ...args); if (missingIn(ghRel('view', '--json', 'assets')).length) fail(`Missing assets after ${op}.`); };
  let raw = null; checkRemoteTag(); try { raw = ghRel('view', '--json', 'assets'); } catch (e) { if (!/not found|404/i.test(errMsg(e))) fail(`GitHub release ${tag}: ${errMsg(e)}`); }
  if (raw === null) { syncAssets('create', [...assets.map(([, p]) => p), '--verify-tag', '--title', `MissionSpec ${tag}`, '--notes', `MissionSpec ${tag} release.`]); return { action: 'created', tag }; }
  const m = missingIn(raw); if (!m.length) { assertBound(); return { action: 'verified-existing', tag }; }
  syncAssets('upload', m.map(([, p]) => p)); return { action: 'updated', tag };
 });
}
export function readStageManifestSync(sd, infoOrRoot, maybeRoot) {
 const hasInfo = isObj(infoOrRoot), info = hasInfo ? infoOrRoot : undefined, bad = (s = '') => fail(`Invalid stage manifest${s}.`); checkBoundDir(sd, hasInfo ? maybeRoot : infoOrRoot);
 const raw = readFileNoFollow(sd, MFILE).bytes.toString('utf8'); if (raw.includes('"__proto__"')) bad();
 const p = parseJson(raw, MFILE), d = p?.digests; if (!isObj(p) || !isObj(d)) bad();
 const keys = Object.keys(p); for (const k of keys) if (!ALLOWED_MANIFEST_KEYS.has(k)) bad(`: unexpected key "${k}"`);
 let slug = ''; try { slug = checkGhSlug(p.githubRepo, MFILE); } catch { bad(); }
 if (keys.length !== ALLOWED_MANIFEST_KEYS.size || p.schemaVersion !== 1 || !nonEmpty(p.packageName) || !matches(p.packageVersion, SEMVER_RE) || slug !== p.githubRepo || p.expectedTag !== `v${p.packageVersion}` || !matches(p.headCommit, SHA_RE) || !matches(p.filename, TGZ_RE) || p.checksumFilename !== `${p.filename}.sha256` || Object.keys(d).length !== 3 || !matches(d.sha256, HEX64_RE) || !matches(d.sha1, SHA_RE) || !String(d.integrity ?? '').startsWith('sha512-') || !matches(p.qualificationBundleSha256, HEX64_RE) || (info && MANIFEST_ID_KEYS.some((k) => p[k] !== info[k]))) bad();
 return { ...p, digests: { sha256: d.sha256, sha1: d.sha1, integrity: d.integrity } };
}
export function parseReleaseHelperArgs(argv) {
 if (!Array.isArray(argv)) fail('CLI arguments must be an array.'); if (!argv.length) return { step: undefined };
 if (argv.length === 2 && argv[0] === '--step') { const v = argv[1]; return nonEmpty(v) && !v.startsWith('-') && VALID_STEPS.has(v) ? { step: v } : fail(`Invalid --step "${String(v)}".`); }
 fail(argv.includes('--step') ? 'Invalid --step usage.' : `Unknown CLI arguments: ${argv.map(String).join(' ')}`);
}
export async function runReleaseWorkflow(o = {}) {
 const step = o.argv !== undefined ? parseReleaseHelperArgs(o.argv).step : o.step; if (step !== undefined && !VALID_STEPS.has(step)) fail(`Invalid --step "${String(step)}".`);
 const env = o.env ?? process.env; if (o.worktreeRoot === undefined && env.RELEASE_WORKTREE_ROOT !== undefined && !nonEmpty(env.RELEASE_WORKTREE_ROOT)) fail('Invalid RELEASE_WORKTREE_ROOT.');
 const root = resolveRoot(o.worktreeRoot, env), ex = o.execFileImpl ?? execFileSync, fi = o.fetchImpl ?? globalThis.fetch, tagInfo = verifyTag({ realRoot: root, env, execFileImpl: ex }), sOpt = o.stageDir ?? env.RELEASE_STAGE_DIR;
 const packed = step === 'stage-npm' || step === 'publish-github' ? (() => { if (!sOpt) fail(`Missing RELEASE_STAGE_DIR for ${step}.`); const sd = rp(checkBoundary(pres(sOpt), root)); checkBoundDir(sd, root); return { ...readStageManifestSync(sd, tagInfo, root), stageDir: sd }; })() : await packAndStageReleaseArtifacts({ realRoot: root, packageVersion: tagInfo.packageVersion, stageDir: sOpt, env, execFileImpl: ex });
 if (step === 'pack') return { tagInfo, packed };
 try { const ctx = { ...tagInfo, ...packed, realRoot: root, env, fetchImpl: fi, execFileImpl: ex }; return { tagInfo, packed, npmResult: step !== 'publish-github' ? await stagePublishNpmPackage(ctx) : undefined, githubResult: step !== 'stage-npm' ? publishGitHubRelease(ctx) : undefined }; } finally { if (!step && !sOpt) cleanStage(packed.stageDir); }
}
if (process.argv[1] && pres(process.argv[1]) === fileURLToPath(import.meta.url)) {
 let p; try { p = parseReleaseHelperArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(`[release-helper] ERROR: ${errMsg(e)}\n`); process.exit(2); }
 runReleaseWorkflow({ step: p.step }).catch((e) => { process.stderr.write(`[release-helper] ERROR: ${errMsg(e)}\n`); process.exit(1); });
}
