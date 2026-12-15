import { Buffer } from 'node:buffer'; import { execFileSync } from 'node:child_process'; import * as crypto from 'node:crypto'; import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path'; import process from 'node:process'; import { URL, fileURLToPath } from 'node:url';
import { canonicalizeJcs, loadAndVerifyQualificationBundle, parseStrictJson, readRegularNonSymlinkWorktreeFile, resolveSafeWorktreePath, sha256Hex, validateAndParseNpmTarballSync, verifyQualificationBundle } from './verify-qualification-bundle.mjs';
const defaultRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url))), BUNDLE_FILE = 'v1-qualification-bundle.json', QUAL_DIR = 'docs/qualification', BUNDLE_REL = `${QUAL_DIR}/${BUNDLE_FILE}`, MANIFEST_FILE = 'release-stage-manifest.json';
const K_CAND = 'CANDIDATE_COMMIT_SHA', K_BASE = 'TRUSTED_PROTECTED_BASE_SHA', K_SHA = 'GITHUB_SHA', MANIFEST_ID_KEYS = 'packageName packageVersion githubRepo expectedTag headCommit qualificationBundleSha256'.split(' '), RELEASE_ID_KEYS = [...MANIFEST_ID_KEYS, 'packageJsonSha256'];
export const CANONICAL_NPM_REGISTRY = 'https://registry.npmjs.org', ALLOWED_MANIFEST_KEYS = new Set(['schemaVersion', ...MANIFEST_ID_KEYS, 'filename', 'checksumFilename', 'digests']);
const REG = CANONICAL_NPM_REGISTRY, SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, SHA_RE = /^[0-9a-f]{40}$/i, HEX64_RE = /^[0-9a-f]{64}$/i, TGZ_RE = /^[a-z0-9._-]+\.tgz$/i, NAME_RE = /^[a-zA-Z0-9._-]+$/, SLUG_PART_RE = /^[A-Za-z0-9_.-]+$/;
const GH_CAP = '([A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+?)(?:\\.git)?', PKG_GH_HTTPS_RE = new RegExp(`^(?:git\\+)?https:\\/\\/github\\.com\\/${GH_CAP}\\/?$`), ORIGIN_GH_HTTPS_RE = new RegExp(`^https:\\/\\/github\\.com\\/${GH_CAP}\\/?$`), GH_SSH_RE = new RegExp(`^git@github\\.com:${GH_CAP}$`);
const GH_ENV_ALLOWLIST = 'PATH HOME TMPDIR TMP TEMP SYSTEMROOT COMSPEC WINDIR'.split(' '), VALID_STEPS = new Set('pack stage-npm publish-github'.split(' ')), STRIP_ENV = 'GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN NPM_TOKEN ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL NPM_CONFIG_TOKEN npm_config__authToken npm_config__auth'.split(' ');
export const RELEASE_GIT_ENV_ALLOWLIST = [...GH_ENV_ALLOWLIST, ...'USER LOGNAME LANG LC_ALL SSH_AUTH_SOCK'.split(' ')];
const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL } = fs.constants, NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0, DIR_FLAGS = O_RDONLY | NOFOLLOW | (fs.constants.O_DIRECTORY ?? 0), EXCL_WRITE = O_WRONLY | O_CREAT | O_EXCL | NOFOLLOW;
const CREATED_STAGE_DIR_BINDINGS = new Map(), BINDINGS = CREATED_STAGE_DIR_BINDINGS, IS_WIN = process.platform === 'win32', pj = path.join, rp = (p) => fs.realpathSync.native(p), errMsg = (e) => (e instanceof Error ? e.message : String(e)), errCode = (e) => (e && typeof e === 'object' && 'code' in e ? e.code : '');
const fail = (m) => { throw new Error(m); }, badParentId = (p) => fail(`Stage parent directory identity changed for "${p}".`), badDirId = (p) => fail(`Stage directory identity changed for "${p}".`);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v), nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0, matches = (v, re) => typeof v === 'string' && re.test(v);
const isRegDir = (s) => Boolean(s && !s.isSymbolicLink() && s.isDirectory()), isRegFile = (s) => Boolean(s && !s.isSymbolicLink() && s.isFile()), badUid = (s) => typeof process.getuid === 'function' && s.uid !== process.getuid();
const sameFile = (a, b) => isRegFile(a) && isRegFile(b) && a.dev === b.dev && a.ino === b.ino, sameDir = (a, b) => isRegDir(a) && isRegDir(b) && a.dev === b.dev && a.ino === b.ino, isDirIno = (st, dev, ino) => isRegDir(st) && st.dev === dev && st.ino === ino, sameIdentity = (a, b) => RELEASE_ID_KEYS.every((k) => a[k] === b[k]);
const closeQuietly = (fd) => { if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } } }, unlinkQuietly = (p) => { try { fs.unlinkSync(p); } catch { /* ignore */ } };
const checkBasename = (n) => (typeof n !== 'string' || !n || n === '.' || n === '..' || n.includes('\0') || n.includes('/') || n.includes('\\') || path.posix.basename(n) !== n || path.win32.basename(n) !== n) ? fail(`Invalid basename "${String(n)}".`) : n;
const checkTgzName = (f, l = 'tarball') => (!matches(f, TGZ_RE) || path.posix.basename(f) !== f) ? fail(`Invalid ${l}: "${String(f)}".`) : f, checkSimpleName = (n, l = 'filename') => (!NAME_RE.test(n) || n === '.' || n === '..') ? fail(`Bad ${l} "${n}".`) : n, splitLines = (s) => String(s).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const lstatOpt = (p) => { try { return fs.lstatSync(p); } catch (e) { if (errCode(e) === 'ENOENT') return null; throw e; } }, checkPrivDir = (st, l) => (!isRegDir(st) ? fail(`Invalid stage dir "${l}".`) : badUid(st) ? fail(`Untrusted owner on "${l}".`) : !IS_WIN && (st.mode & 0o077) !== 0 ? fail(`Stage dir "${l}" must be 0o700.`) : st);
const openPinnedDir = (p, exp) => { const l = lstatOpt(p); if (!isRegDir(l)) fail(`Invalid directory "${p}".`); const fd = fs.openSync(p, DIR_FLAGS); try { const st = fs.fstatSync(fd); if (!sameDir(st, l) || (exp && !sameDir(st, exp))) fail(`Directory identity changed at "${p}".`); return st; } finally { closeQuietly(fd); } };
function withPinnedParent(parentPath, expPDev, expPIno, errPath, fn) {
 const savedCwd = process.cwd(), openFds = [], mustSameDir = (a, b, onBad = () => badDirId(errPath)) => { if (!sameDir(a, b)) onBad(); }, checkDot = (st, onBad) => mustSameDir(fs.lstatSync('.'), st, onBad); let restored = false;
 const openDir = (p, onBad = () => badDirId(errPath)) => { const l = lstatOpt(p); if (!isRegDir(l)) onBad(); const fd = fs.openSync(p, DIR_FLAGS); openFds.push(fd); const st = fs.fstatSync(fd); mustSameDir(st, l, onBad); return [fd, st]; };
 const closeFd = (fd) => { const i = openFds.lastIndexOf(fd); if (i >= 0) openFds.splice(i, 1); closeQuietly(fd); };
 try { const [parentFd, parentStat] = openDir(parentPath, () => badParentId(errPath)); if (!isDirIno(parentStat, expPDev, expPIno)) badParentId(errPath); process.chdir(parentPath); checkDot(parentStat, () => badParentId(errPath)); const res = fn({ parentFd, parentStat, openDir, closeFd, checkDot, mustSameDir }); process.chdir(savedCwd); restored = true; return res; }
 finally { for (let i = openFds.length - 1; i >= 0; i--) closeQuietly(openFds[i]); if (!restored) { try { process.chdir(savedCwd); } catch { /* ignore */ } } }
}
const copyEnv = (dst, src, keys) => { for (const k of keys) { const v = src?.[k] ?? process.env[k]; if (typeof v === 'string') dst[k] = v; } return dst; };
const fsyncDir = (p) => { if (IS_WIN) return; let fd = null; try { fd = fs.openSync(p, DIR_FLAGS); fs.fsyncSync(fd); } catch (e) { if (!'EINVAL EBADF ENOTSUP'.split(' ').includes(errCode(e))) throw e; } finally { closeQuietly(fd); } };
export const createSanitizedReleaseGitEnv = (src = process.env) => copyEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: IS_WIN ? 'NUL' : '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' }, src, RELEASE_GIT_ENV_ALLOWLIST);
const runCmd = (execImpl, bin, args, cwd, env) => execImpl(bin, args, { cwd, encoding: 'utf8', shell: false, ...(env ? { env } : {}) });
const runBuf = (execImpl, bin, args, cwd, env) => { const o = execImpl(bin, args, { cwd, shell: false, ...(env ? { env } : {}) }); return Buffer.isBuffer(o) ? o : o instanceof Uint8Array ? Buffer.from(o) : typeof o === 'string' ? Buffer.from(o, 'utf8') : fail(`Unexpected output from ${bin}.`); };
const gitText = (execImpl, root, args, gitEnv = createSanitizedReleaseGitEnv()) => String(runCmd(execImpl, 'git', args, root, gitEnv)).trim();
export const gitShowSha256 = (execImpl, root, args, gitEnv = createSanitizedReleaseGitEnv()) => sha256Hex(runBuf(execImpl, 'git', args, root, gitEnv));
const readFileNoFollow = readRegularNonSymlinkWorktreeFile;
export const readRegularFileBytesNoFollowSync = (root, relPosix, allowedPrefix) => readFileNoFollow(root, relPosix, allowedPrefix);
const isOutside = (root, p) => { const r = path.relative(root, p); return Boolean(r) && (r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)); };
export function assertExternalStagePathBoundarySync(candidatePath, worktreeRoot) {
 if (!nonEmpty(candidatePath)) fail('Stage directory path must be a non-empty string.');
 const resolved = path.resolve(candidatePath), parsed = path.parse(resolved), segs = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean); let cur = parsed.root;
 for (let i = 0; i < segs.length; i++) { cur = pj(cur, segs[i]); const st = i === segs.length - 1 ? lstatOpt(cur) : fs.lstatSync(cur); if (st && !isRegDir(st)) fail(`${st.isSymbolicLink() ? 'Symlink not permitted' : 'Non-directory'} in stage path "${candidatePath}".`); }
 const parentDir = path.dirname(resolved); if (!isRegDir(fs.lstatSync(parentDir))) fail(`Invalid stage parent "${parentDir}".`);
 const target = pj(rp(parentDir), path.basename(resolved)); if (worktreeRoot) { const wt = rp(worktreeRoot); if (!isOutside(wt, resolved) || !isOutside(wt, target)) fail(`Stage dir "${candidatePath}" is inside worktree.`); }
 return target;
}
const checkBoundary = assertExternalStagePathBoundarySync;
export const assertPrivateExternalDirSync = (dir, wtRoot) => { checkBoundary(dir, wtRoot); const st = checkPrivDir(fs.lstatSync(dir), dir); if (wtRoot && !isOutside(rp(wtRoot), rp(dir))) fail(`Stage dir "${dir}" is inside worktree.`); return st; };
const findBinding = (resolved) => { if (BINDINGS.has(resolved)) return [resolved, BINDINGS.get(resolved)]; try { const t = checkBoundary(resolved), r = lstatOpt(t) ? rp(t) : t; if (BINDINGS.has(r)) return [r, BINDINGS.get(r)]; } catch { /* ignore */ } return [null, undefined]; };
const bindStageDir = (dirPath, wtRoot, expPSt) => { assertPrivateExternalDirSync(dirPath, wtRoot); const r = rp(dirPath), pp = path.dirname(r), leaf = checkBasename(path.basename(r)); checkBoundary(r, wtRoot); const pSt = openPinnedDir(pp, expPSt), dSt = checkPrivDir(openPinnedDir(r), r); BINDINGS.set(r, { parentPath: pp, parentDev: pSt.dev, parentIno: pSt.ino, leafName: leaf, dirDev: dSt.dev, dirIno: dSt.ino, worktreeRoot: wtRoot ? rp(wtRoot) : undefined }); return r; };
const checkBoundDir = (d, wtRoot) => { const st = assertPrivateExternalDirSync(d, wtRoot), r = path.resolve(d), [, b] = findBinding(r); if (b) { if (path.dirname(r) !== b.parentPath || checkBasename(path.basename(r)) !== b.leafName) badDirId(d); if (!isDirIno(openPinnedDir(b.parentPath), b.parentDev, b.parentIno)) badParentId(d); if (!isDirIno(openPinnedDir(r), b.dirDev, b.dirIno)) badDirId(d); } return st; };
const prepareStageDirSync = (dirIn, wtRoot) => { if (!dirIn) return mkSiblingTmp(checkBoundary(rp(os.tmpdir()), wtRoot), 'missionspec-release-', wtRoot); const r = rp(checkBoundary(path.resolve(dirIn), wtRoot)); assertPrivateExternalDirSync(r, wtRoot); return findBinding(r)[1] ? (checkBoundDir(r, wtRoot), r) : bindStageDir(r, wtRoot); };
function writeStageFileSync(stageDir, filename, content, expectedSha256) {
 checkSimpleName(filename); checkBoundDir(stageDir);
 const b = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'), exp = expectedSha256 ?? sha256Hex(b), fp = pj(stageDir, filename), fd = fs.openSync(fp, EXCL_WRITE, 0o444);
 try { fs.writeFileSync(fd, b); fs.fsyncSync(fd); if (!IS_WIN) fs.fchmodSync(fd, 0o444); } finally { closeQuietly(fd); }
 const { bytes, sha256 } = readFileNoFollow(stageDir, filename); if (sha256 !== exp) fail(`Digest mismatch on "${fp}".`); return { path: fp, bytes, sha256: exp };
}
export function cleanStageDirSync(dir) {
 if (!nonEmpty(dir)) fail('Stage directory path must be a non-empty string.');
 const resolved = path.resolve(dir), parentPath = path.dirname(resolved), leafName = checkBasename(path.basename(resolved)), [bKey, binding] = findBinding(resolved);
 try { checkBoundary(resolved, binding?.worktreeRoot); } catch (e) { if (binding && errCode(e) === 'ENOENT') badParentId(resolved); throw e; }
 let expPDev, expPIno, expDDev, expDIno;
 if (binding) { if (parentPath !== binding.parentPath || leafName !== binding.leafName) badDirId(resolved); ({ parentDev: expPDev, parentIno: expPIno, dirDev: expDDev, dirIno: expDIno } = binding); }
 else { if (lstatOpt(resolved) === null) return; assertPrivateExternalDirSync(resolved); const pSt = openPinnedDir(parentPath), dSt = checkPrivDir(openPinnedDir(resolved), resolved); expPDev = pSt.dev; expPIno = pSt.ino; expDDev = dSt.dev; expDIno = dSt.ino; }
 const clear = () => { if (bKey) BINDINGS.delete(bKey); BINDINGS.delete(resolved); };
 withPinnedParent(parentPath, expPDev, expPIno, resolved, ({ parentFd, parentStat, openDir, closeFd, checkDot, mustSameDir }) => {
  const emptyDir = (curStat) => {
   checkDot(curStat);
   for (const ent of fs.readdirSync('.')) {
    checkBasename(ent); checkDot(curStat); const st = fs.lstatSync(ent);
    if (isRegDir(st)) { if (badUid(st)) fail(`Untrusted owner in "${resolved}".`); const [cFd, cSt] = openDir(ent); mustSameDir(cSt, st); process.chdir(ent); checkDot(cSt); emptyDir(cSt); process.chdir('..'); checkDot(curStat); mustSameDir(fs.fstatSync(cFd), cSt); mustSameDir(fs.lstatSync(ent), cSt); closeFd(cFd); fs.rmdirSync(ent); }
    else { try { fs.unlinkSync(ent); } catch (err) { const c = errCode(err); if (IS_WIN && (c === 'EPERM' || c === 'EACCES') && isRegFile(st) && st.nlink === 1) { checkDot(curStat); const fd = fs.openSync(ent, O_RDWR | NOFOLLOW); try { if (!sameFile(fs.fstatSync(fd), st)) badDirId(resolved); fs.fchmodSync(fd, 0o600); } finally { closeQuietly(fd); } checkDot(curStat); if (!sameFile(fs.lstatSync(ent), st)) badDirId(resolved); fs.unlinkSync(ent); } else throw err; } }
   }
  };
  const leafStat = lstatOpt(leafName); if (leafStat === null) { clear(); return; }
  checkPrivDir(leafStat, resolved); if (!isDirIno(leafStat, expDDev, expDIno)) badDirId(resolved);
  const [dirFd, dirStat] = openDir(leafName); mustSameDir(dirStat, leafStat); process.chdir(leafName); checkDot(dirStat); emptyDir(dirStat);
  process.chdir('..'); checkBoundary(resolved, binding?.worktreeRoot); if (!sameDir(lstatOpt(parentPath), parentStat)) badParentId(resolved);
  checkDot(parentStat); mustSameDir(fs.fstatSync(parentFd), parentStat); mustSameDir(fs.fstatSync(dirFd), dirStat); mustSameDir(fs.lstatSync(leafName), dirStat); closeFd(dirFd); fs.rmdirSync(leafName); clear();
 });
}
export const computeArtifactDigests = (buf) => ({ sha256: sha256Hex(buf), sha1: crypto.hash('sha1', buf, 'hex'), integrity: `sha512-${crypto.hash('sha512', buf, 'base64')}` });
export const formatSha256ChecksumLine = (sha256, filename) => `${sha256}  ${checkTgzName(filename)}\n`;
export function normalizeRegistryUrl(rawUrl, sourceName = 'registry') {
 const bad = () => fail(`Invalid or non-canonical npm registry configured in ${sourceName}.`); if (!nonEmpty(rawUrl)) bad();
 let u; try { u = new URL(rawUrl.trim()); } catch { bad(); }
 if (u.protocol !== 'https:' || u.hostname !== 'registry.npmjs.org' || u.port || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) bad();
 return REG;
}
export const assertCanonicalNpmRegistryUrl = (rawUrl, sourceName) => { normalizeRegistryUrl(rawUrl, sourceName); };
function checkNpmConfig(realRoot, pkg, env) {
 if (pkg.publishConfig !== undefined) {
  if (!isObj(pkg.publishConfig)) fail('Invalid publishConfig.');
  for (const [k, v] of Object.entries(pkg.publishConfig)) { if (k === 'registry' || k.endsWith(':registry')) normalizeRegistryUrl(v, `publishConfig.${k}`); else if (k === 'access') { if (v !== 'public') fail('Invalid publishConfig.access.'); } else if (k === 'tag') { if (!nonEmpty(v)) fail('Invalid publishConfig.tag.'); } else fail(`Unsupported publishConfig key "${k}".`); }
 }
 const npmrcSt = lstatOpt(resolveSafeWorktreePath(rp(realRoot), '.npmrc'));
 if (npmrcSt !== null) {
  if (!isRegFile(npmrcSt)) fail('Invalid .npmrc in worktree.');
  const lines = readFileNoFollow(realRoot, '.npmrc').bytes.toString('utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) { const t = lines[i].trim(); if (t && !t.startsWith('#') && !t.startsWith(';') && (/registry/i.test(t) || t.startsWith('//') || /\/\/[^/]+:/.test(t) || /(?:^|:|_)(?:auth|token|password)/i.test(t)) && !/^(?:@msn-control:)?registry=https:\/\/registry\.npmjs\.org\/?$/.test(t)) fail(`Disallowed registry or auth setting in .npmrc at line ${i + 1}.`); }
 }
 for (const [k, v] of Object.entries(env ?? {})) if (/^npm_config_(?:.*_)?registry$/i.test(k) && nonEmpty(v)) normalizeRegistryUrl(v, `env.${k}`);
}
const checkGhSlug = (slug, label) => { if (!nonEmpty(slug)) fail(`Invalid GitHub repository slug in ${label}.`); const p = slug.split('/'), [o, r] = p; if (p.length !== 2 || !o || !r || o === '.' || o === '..' || r === '.' || r === '..' || r.toLowerCase().endsWith('.git') || !SLUG_PART_RE.test(o) || !SLUG_PART_RE.test(r)) fail(`Invalid GitHub repository slug "${slug}" in ${label}.`); return `${o}/${r}`; };
export function parseCanonicalGitHubRepoSlug(pkg, env) {
 if (!isObj(pkg)) fail('Invalid package.json repository.');
 const raw = typeof pkg.repository === 'string' ? pkg.repository.trim() : isObj(pkg.repository) && typeof pkg.repository.url === 'string' ? pkg.repository.url.trim() : ''; if (!raw) fail('Missing package.json repository URL.');
 const m = PKG_GH_HTTPS_RE.exec(raw) ?? GH_SSH_RE.exec(raw); if (!m) fail('Invalid package.json repository URL: expected github.com.');
 const repo = checkGhSlug(m[1], 'package.json repository'), gr = env?.GITHUB_REPOSITORY;
 if (gr !== undefined) { if (typeof gr !== 'string' || (gr.length > 0 && !gr.trim())) fail('Invalid GITHUB_REPOSITORY.'); if (gr.trim() && checkGhSlug(gr.trim(), 'env.GITHUB_REPOSITORY').toLowerCase() !== repo.toLowerCase()) fail(`GITHUB_REPOSITORY != ${repo}.`); }
 return repo;
}
const originGhSlug = (url) => { const m = nonEmpty(url) ? ORIGIN_GH_HTTPS_RE.exec(url.trim()) ?? GH_SSH_RE.exec(url.trim()) : null; if (!m) fail('Origin remote URL is not a canonical github.com repository URL.'); return checkGhSlug(m[1], 'origin remote URL'); };
const readCheckoutPkg = (rootReal) => { const { bytes, sha256 } = readFileNoFollow(rootReal, 'package.json'), pkg = parseStrictJson(bytes.toString('utf8'), 'package.json'); if (!isObj(pkg) || !nonEmpty(pkg.name) || !matches(pkg.version, SEMVER_RE)) fail('Invalid package.json.'); return { pkg, sha256 }; };
const reqSha = (v, name) => { const s = typeof v === 'string' ? v.trim().toLowerCase() : ''; if (!SHA_RE.test(s)) fail(`Invalid ${name}: expected 40-hex commit SHA.`); return s; };
export function verifyReleaseTagAndCommit({ realRoot, env, expectedTag: expectedTagInput, execFileImpl }) {
 const rootReal = rp(realRoot), gitEnv = createSanitizedReleaseGitEnv(env), git = (...a) => gitText(execFileImpl, rootReal, a, gitEnv), gitDir = resolveSafeWorktreePath(rootReal, '.git'), badGit = () => fail(`Git worktree boundary mismatch for "${rootReal}".`);
 if (!isRegDir(lstatOpt(gitDir)) || lstatOpt(pj(gitDir, 'commondir')) !== null) badGit();
 const gdReal = rp(gitDir); for (const [flag, exp] of [['--show-toplevel', rootReal], ['--git-dir', gdReal], ['--git-common-dir', gdReal]]) { const out = git('rev-parse', flag); if (!out || rp(path.resolve(rootReal, out)) !== exp) badGit(); }
 const { pkg, sha256: pkgSha } = readCheckoutPkg(rootReal), githubRepo = parseCanonicalGitHubRepoSlug(pkg, env); checkNpmConfig(rootReal, pkg, env);
 const { sha256: bundleSha } = readFileNoFollow(rootReal, BUNDLE_REL, QUAL_DIR), tag = `v${pkg.version}`;
 const refTag = env?.GITHUB_REF_TYPE === 'tag' ? (env.GITHUB_REF_NAME ?? '').trim() : '', inputTag = typeof env?.INPUT_RELEASE_TAG === 'string' ? env.INPUT_RELEASE_TAG.trim() : '', explicitTag = expectedTagInput !== undefined ? String(expectedTagInput).trim() : undefined;
 for (const [on, t, l] of [[explicitTag !== undefined, explicitTag, 'Explicit expectedTag'], [env?.GITHUB_REF_TYPE === 'tag', refTag, 'Release tag'], [Boolean(inputTag), inputTag, 'Release tag']]) if (on && (!TAG_RE.test(t) || t !== tag)) fail(`${l} (${t}) != (${tag}).`);
 if (explicitTag === undefined && env?.GITHUB_REF_TYPE !== 'tag' && !inputTag) fail(`Missing release tag (${tag}).`);
 runCmd(execFileImpl, 'git', ['show-ref', '--verify', '--quiet', `refs/tags/${tag}`], rootReal, gitEnv);
 const peeled = git('rev-parse', `refs/tags/${tag}^{commit}`).toLowerCase(), headCommit = git('rev-parse', 'HEAD').toLowerCase();
 if (!SHA_RE.test(peeled) || peeled !== headCommit) fail(`Tag ${tag} (${peeled}) != HEAD (${headCommit}).`);
 for (const [k, exp, skipEmpty] of [[K_CAND, headCommit, false], [K_SHA, headCommit, true], [K_BASE, peeled, false]]) if (env?.[k] !== undefined && (!skipEmpty || env[k] !== '') && exp !== reqSha(env[k], k)) fail(`Release commit (${headCommit}) != ${k}.`);
 for (const [rel, sha] of [['package.json', pkgSha], [BUNDLE_REL, bundleSha]]) if (gitShowSha256(execFileImpl, rootReal, ['show', `refs/tags/${tag}:${rel}`], gitEnv) !== sha) fail(`${rel} != refs/tags/${tag}.`);
 const allUrls = [git('remote', 'get-url', 'origin').trim(), ...splitLines(git('remote', 'get-url', '--all', 'origin'))].filter(Boolean);
 if (allUrls.length < 2 || allUrls.some((u) => originGhSlug(u).toLowerCase() !== githubRepo.toLowerCase())) fail(`Origin remote URL mismatch for "${githubRepo}".`);
 const lsLines = splitLines(git('ls-remote', '--exit-code', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`)), remSha = ((lsLines.find((l) => l.endsWith(`refs/tags/${tag}^{}`)) ?? lsLines[0] ?? '').split(/\s+/)[0] ?? '').toLowerCase();
 if (!SHA_RE.test(remSha) || remSha !== peeled) fail(`Origin refs/tags/${tag} (${remSha}) != ${peeled}.`);
 return { packageName: pkg.name, packageVersion: pkg.version, githubRepo, expectedTag: tag, headCommit, packageJsonSha256: pkgSha, qualificationBundleSha256: bundleSha };
}
const stageArgs = (o) => { const stageDir = o.stageDir ?? path.dirname(o.tarballPath), filename = o.filename ?? path.basename(o.tarballPath); return { stageDir, filename, checksumFilename: o.checksumFilename ?? `${filename}.sha256` }; };
const checkReleaseOpts = (o, t) => { for (const k of 'packageName packageVersion githubRepo'.split(' ')) if (o[k] !== undefined && o[k] !== t[k]) fail(`Explicit ${k} (${o[k]}) != (${t[k]}).`); if (o.qualificationBundleSha256 !== undefined && o.qualificationBundleSha256 !== t.qualificationBundleSha256) fail('Qualification bundle digest mismatch against release tag.'); };
const reverifyTagSync = (realRoot, env, tag0, execFileImpl, bundleSha) => { const cur = verifyReleaseTagAndCommit({ realRoot, env, expectedTag: tag0.expectedTag, execFileImpl }); if (!sameIdentity(cur, tag0) || (bundleSha && cur.qualificationBundleSha256 !== bundleSha)) fail('Bundle or release tag drifted.'); return cur; };
export const extractTarballPackageManifestSync = (tarballBytes) => validateAndParseNpmTarballSync(tarballBytes).manifest;
function verifyStageSync(realRoot, stageDir, filename, csFile, pkgName, pkgVer, digests, bundleSha, env) {
 const rootReal = rp(realRoot); checkBoundDir(stageDir, rootReal);
 if (!nonEmpty(pkgName) || !matches(pkgVer, SEMVER_RE)) fail('Invalid package identity.');
 checkTgzName(filename, 'artifact'); if (csFile !== `${filename}.sha256`) fail(`Invalid artifact "${filename}".`);
 const { bytes: tarballBytes } = readFileNoFollow(stageDir, filename), actual = computeArtifactDigests(tarballBytes);
 if (actual.sha256 !== digests.sha256 || actual.sha1 !== digests.sha1 || actual.integrity !== digests.integrity) fail('Staged tarball digest mismatch.');
 const { bytes: checksumBytes, sha256: checksumSha256 } = readFileNoFollow(stageDir, csFile);
 if (checksumBytes.toString('utf8') !== formatSha256ChecksumLine(digests.sha256, filename)) fail('Staged checksum mismatch.');
 const { bytes: bundleBytes, sha256: bundleSha256 } = readFileNoFollow(stageDir, BUNDLE_FILE), { bundleBytes: wtBytes, bundle: wtBundle } = loadAndVerifyQualificationBundle(rootReal, BUNDLE_REL);
 if (bundleSha256 !== sha256Hex(wtBytes) || (bundleSha !== undefined && (!matches(bundleSha, HEX64_RE) || bundleSha256 !== bundleSha.toLowerCase()))) fail('Staged qualification bundle digest mismatch.');
 const sb = parseStrictJson(bundleBytes.toString('utf8'), BUNDLE_FILE);
 if (!verifyQualificationBundle(sb, { requireProductionAttestation: true }).valid || [sb, wtBundle].some((b) => b.packageName !== pkgName || b.packageVersion !== pkgVer || b.packageTarballSha256 !== digests.sha256)) fail(`Qualification bundle mismatch for ${pkgName}@${pkgVer}.`);
 const { pkg: wtPkg } = readCheckoutPkg(rootReal), tarPkg = extractTarballPackageManifestSync(tarballBytes); checkNpmConfig(rootReal, wtPkg, env); checkNpmConfig(rootReal, tarPkg, env);
 const sameJcs = (k) => canonicalizeJcs(tarPkg[k] ?? null) === canonicalizeJcs(wtPkg[k] ?? null);
 if (tarPkg.name !== pkgName || tarPkg.name !== wtPkg.name || tarPkg.version !== pkgVer || tarPkg.version !== wtPkg.version || Boolean(tarPkg.private || wtPkg.private) || !'publishConfig repository bin'.split(' ').every(sameJcs)) fail(`Tarball package/package.json mismatch for ${pkgName}@${pkgVer}.`);
 return { tarballBytes, checksumBytes, bundleBytes, tarballSha256: actual.sha256, checksumSha256, bundleSha256 };
}
export function withImmutablePublicationSnapshot(options, callback) {
 const rootReal = rp(options.realRoot), { pkg: wtPkg } = readCheckoutPkg(rootReal); checkReleaseOpts(options, { ...options, packageName: wtPkg.name, packageVersion: wtPkg.version });
 const { stageDir, filename, checksumFilename } = stageArgs(options), { tarballBytes, checksumBytes, bundleBytes, ...shas } = verifyStageSync(rootReal, stageDir, filename, checksumFilename, wtPkg.name, wtPkg.version, options.digests, options.qualificationBundleSha256, options.env);
 const snapshotDir = prepareStageDirSync(undefined, rootReal); let isAsync = false;
 try {
  const put = (n, c, s) => writeStageFileSync(snapshotDir, n, c, s).path, userNpmrcPath = put('user.npmrc', `registry=${REG}/\n@msn-control:registry=${REG}/\n`), globalNpmrcPath = put('global.npmrc', '# empty\n');
  const res = callback({ snapshotDir, tarballPath: put(filename, tarballBytes, shas.tarballSha256), checksumPath: put(checksumFilename, checksumBytes, shas.checksumSha256), qualificationBundlePath: put(BUNDLE_FILE, bundleBytes, shas.bundleSha256), userNpmrcPath, globalNpmrcPath, ...shas, digests: options.digests });
  if (res && typeof res.then === 'function') { isAsync = true; return res.finally(() => cleanStageDirSync(snapshotDir)); }
  return res;
 } finally { if (!isAsync) cleanStageDirSync(snapshotDir); }
}
const isPidDead = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return false; } catch (e) { return errCode(e) === 'ESRCH'; } };
const checkEmptyStage = (d, wtRoot) => (checkBoundary(d, wtRoot), lstatOpt(d) === null ? false : (assertPrivateExternalDirSync(d, wtRoot), fs.readdirSync(d).length > 0 ? fail(`Stage dir "${d}" must be absent or empty.`) : true));
const mkSiblingTmp = (parentReal, prefix, wtRoot, expPSt) => { checkBoundary(parentReal, wtRoot); const pSt = openPinnedDir(parentReal, expPSt), dir = fs.mkdtempSync(pj(parentReal, prefix)); if (!IS_WIN) { const fd = fs.openSync(dir, DIR_FLAGS); try { fs.fchmodSync(fd, 0o700); } finally { closeQuietly(fd); } } return bindStageDir(dir, wtRoot, pSt); };
const prepStageTarget = (dirIn, wtRoot) => { const finalDir = checkBoundary(dirIn, wtRoot), parentReal = rp(path.dirname(finalDir)); checkBoundary(parentReal, wtRoot); const parentStat = openPinnedDir(parentReal), ex = checkEmptyStage(finalDir, wtRoot); return { finalDir, parentReal, parentStat, finalStat: ex ? openPinnedDir(finalDir) : null }; };
export function acquireShortStageCommitLockSync(stageDir, worktreeRoot, hooks) {
 const resolved = checkBoundary(stageDir, worktreeRoot), parentDir = path.dirname(resolved), lockPath = `${resolved}.lock`, reclaimDir = `${lockPath}.reclaim`, stalePath = pj(reclaimDir, 'stale.lock');
 const contended = () => fail(`Concurrent release staging lock is already held at "${lockPath}".`), release = (exp) => { if (sameFile(lstatOpt(lockPath), exp)) unlinkQuietly(lockPath); };
 for (let attempt = 0; attempt < 2; attempt++) {
  let fd = null, held = null, ours = false;
  try { fd = fs.openSync(lockPath, EXCL_WRITE, 0o600); ours = true; held = fs.fstatSync(fd); fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`, 'utf8'); fs.fsyncSync(fd); closeQuietly(fd); fd = null; fsyncDir(parentDir); return () => release(held); }
  catch (err) {
   if (ours) { closeQuietly(fd); if (held) release(held); else unlinkQuietly(lockPath); throw err; }
   if (errCode(err) !== 'EEXIST') throw err; if (attempt > 0) contended(); try { fs.mkdirSync(reclaimDir, { recursive: false, mode: 0o700 }); } catch { contended(); }
   let iFd = null, cleaned = false; const cleanRec = () => { if (!cleaned) { cleaned = true; unlinkQuietly(stalePath); try { fs.rmdirSync(reclaimDir); } catch { /* ignore */ } } };
   try {
    const pre = lstatOpt(lockPath); if (pre === null) { cleanRec(); continue; } if (!isRegFile(pre)) contended();
    try { iFd = fs.openSync(lockPath, O_RDONLY | NOFOLLOW); } catch (oe) { if (errCode(oe) === 'ENOENT') { cleanRec(); continue; } contended(); }
    const fSt = fs.fstatSync(iFd), buf = Buffer.alloc(4096); if (!sameFile(fSt, pre) || badUid(fSt) || fSt.size <= 0 || fSt.size >= buf.length || fs.readSync(iFd, buf, 0, buf.length, 0) !== fSt.size) contended();
    let rec = null; try { rec = parseStrictJson(buf.subarray(0, fSt.size).toString('utf8'), lockPath); } catch { rec = null; }
    if (!isObj(rec) || !isPidDead(rec.pid)) contended(); hooks?.onStaleLockObserved?.({ lockPath, reclaimDir });
    if (!sameFile(lstatOpt(lockPath), fSt) || !sameFile(fs.fstatSync(iFd), fSt)) contended();
    if (IS_WIN) { closeQuietly(iFd); iFd = null; } try { fs.renameSync(lockPath, stalePath); } catch { contended(); }
    closeQuietly(iFd); iFd = null; fs.unlinkSync(stalePath); fs.rmdirSync(reclaimDir); cleaned = true; fsyncDir(parentDir);
   } finally { closeQuietly(iFd); cleanRec(); }
  }
 }
 contended();
}
function commitStageSync(tempDir, loc, wtRoot, preCheck) {
 const resTemp = path.resolve(tempDir), resFinal = path.resolve(loc.finalDir), tempLeaf = checkBasename(path.basename(resTemp)), finalLeaf = checkBasename(path.basename(resFinal)), [tbKey, tb] = findBinding(resTemp);
 if (!tb || tb.parentPath !== loc.parentReal || path.dirname(resFinal) !== loc.parentReal || tb.leafName !== tempLeaf) badDirId(resFinal);
 if (!isDirIno(openPinnedDir(loc.parentReal, loc.parentStat), tb.parentDev, tb.parentIno)) badParentId(resFinal);
 fsyncDir(resTemp); const unlock = acquireShortStageCommitLockSync(resFinal, wtRoot);
 try {
  checkBoundary(resFinal, wtRoot); checkBoundary(resTemp, wtRoot); preCheck?.();
  withPinnedParent(loc.parentReal, tb.parentDev, tb.parentIno, resFinal, ({ parentStat, checkDot, mustSameDir }) => {
   if (!isDirIno(checkPrivDir(openPinnedDir(tempLeaf), resTemp), tb.dirDev, tb.dirIno)) badDirId(resTemp);
   if (lstatOpt(finalLeaf) !== null) { if (!loc.finalStat) badDirId(resFinal); checkPrivDir(fs.lstatSync(finalLeaf), resFinal); const fSt = openPinnedDir(finalLeaf, loc.finalStat); if (fs.readdirSync(finalLeaf).length > 0) fail(`Stage dir "${resFinal}" must be absent or empty.`); checkDot(parentStat); mustSameDir(fs.lstatSync(finalLeaf), fSt); fs.rmdirSync(finalLeaf); }
   checkDot(parentStat); if (!isDirIno(fs.lstatSync(tempLeaf), tb.dirDev, tb.dirIno)) badDirId(resFinal); fs.renameSync(tempLeaf, finalLeaf); const cSt = checkPrivDir(openPinnedDir(finalLeaf), resFinal);
   if (tbKey) BINDINGS.delete(tbKey); BINDINGS.delete(resTemp); BINDINGS.set(resFinal, { parentPath: loc.parentReal, parentDev: parentStat.dev, parentIno: parentStat.ino, leafName: finalLeaf, dirDev: cSt.dev, dirIno: cSt.ino, worktreeRoot: tb.worktreeRoot });
  });
  fsyncDir(loc.parentReal); const sd = rp(loc.finalDir); checkBoundDir(sd, wtRoot); return sd;
 } finally { unlock(); }
}
export async function packAndStageReleaseArtifacts({ realRoot, packageVersion, stageDir: stageDirInput, env, execFileImpl }) {
 const rootReal = rp(realRoot), rawStageDir = stageDirInput ?? env?.RELEASE_STAGE_DIR, loc = prepStageTarget(rawStageDir || pj(rp(os.tmpdir()), `missionspec-release-${crypto.randomUUID()}`), rootReal);
 const preInfo = verifyReleaseTagAndCommit({ realRoot: rootReal, env, expectedTag: `v${packageVersion}`, execFileImpl }); let tmpDir = null, packTempDir = null;
 try {
  tmpDir = mkSiblingTmp(loc.parentReal, `.missionspec-stage-build-${process.pid}-`, rootReal, loc.parentStat); packTempDir = prepareStageDirSync(undefined, rootReal);
  const sanitizedEnv = { ...(env ?? process.env) }; for (const k of STRIP_ENV) delete sanitizedEnv[k];
  const rawPackJson = String(runCmd(execFileImpl, 'npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', packTempDir], rootReal, sanitizedEnv));
  const postInfo = verifyReleaseTagAndCommit({ realRoot: rootReal, env, expectedTag: `v${packageVersion}`, execFileImpl }); if (!sameIdentity(postInfo, preInfo)) fail('Drifted during pack.');
  const parsedPack = parseStrictJson(rawPackJson, 'npm pack --json'), filename = checkTgzName((Array.isArray(parsedPack) ? parsedPack[0] : parsedPack)?.filename, 'filename');
  const { bytes: tarballBytes } = readFileNoFollow(packTempDir, filename), digests = computeArtifactDigests(tarballBytes), checksumFilename = `${filename}.sha256`, { packageJsonSha256: _p, ...manifestId } = postInfo;
  for (const [n, c] of [[filename, tarballBytes], [checksumFilename, formatSha256ChecksumLine(digests.sha256, filename)], [BUNDLE_FILE, readFileNoFollow(rootReal, BUNDLE_REL, QUAL_DIR).bytes], [MANIFEST_FILE, `${JSON.stringify({ schemaVersion: 1, ...manifestId, filename, checksumFilename, digests })}\n`]]) writeStageFileSync(tmpDir, n, c);
  if (verifyStageSync(rootReal, tmpDir, filename, checksumFilename, postInfo.packageName, postInfo.packageVersion, digests, postInfo.qualificationBundleSha256, env).bundleSha256 !== postInfo.qualificationBundleSha256) fail('Qualification bundle drifted.');
  readStageManifestSync(tmpDir, postInfo, rootReal);
  const stageDir = commitStageSync(tmpDir, loc, rootReal, () => { if (readFileNoFollow(rootReal, 'package.json').sha256 !== postInfo.packageJsonSha256 || readFileNoFollow(rootReal, BUNDLE_REL, QUAL_DIR).sha256 !== postInfo.qualificationBundleSha256) fail('Worktree release inputs drifted before stage commit.'); });
  tmpDir = null; const at = (n) => pj(stageDir, n); return { stageDir, filename, checksumFilename, tarballPath: at(filename), checksumPath: at(checksumFilename), qualificationBundlePath: at(BUNDLE_FILE), digests };
 } finally { try { if (packTempDir !== null) cleanStageDirSync(packTempDir); } finally { if (tmpDir !== null) cleanStageDirSync(tmpDir); } }
}
const prepPublishSync = (o, expTag) => { const tag0 = verifyReleaseTagAndCommit({ realRoot: o.realRoot, env: o.env, expectedTag: expTag, execFileImpl: o.execFileImpl }); checkReleaseOpts(o, tag0); return { tag0, ...stageArgs(o) }; };
const resolveRoot = (wtRoot, env) => rp(wtRoot ?? env?.RELEASE_WORKTREE_ROOT?.trim() ?? defaultRoot);
export async function stagePublishNpmPackage(o) {
 const { realRoot, packageVersion, env, digests, fetchImpl, execFileImpl } = o, { tag0, stageDir, filename, checksumFilename } = prepPublishSync(o, packageVersion !== undefined ? `v${packageVersion}` : undefined);
 const checkStage = () => verifyStageSync(realRoot, stageDir, filename, checksumFilename, tag0.packageName, tag0.packageVersion, digests, tag0.qualificationBundleSha256, env); checkStage();
 const registryUrl = `${REG}/${[tag0.packageName, tag0.packageVersion].map(encodeURIComponent).join('/')}`, res = await fetchImpl(registryUrl, { method: 'GET', headers: { Accept: 'application/json' } });
 if (res.status === 404) {
  await withImmutablePublicationSnapshot({ ...o, ...tag0 }, async (snap) => {
   reverifyTagSync(realRoot, env, tag0, execFileImpl, snap.bundleSha256); const pubEnv = { ...(env ?? process.env) }; for (const k of Object.keys(pubEnv)) if (k.toLowerCase().startsWith('npm_config_')) delete pubEnv[k];
   for (const [k, v] of [['registry', REG], ['userconfig', snap.userNpmrcPath], ['globalconfig', snap.globalNpmrcPath]]) pubEnv[`npm_config_${k}`] = pubEnv[`NPM_CONFIG_${k.toUpperCase()}`] = v;
   runCmd(execFileImpl, 'npm', ['stage', 'publish', snap.tarballPath, '--provenance', '--access', 'public', '--registry', REG, `--@msn-control:registry=${REG}`, '--userconfig', snap.userNpmrcPath, '--globalconfig', snap.globalNpmrcPath], snap.snapshotDir, pubEnv);
  });
  return { action: 'staged-publish', registryUrl };
 }
 if (res.status === 200) {
  const bodyText = await res.text(); reverifyTagSync(realRoot, env, tag0, execFileImpl); checkStage(); const meta = parseStrictJson(bodyText, registryUrl);
  if ((meta?.name !== undefined && meta.name !== tag0.packageName) || (meta?.version !== undefined && meta.version !== tag0.packageVersion) || meta?.dist?.shasum !== digests.sha1 || meta?.dist?.integrity !== digests.integrity) fail(`Published npm digest mismatch for ${tag0.packageName}@${tag0.packageVersion}.`);
  return { action: 'verified-existing', registryUrl };
 }
 fail(`Unexpected HTTP ${res.status} from ${registryUrl}.`);
}
const sanitizedGhEnv = (src, ghDir) => copyEnv({ GH_TOKEN: typeof src?.GH_TOKEN === 'string' ? src.GH_TOKEN : (process.env.GH_TOKEN ?? ''), GH_HOST: 'github.com', GH_CONFIG_DIR: ghDir, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, src, GH_ENV_ALLOWLIST);
export function prepareDownloadedStageDirSync(downloadDir, stageDir, worktreeRoot, env = process.env) {
 if (worktreeRoot !== undefined && !nonEmpty(worktreeRoot)) fail('Invalid worktreeRoot.');
 const rootReal = resolveRoot(worktreeRoot, env), src = checkBoundary(downloadDir, rootReal); if (!isRegDir(lstatOpt(src))) fail(`Invalid download directory "${downloadDir}".`);
 const loc = prepStageTarget(stageDir, rootReal); let tmpDir = mkSiblingTmp(loc.parentReal, '.missionspec-dl-stage-', rootReal, loc.parentStat);
 try {
  const entries = fs.readdirSync(src).sort(); for (const n of entries) writeStageFileSync(tmpDir, checkSimpleName(n, 'stage file'), readFileNoFollow(src, n).bytes);
  const m = readStageManifestSync(tmpDir, rootReal), expFiles = new Set([m.filename, m.checksumFilename, BUNDLE_FILE, MANIFEST_FILE]);
  if (entries.length !== expFiles.size || entries.some((n) => !expFiles.has(n))) fail('Unexpected files in downloaded stage directory.');
  for (const [k, v] of [[K_CAND, env?.[K_CAND]], [K_BASE, env?.[K_BASE]]]) if (v !== undefined && m.headCommit !== reqSha(v, k)) fail(`Downloaded stage manifest headCommit != ${k}.`);
  verifyStageSync(rootReal, tmpDir, m.filename, m.checksumFilename, m.packageName, m.packageVersion, m.digests, m.qualificationBundleSha256, env);
  const committed = commitStageSync(tmpDir, loc, rootReal); tmpDir = null; return committed;
 } finally { if (tmpDir !== null) cleanStageDirSync(tmpDir); }
}
export function publishGitHubRelease(o) {
 const { realRoot, expectedTag, env, execFileImpl } = o, { tag0, stageDir, filename, checksumFilename } = prepPublishSync(o, expectedTag), tag = tag0.expectedTag, repo = tag0.githubRepo;
 return withImmutablePublicationSnapshot({ ...o, ...tag0, stageDir, filename, checksumFilename }, (snap) => {
  const ghDir = pj(snap.snapshotDir, 'gh-config'); fs.mkdirSync(ghDir, { recursive: false, mode: 0o700 }); assertPrivateExternalDirSync(ghDir, realRoot);
  const ghEnv = sanitizedGhEnv(env, ghDir), runGh = (args) => runCmd(execFileImpl, 'gh', args, snap.snapshotDir, ghEnv), ghRel = (cmd, ...rest) => runGh(['release', cmd, tag, '--repo', repo, ...rest]);
  const viewAssets = () => String(ghRel('view', '--json', 'assets')), trimSha = (x) => (typeof x?.sha === 'string' ? x.sha.trim() : '');
  const assets = [[filename, snap.tarballPath, snap.tarballSha256], [checksumFilename, snap.checksumPath, snap.checksumSha256], [BUNDLE_FILE, snap.qualificationBundlePath, snap.bundleSha256]];
  const checkRemoteTag = () => {
   const refEp = `repos/${repo}/git/ref/tags/${tag}`, refRec = parseStrictJson(String(runGh(['api', refEp])), refEp);
   if (!isObj(refRec) || (refRec.ref !== undefined && refRec.ref !== `refs/tags/${tag}`) || !isObj(refRec.object)) fail(`Invalid GitHub tag ref for ${repo}@${tag}.`);
   let t = refRec.object.type, sha = trimSha(refRec.object);
   for (let d = 0; d < 4 && t === 'tag'; d++) { if (!SHA_RE.test(sha)) fail(`Invalid tag SHA "${sha}" for ${repo}@${tag}.`); const rec = parseStrictJson(String(runGh(['api', `repos/${repo}/git/tags/${sha}`])), sha); t = rec?.object?.type; sha = trimSha(rec?.object); }
   if (t !== 'commit' || !SHA_RE.test(sha) || sha.toLowerCase() !== tag0.headCommit) fail(`GitHub tag ${repo}@${tag} (${sha || 'unknown'}) != verified HEAD (${tag0.headCommit}).`);
  };
  const assertBound = () => { reverifyTagSync(realRoot, env, tag0, execFileImpl, snap.bundleSha256); checkRemoteTag(); };
  const checkMissing = (rawJson) => {
   const existing = parseStrictJson(rawJson, tag)?.assets ?? [], vDir = prepareStageDirSync(undefined, realRoot);
   try { return assets.filter(([name, , sha]) => { if (!Array.isArray(existing) || !existing.some((e) => isObj(e) && e.name === name)) return true; ghRel('download', '--dir', vDir, '--pattern', name); if (readFileNoFollow(vDir, name).sha256 !== sha) fail(`Mismatched asset "${name}" on ${tag}.`); return false; }); } finally { cleanStageDirSync(vDir); }
  };
  const ensureAll = (op) => { if (checkMissing(viewAssets()).length > 0) fail(`Missing assets on ${tag} after ${op}.`); };
  let rawView = null; checkRemoteTag(); try { rawView = viewAssets(); } catch (err) { if (!/release not found|not found|404/i.test(errMsg(err))) fail(`Failed to query GitHub release ${tag}: ${errMsg(err)}`); }
  if (rawView === null) { assertBound(); ghRel('create', ...assets.map(([, p]) => p), '--verify-tag', '--title', `MissionSpec ${tag}`, '--notes', `MissionSpec ${tag} release.`); ensureAll('create'); return { action: 'created', tag }; }
  const missing = checkMissing(rawView); if (missing.length === 0) { assertBound(); return { action: 'verified-existing', tag }; }
  assertBound(); ghRel('upload', ...missing.map(([, p]) => p)); ensureAll('upload'); return { action: 'updated', tag };
 });
}
export function readStageManifestSync(stageDir, tagInfoOrRoot, maybeRealRoot) {
 const hasInfo = isObj(tagInfoOrRoot), tagInfo = hasInfo ? tagInfoOrRoot : undefined, bad = (s = '') => fail(`Invalid stage manifest${s}.`);
 checkBoundDir(stageDir, hasInfo ? maybeRealRoot : tagInfoOrRoot);
 const raw = readFileNoFollow(stageDir, MANIFEST_FILE).bytes.toString('utf8'); if (raw.includes('"__proto__"')) bad();
 const p = parseStrictJson(raw, MANIFEST_FILE); if (!isObj(p)) bad();
 const keys = Object.keys(p); for (const k of keys) if (!ALLOWED_MANIFEST_KEYS.has(k)) bad(`: unexpected key "${k}"`);
 const d = p.digests; let slug = ''; try { slug = checkGhSlug(p.githubRepo, MANIFEST_FILE); } catch { bad(); }
 if (keys.length !== ALLOWED_MANIFEST_KEYS.size || p.schemaVersion !== 1 || !nonEmpty(p.packageName) || !matches(p.packageVersion, SEMVER_RE) || slug !== p.githubRepo || p.expectedTag !== `v${p.packageVersion}` || !matches(p.headCommit, SHA_RE) || !matches(p.filename, TGZ_RE) || path.posix.basename(p.filename) !== p.filename || p.checksumFilename !== `${p.filename}.sha256` || !isObj(d) || Object.keys(d).length !== 3 || !matches(d.sha256, HEX64_RE) || !matches(d.sha1, SHA_RE) || typeof d.integrity !== 'string' || !d.integrity.startsWith('sha512-') || !matches(p.qualificationBundleSha256, HEX64_RE) || (tagInfo && MANIFEST_ID_KEYS.some((k) => p[k] !== tagInfo[k]))) bad();
 return { ...p, digests: { sha256: d.sha256, sha1: d.sha1, integrity: d.integrity } };
}
export function parseReleaseHelperArgs(argv) {
 if (!Array.isArray(argv)) fail('CLI arguments must be an array.');
 if (argv.length === 0) return { step: undefined };
 if (argv.length === 2 && argv[0] === '--step') { const v = argv[1]; if (!nonEmpty(v) || v.startsWith('-') || !VALID_STEPS.has(v)) fail(`Invalid --step "${String(v)}".`); return { step: v }; }
 fail(argv.includes('--step') ? 'Invalid --step usage.' : `Unknown CLI arguments: ${argv.map(String).join(' ')}`);
}
export async function runReleaseWorkflow(options = {}) {
 const step = options.argv !== undefined ? parseReleaseHelperArgs(options.argv).step : options.step; if (step !== undefined && !VALID_STEPS.has(step)) fail(`Invalid --step "${String(step)}".`);
 const env = options.env ?? process.env; if (options.worktreeRoot === undefined && env.RELEASE_WORKTREE_ROOT !== undefined && !nonEmpty(env.RELEASE_WORKTREE_ROOT)) fail('Invalid RELEASE_WORKTREE_ROOT.');
 const realRoot = resolveRoot(options.worktreeRoot, env), execFileImpl = options.execFileImpl ?? execFileSync, fetchImpl = options.fetchImpl ?? globalThis.fetch;
 const tagInfo = verifyReleaseTagAndCommit({ realRoot, env, expectedTag: undefined, execFileImpl }), stageOpt = options.stageDir ?? env.RELEASE_STAGE_DIR;
 const packed = step === 'stage-npm' || step === 'publish-github' ? (() => { if (!stageOpt) fail(`Missing RELEASE_STAGE_DIR for --step ${step}.`); const sd = prepareStageDirSync(stageOpt, realRoot); return { ...readStageManifestSync(sd, tagInfo, realRoot), stageDir: sd }; })() : await packAndStageReleaseArtifacts({ realRoot, packageVersion: tagInfo.packageVersion, stageDir: stageOpt, env, execFileImpl });
 if (step === 'pack') return { tagInfo, packed };
 try { const ctx = { ...tagInfo, ...packed, realRoot, env, fetchImpl, execFileImpl }; return { tagInfo, packed, npmResult: step !== 'publish-github' ? await stagePublishNpmPackage(ctx) : undefined, githubResult: step !== 'stage-npm' ? publishGitHubRelease(ctx) : undefined }; }
 finally { if (!step && !stageOpt) cleanStageDirSync(packed.stageDir); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 let parsed; try { parsed = parseReleaseHelperArgs(process.argv.slice(2)); } catch (err) { process.stderr.write(`[release-helper] ERROR: ${errMsg(err)}\n`); process.exit(2); }
 runReleaseWorkflow({ step: parsed.step }).catch((err) => { process.stderr.write(`[release-helper] ERROR: ${errMsg(err)}\n`); process.exit(1); });
}
