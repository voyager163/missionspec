import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { canonicalizeJcs, loadAndVerifyQualificationBundle, parseStrictJson, readRegularNonSymlinkWorktreeFile, resolveSafeWorktreePath, sha256Hex, validateAndParseNpmTarballSync, verifyQualificationBundle } from './verify-qualification-bundle.mjs';
const defaultRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUNDLE_FILE = 'v1-qualification-bundle.json';
const BUNDLE_REL = `docs/qualification/${BUNDLE_FILE}`;
const MANIFEST_FILE = 'release-stage-manifest.json';
const MANIFEST_ID_KEYS = ['packageName', 'packageVersion', 'githubRepo', 'expectedTag', 'headCommit', 'qualificationBundleSha256'];
const RELEASE_ID_KEYS = [...MANIFEST_ID_KEYS, 'packageJsonSha256'];
export const CANONICAL_NPM_REGISTRY = 'https://registry.npmjs.org';
export const ALLOWED_MANIFEST_KEYS = new Set(['schemaVersion', ...MANIFEST_ID_KEYS, 'filename', 'checksumFilename', 'digests']);
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const TGZ_RE = /^[a-z0-9._-]+\.tgz$/i;
const NAME_RE = /^[a-zA-Z0-9._-]+$/;
const GITHUB_SLUG_PART_RE = /^[A-Za-z0-9_.-]+$/;
const GH_REPO_CAPTURE = '([A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+?)(?:\\.git)?';
const PKG_GITHUB_HTTPS_RE = new RegExp(`^(?:git\\+)?https:\\/\\/github\\.com\\/${GH_REPO_CAPTURE}\\/?$`);
const ORIGIN_GITHUB_HTTPS_RE = new RegExp(`^https:\\/\\/github\\.com\\/${GH_REPO_CAPTURE}\\/?$`);
const GITHUB_SSH_RE = new RegExp(`^git@github\\.com:${GH_REPO_CAPTURE}$`);
const GH_ENV_ALLOWLIST = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'COMSPEC', 'WINDIR'];
const VALID_STEPS = new Set(['pack', 'stage-npm', 'publish-github']);
const STRIP_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'NPM_CONFIG_TOKEN', 'npm_config__authToken', 'npm_config__auth'];
export const RELEASE_GIT_ENV_ALLOWLIST = [...GH_ENV_ALLOWLIST, 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SSH_AUTH_SOCK'];
function fail(message) { throw new Error(message); }
function realPath(targetPath) { return fs.realpathSync.native(targetPath); }
const errMsg = (err) => (err instanceof Error ? err.message : String(err));
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const DIR_FLAGS = fs.constants.O_RDONLY | NOFOLLOW | (fs.constants.O_DIRECTORY ?? 0);
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const matchesRegex = (v, re) => typeof v === 'string' && re.test(v);
const isSameRegularFileStat = (a, b) => Boolean(a && b && !a.isSymbolicLink() && a.isFile() && !b.isSymbolicLink() && b.isFile() && a.dev === b.dev && a.ino === b.ino);
const getErrorCode = (err) => (err && typeof err === 'object' && 'code' in err ? err.code : '');
const closeQuietly = (fd) => { if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } } };
const unlinkQuietly = (filePath) => { try { fs.unlinkSync(filePath); } catch { /* ignore */ } };
const hasSameReleaseIdentity = (a, b) => RELEASE_ID_KEYS.every((k) => a[k] === b[k]);
function copyAllowlistedEnv(target, sourceEnv, allowlist) {
  for (const k of allowlist) { const v = sourceEnv?.[k] ?? process.env[k]; if (typeof v === 'string') target[k] = v; }
  return target;
}
function lstatIfExistsSync(targetPath) {
  try { return fs.lstatSync(targetPath); } catch (err) {
    if (getErrorCode(err) === 'ENOENT') return null;
    throw err;
  }
}
function fsyncDirectorySync(dirPath) {
  if (process.platform === 'win32') return;
  let fd = null;
  try { fd = fs.openSync(dirPath, DIR_FLAGS); fs.fsyncSync(fd); }
  catch (err) { const c = getErrorCode(err); if (c !== 'EINVAL' && c !== 'EBADF' && c !== 'ENOTSUP') throw err; }
  finally { closeQuietly(fd); }
}
export function createSanitizedReleaseGitEnv(sourceEnv = process.env) {
  return copyAllowlistedEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' }, sourceEnv, RELEASE_GIT_ENV_ALLOWLIST);
}
const runCommand = (execFileImpl, bin, args, cwd, env) => execFileImpl(bin, args, { cwd, encoding: 'utf8', shell: false, ...(env ? { env } : {}) });
function runCommandBuffer(execFileImpl, bin, args, cwd, env) {
  const out = execFileImpl(bin, args, { cwd, shell: false, ...(env ? { env } : {}) });
  return Buffer.isBuffer(out) ? out : out instanceof Uint8Array ? Buffer.from(out) : typeof out === 'string' ? Buffer.from(out, 'utf8') : fail(`Unexpected output from ${bin}.`);
}
const gitText = (execFileImpl, repoRoot, args, gitEnv = createSanitizedReleaseGitEnv()) => String(runCommand(execFileImpl, 'git', args, repoRoot, gitEnv)).trim();
export const gitShowSha256 = (execFileImpl, repoRoot, args, gitEnv = createSanitizedReleaseGitEnv()) => sha256Hex(runCommandBuffer(execFileImpl, 'git', args, repoRoot, gitEnv));
export const readRegularFileBytesNoFollowSync = (root, relPosix, allowedPrefix) => readRegularNonSymlinkWorktreeFile(root, relPosix, allowedPrefix);
function isStrictlyOutsideRoot(rootPath, candidatePath) {
  const rel = path.relative(rootPath, candidatePath);
  return Boolean(rel) && (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}
export function assertExternalStagePathBoundarySync(candidatePath, worktreeRoot) {
  if (!isNonEmptyString(candidatePath)) fail('Stage directory path must be a non-empty string.');
  const resolved = path.resolve(candidatePath), parsed = path.parse(resolved), segs = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cur = parsed.root;
  for (let i = 0; i < segs.length; i++) {
    cur = path.join(cur, segs[i]);
    const st = i === segs.length - 1 ? lstatIfExistsSync(cur) : fs.lstatSync(cur);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) fail(`${st.isSymbolicLink() ? 'Symlink not permitted' : 'Non-directory'} in stage path "${candidatePath}".`);
  }
  const parentDir = path.dirname(resolved), parentSt = fs.lstatSync(parentDir);
  if (parentSt.isSymbolicLink() || !parentSt.isDirectory()) fail(`Invalid stage parent "${parentDir}".`);
  const target = path.join(realPath(parentDir), path.basename(resolved));
  if (worktreeRoot) {
    const wt = realPath(worktreeRoot);
    if (!isStrictlyOutsideRoot(wt, resolved) || !isStrictlyOutsideRoot(wt, target)) fail(`Stage dir "${candidatePath}" is inside worktree.`);
  }
  return target;
}
export function assertPrivateExternalDirSync(dir, worktreeRoot) {
  assertExternalStagePathBoundarySync(dir, worktreeRoot);
  const st = fs.lstatSync(dir);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) fail(`Untrusted owner on "${dir}".`);
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) fail(`Stage dir "${dir}" must be 0o700.`);
  if (worktreeRoot && !isStrictlyOutsideRoot(realPath(worktreeRoot), realPath(dir))) fail(`Stage dir "${dir}" is inside worktree.`);
  return st;
}
function prepareStageDirSync(dirIn, worktreeRoot) {
  if (!dirIn) return createPrivateSiblingTempDirSync(assertExternalStagePathBoundarySync(realPath(os.tmpdir()), worktreeRoot), 'missionspec-release-', worktreeRoot);
  const target = assertExternalStagePathBoundarySync(path.resolve(dirIn), worktreeRoot);
  assertPrivateExternalDirSync(target, worktreeRoot);
  return realPath(target);
}
function writeStageFileSync(stageDir, filename, content, expectedSha256) {
  if (!NAME_RE.test(filename) || filename === '.' || filename === '..') fail(`Bad filename "${filename}".`);
  assertPrivateExternalDirSync(stageDir);
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'), expected = expectedSha256 ?? sha256Hex(bytes), filePath = path.join(stageDir, filename);
  const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o444);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); if (process.platform !== 'win32') fs.fchmodSync(fd, 0o444); } finally { closeQuietly(fd); }
  const { bytes: verifiedBytes, sha256 } = readRegularFileBytesNoFollowSync(stageDir, filename);
  if (sha256 !== expected) fail(`Digest mismatch on "${filePath}".`);
  return { path: filePath, bytes: verifiedBytes, sha256: expected };
}
export function cleanStageDirSync(dir) {
  const dirStat = lstatIfExistsSync(dir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name), st = fs.lstatSync(p);
    if (st.isSymbolicLink()) { fs.unlinkSync(p); continue; }
    if (st.isDirectory()) { cleanStageDirSync(p); continue; }
    try { fs.unlinkSync(p); } catch (err) {
      const c = getErrorCode(err);
      if (process.platform === 'win32' && (c === 'EPERM' || c === 'EACCES') && st.isFile() && st.nlink === 1) {
        const fd = fs.openSync(p, fs.constants.O_RDWR | NOFOLLOW);
        try { fs.fchmodSync(fd, 0o600); } finally { closeQuietly(fd); }
        fs.unlinkSync(p);
      } else throw err;
    }
  }
  fs.rmdirSync(dir);
}
export const computeArtifactDigests = (buf) => ({
  sha256: sha256Hex(buf), sha1: crypto.createHash('sha1').update(buf).digest('hex'),
  integrity: `sha512-${crypto.createHash('sha512').update(buf).digest('base64')}`,
});
export function formatSha256ChecksumLine(sha256, filename) {
  if (!TGZ_RE.test(filename) || path.posix.basename(filename) !== filename) fail(`Invalid tarball "${filename}".`);
  return `${sha256}  ${filename}\n`;
}
export function normalizeRegistryUrl(rawUrl, sourceName = 'registry') {
  const bad = () => fail(`Invalid or non-canonical npm registry configured in ${sourceName}.`);
  if (!isNonEmptyString(rawUrl)) bad();
  let u;
  try { u = new URL(rawUrl.trim()); } catch { bad(); }
  if (u.protocol !== 'https:' || u.hostname !== 'registry.npmjs.org' || u.port || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) bad();
  return CANONICAL_NPM_REGISTRY;
}
export function assertCanonicalNpmRegistryUrl(rawUrl, sourceName) { normalizeRegistryUrl(rawUrl, sourceName); }
function checkNpmRegistryConfig(realRoot, pkg, env) {
  if (pkg.publishConfig !== undefined) {
    if (!isPlainObject(pkg.publishConfig)) fail('Invalid publishConfig.');
    for (const [key, val] of Object.entries(pkg.publishConfig)) {
      if (key === 'registry' || key.endsWith(':registry')) normalizeRegistryUrl(val, `publishConfig.${key}`);
      else if (key === 'access') { if (val !== 'public') fail('Invalid publishConfig.access.'); }
      else if (key === 'tag') { if (!isNonEmptyString(val)) fail('Invalid publishConfig.tag.'); }
      else fail(`Unsupported publishConfig key "${key}".`);
    }
  }
  const npmrcStat = lstatIfExistsSync(resolveSafeWorktreePath(realPath(realRoot), '.npmrc'));
  if (npmrcStat !== null) {
    if (npmrcStat.isSymbolicLink() || !npmrcStat.isFile()) fail('Invalid .npmrc in worktree.');
    const lines = readRegularNonSymlinkWorktreeFile(realRoot, '.npmrc').bytes.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t && !t.startsWith('#') && !t.startsWith(';') && (/registry/i.test(t) || t.startsWith('//') || /\/\/[^/]+:/.test(t) || /(?:^|:|_)(?:auth|token|password)/i.test(t)) && !/^(?:@msn-control:)?registry=https:\/\/registry\.npmjs\.org\/?$/.test(t)) {
        fail(`Disallowed registry or auth setting in .npmrc at line ${i + 1}.`);
      }
    }
  }
  for (const [k, v] of Object.entries(env ?? {})) {
    if (/^npm_config_(?:.*_)?registry$/i.test(k) && isNonEmptyString(v)) normalizeRegistryUrl(v, `env.${k}`);
  }
}
function validateGitHubRepoSlug(slug, label) {
  if (!isNonEmptyString(slug)) fail(`Invalid GitHub repository slug in ${label}.`);
  const parts = slug.split('/'), [owner, repo] = parts;
  if (parts.length !== 2 || !owner || !repo || owner === '.' || owner === '..' || repo === '.' || repo === '..' || repo.toLowerCase().endsWith('.git') || !GITHUB_SLUG_PART_RE.test(owner) || !GITHUB_SLUG_PART_RE.test(repo)) {
    fail(`Invalid GitHub repository slug "${slug}" in ${label}.`);
  }
  return `${owner}/${repo}`;
}
export function parseCanonicalGitHubRepoSlug(pkg, env) {
  if (!isPlainObject(pkg)) fail('Invalid package.json repository.');
  const raw = typeof pkg.repository === 'string' ? pkg.repository.trim() : isPlainObject(pkg.repository) && typeof pkg.repository.url === 'string' ? pkg.repository.url.trim() : '';
  if (!raw) fail('Missing package.json repository URL.');
  const m = PKG_GITHUB_HTTPS_RE.exec(raw) ?? GITHUB_SSH_RE.exec(raw);
  if (!m) fail('Invalid package.json repository URL: expected github.com.');
  const repo = validateGitHubRepoSlug(m[1], 'package.json repository'), gr = env?.GITHUB_REPOSITORY;
  if (gr !== undefined) {
    if (typeof gr !== 'string' || (gr.length > 0 && !gr.trim())) fail('Invalid GITHUB_REPOSITORY.');
    if (gr.trim() && validateGitHubRepoSlug(gr.trim(), 'env.GITHUB_REPOSITORY').toLowerCase() !== repo.toLowerCase()) fail(`GITHUB_REPOSITORY != ${repo}.`);
  }
  return repo;
}
function parseGitHubOriginUrlSlug(url) {
  const m = isNonEmptyString(url) ? ORIGIN_GITHUB_HTTPS_RE.exec(url.trim()) ?? GITHUB_SSH_RE.exec(url.trim()) : null;
  if (!m) fail('Origin remote URL is not a canonical github.com repository URL.');
  return validateGitHubRepoSlug(m[1], 'origin remote URL');
}
function readCheckoutPackageJsonSync(rootReal) {
  const { bytes, sha256 } = readRegularFileBytesNoFollowSync(rootReal, 'package.json');
  const pkg = parseStrictJson(bytes.toString('utf8'), 'package.json');
  if (!isPlainObject(pkg) || !isNonEmptyString(pkg.name) || !matchesRegex(pkg.version, SEMVER_RE)) fail('Invalid package.json.');
  return { pkg, sha256 };
}
function parseRequiredCommitSha(val, name) {
  const sha = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (!SHA_RE.test(sha)) fail(`Invalid ${name}: expected 40-hex commit SHA.`);
  return sha;
}
export function verifyReleaseTagAndCommit({ realRoot, env, expectedTag: expectedTagInput, execFileImpl }) {
  const rootReal = realPath(realRoot), gitEnv = createSanitizedReleaseGitEnv(env), git = (...a) => gitText(execFileImpl, rootReal, a, gitEnv);
  const gitDirPath = resolveSafeWorktreePath(rootReal, '.git'), gitDirSt = lstatIfExistsSync(gitDirPath);
  if (!gitDirSt || gitDirSt.isSymbolicLink() || !gitDirSt.isDirectory() || lstatIfExistsSync(path.join(gitDirPath, 'commondir')) !== null) {
    fail(`Git worktree boundary mismatch for "${rootReal}".`);
  }
  const gitDirReal = realPath(gitDirPath);
  for (const [flag, exp] of [['--show-toplevel', rootReal], ['--git-dir', gitDirReal], ['--git-common-dir', gitDirReal]]) {
    const out = git('rev-parse', flag);
    if (!out || realPath(path.resolve(rootReal, out)) !== exp) fail(`Git worktree boundary mismatch for "${rootReal}".`);
  }
  const { pkg, sha256: packageJsonSha256 } = readCheckoutPackageJsonSync(rootReal), githubRepo = parseCanonicalGitHubRepoSlug(pkg, env);
  checkNpmRegistryConfig(rootReal, pkg, env);
  const { sha256: qualificationBundleSha256 } = readRegularFileBytesNoFollowSync(rootReal, BUNDLE_REL, 'docs/qualification');
  const expectedTag = `v${pkg.version}`, refTag = env?.GITHUB_REF_TYPE === 'tag' ? (env.GITHUB_REF_NAME ?? '').trim() : '';
  const inputTag = typeof env?.INPUT_RELEASE_TAG === 'string' ? env.INPUT_RELEASE_TAG.trim() : '';
  const explicitTag = expectedTagInput !== undefined ? String(expectedTagInput).trim() : undefined;
  const checkTag = (t, label) => { if (!TAG_RE.test(t) || t !== expectedTag) fail(`${label} (${t}) != (${expectedTag}).`); };
  if (explicitTag !== undefined) checkTag(explicitTag, 'Explicit expectedTag');
  if (env?.GITHUB_REF_TYPE === 'tag') checkTag(refTag, 'Release tag');
  if (inputTag) checkTag(inputTag, 'Release tag');
  if (explicitTag === undefined && env?.GITHUB_REF_TYPE !== 'tag' && !inputTag) fail(`Missing release tag (${expectedTag}).`);
  runCommand(execFileImpl, 'git', ['show-ref', '--verify', '--quiet', `refs/tags/${expectedTag}`], rootReal, gitEnv);
  const peeledCommit = git('rev-parse', `refs/tags/${expectedTag}^{commit}`).toLowerCase(), headCommit = git('rev-parse', 'HEAD').toLowerCase();
  if (!SHA_RE.test(peeledCommit) || peeledCommit !== headCommit) fail(`Tag ${expectedTag} (${peeledCommit}) != HEAD (${headCommit}).`);
  const mismatchMsg = (key) => `Release commit (${headCommit}) != ${key}: develop has advanced past ${expectedTag}, causing npm provenance mismatch.`;
  if (env?.CANDIDATE_COMMIT_SHA !== undefined && headCommit !== parseRequiredCommitSha(env.CANDIDATE_COMMIT_SHA, 'CANDIDATE_COMMIT_SHA')) fail(mismatchMsg('CANDIDATE_COMMIT_SHA'));
  if (env?.GITHUB_SHA !== undefined && env.GITHUB_SHA !== '' && headCommit !== parseRequiredCommitSha(env.GITHUB_SHA, 'GITHUB_SHA')) fail(mismatchMsg('GITHUB_SHA'));
  if (env?.TRUSTED_PROTECTED_BASE_SHA !== undefined && peeledCommit !== parseRequiredCommitSha(env.TRUSTED_PROTECTED_BASE_SHA, 'TRUSTED_PROTECTED_BASE_SHA')) fail(mismatchMsg('TRUSTED_PROTECTED_BASE_SHA'));
  for (const [rel, sha] of [['package.json', packageJsonSha256], [BUNDLE_REL, qualificationBundleSha256]]) {
    if (gitShowSha256(execFileImpl, rootReal, ['show', `refs/tags/${expectedTag}:${rel}`], gitEnv) !== sha) fail(`${rel} != refs/tags/${expectedTag}.`);
  }
  const allUrls = [git('remote', 'get-url', 'origin'), ...git('remote', 'get-url', '--all', 'origin').split(/\r?\n/)].map((l) => l.trim()).filter(Boolean);
  if (allUrls.length < 2 || allUrls.some((u) => parseGitHubOriginUrlSlug(u).toLowerCase() !== githubRepo.toLowerCase())) fail(`Origin remote URL mismatch for "${githubRepo}".`);
  const lsLines = git('ls-remote', '--exit-code', 'origin', `refs/tags/${expectedTag}`, `refs/tags/${expectedTag}^{}`).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const remoteCommit = ((lsLines.find((l) => l.endsWith(`refs/tags/${expectedTag}^{}`)) ?? lsLines[0] ?? '').split(/\s+/)[0] ?? '').toLowerCase();
  if (!SHA_RE.test(remoteCommit) || remoteCommit !== peeledCommit) fail(`Origin refs/tags/${expectedTag} (${remoteCommit}) != ${peeledCommit}.`);
  return { packageName: pkg.name, packageVersion: pkg.version, githubRepo, expectedTag, headCommit, packageJsonSha256, qualificationBundleSha256 };
}
function resolveStageArtifactArgs(options) {
  const stageDir = options.stageDir ?? path.dirname(options.tarballPath), filename = options.filename ?? path.basename(options.tarballPath);
  return { stageDir, filename, checksumFilename: options.checksumFilename ?? `${filename}.sha256` };
}
function assertMatchingReleaseOptions(options, tagInfo) {
  for (const k of ['packageName', 'packageVersion', 'githubRepo']) {
    if (options[k] !== undefined && options[k] !== tagInfo[k]) fail(`Explicit ${k} (${options[k]}) != (${tagInfo[k]}).`);
  }
  if (options.qualificationBundleSha256 !== undefined && options.qualificationBundleSha256 !== tagInfo.qualificationBundleSha256) fail('Qualification bundle digest mismatch against release tag.');
}
export function extractTarballPackageManifestSync(tarballBytes) {
  return validateAndParseNpmTarballSync(tarballBytes).manifest;
}
function verifyStagedArtifactsSync(realRoot, stageDir, filename, checksumFilename, pkgName, pkgVer, expectedDigests, bundleSha, env) {
  const rootReal = realPath(realRoot);
  assertPrivateExternalDirSync(stageDir, rootReal);
  if (!isNonEmptyString(pkgName) || !matchesRegex(pkgVer, SEMVER_RE)) fail('Invalid package identity.');
  if (!TGZ_RE.test(filename) || path.posix.basename(filename) !== filename || checksumFilename !== `${filename}.sha256`) fail(`Invalid artifact "${filename}".`);
  const { bytes: tarballBytes } = readRegularFileBytesNoFollowSync(stageDir, filename), actual = computeArtifactDigests(tarballBytes);
  if (actual.sha256 !== expectedDigests.sha256 || actual.sha1 !== expectedDigests.sha1 || actual.integrity !== expectedDigests.integrity) fail('Staged tarball digest mismatch.');
  const { bytes: checksumBytes, sha256: checksumSha256 } = readRegularFileBytesNoFollowSync(stageDir, checksumFilename);
  if (checksumBytes.toString('utf8') !== formatSha256ChecksumLine(expectedDigests.sha256, filename)) fail('Staged checksum mismatch.');
  const { bytes: stagedBundleBytes, sha256: stagedSha } = readRegularFileBytesNoFollowSync(stageDir, BUNDLE_FILE);
  const { bundleBytes: wtBytes, bundle: wtBundle } = loadAndVerifyQualificationBundle(rootReal, BUNDLE_REL);
  if (stagedSha !== sha256Hex(wtBytes) || (bundleSha !== undefined && (!matchesRegex(bundleSha, HEX64_RE) || stagedSha !== bundleSha.toLowerCase()))) fail('Staged qualification bundle digest mismatch.');
  const stagedBundle = parseStrictJson(stagedBundleBytes.toString('utf8'), BUNDLE_FILE);
  if (!verifyQualificationBundle(stagedBundle, { requireProductionAttestation: true }).valid || [stagedBundle, wtBundle].some((b) => b.packageName !== pkgName || b.packageVersion !== pkgVer || b.packageTarballSha256 !== expectedDigests.sha256)) {
    fail(`Qualification bundle mismatch for ${pkgName}@${pkgVer}.`);
  }
  const { pkg: checkoutPkg } = readCheckoutPackageJsonSync(rootReal), tarballPkg = extractTarballPackageManifestSync(tarballBytes);
  checkNpmRegistryConfig(rootReal, checkoutPkg, env);
  checkNpmRegistryConfig(rootReal, tarballPkg, env);
  const sameJcs = (k) => canonicalizeJcs(tarballPkg[k] ?? null) === canonicalizeJcs(checkoutPkg[k] ?? null);
  if (tarballPkg.name !== pkgName || tarballPkg.name !== checkoutPkg.name || tarballPkg.version !== pkgVer || tarballPkg.version !== checkoutPkg.version || Boolean(tarballPkg.private) !== false || Boolean(checkoutPkg.private) !== false || !['publishConfig', 'repository', 'bin'].every(sameJcs)) {
    fail(`Tarball package/package.json mismatch for ${pkgName}@${pkgVer}.`);
  }
  return { tarballBytes, checksumBytes, bundleBytes: stagedBundleBytes, tarballSha256: actual.sha256, checksumSha256, bundleSha256: stagedSha };
}
export function withImmutablePublicationSnapshot(options, callback) {
  const rootReal = realPath(options.realRoot), { pkg: wtPkg } = readCheckoutPackageJsonSync(rootReal);
  assertMatchingReleaseOptions(options, { packageName: wtPkg.name, packageVersion: wtPkg.version, githubRepo: options.githubRepo, qualificationBundleSha256: options.qualificationBundleSha256 });
  const { stageDir, filename, checksumFilename } = resolveStageArtifactArgs(options);
  const v = verifyStagedArtifactsSync(rootReal, stageDir, filename, checksumFilename, wtPkg.name, wtPkg.version, options.digests, options.qualificationBundleSha256, options.env);
  const snapshotDir = prepareStageDirSync(undefined, rootReal);
  let isAsync = false;
  try {
    const put = (name, content, sha) => writeStageFileSync(snapshotDir, name, content, sha).path;
    const userNpmrcPath = put('user.npmrc', `registry=${CANONICAL_NPM_REGISTRY}/\n@msn-control:registry=${CANONICAL_NPM_REGISTRY}/\n`), globalNpmrcPath = put('global.npmrc', '# empty\n');
    const res = callback({
      snapshotDir, tarballPath: put(filename, v.tarballBytes, v.tarballSha256), checksumPath: put(checksumFilename, v.checksumBytes, v.checksumSha256),
      qualificationBundlePath: put(BUNDLE_FILE, v.bundleBytes, v.bundleSha256), userNpmrcPath, globalNpmrcPath,
      tarballSha256: v.tarballSha256, checksumSha256: v.checksumSha256, bundleSha256: v.bundleSha256, digests: options.digests,
    });
    if (res && typeof res.then === 'function') { isAsync = true; return res.finally(() => cleanStageDirSync(snapshotDir)); }
    return res;
  } finally { if (!isAsync) cleanStageDirSync(snapshotDir); }
}
function isProcessDeadSync(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; } catch (err) { return getErrorCode(err) === 'ESRCH'; }
}
function assertAbsentOrEmptyStageDirSync(stageDir, worktreeRoot) {
  assertExternalStagePathBoundarySync(stageDir, worktreeRoot);
  if (lstatIfExistsSync(stageDir) === null) return false;
  assertPrivateExternalDirSync(stageDir, worktreeRoot);
  if (fs.readdirSync(stageDir).length > 0) fail(`Stage dir "${stageDir}" must be absent or empty.`);
  return true;
}
function createPrivateSiblingTempDirSync(parentReal, prefix, worktreeRoot) {
  const dir = fs.mkdtempSync(path.join(parentReal, prefix));
  if (process.platform !== 'win32') { const fd = fs.openSync(dir, DIR_FLAGS); try { fs.fchmodSync(fd, 0o700); } finally { closeQuietly(fd); } }
  assertPrivateExternalDirSync(dir, worktreeRoot);
  return dir;
}
function prepareTargetStageLocationSync(targetDirInput, worktreeRoot) {
  const resolvedFinalStageDir = assertExternalStagePathBoundarySync(targetDirInput, worktreeRoot), parentReal = realPath(path.dirname(resolvedFinalStageDir));
  assertExternalStagePathBoundarySync(parentReal, worktreeRoot);
  assertAbsentOrEmptyStageDirSync(resolvedFinalStageDir, worktreeRoot);
  return { resolvedFinalStageDir, parentReal };
}
export function acquireShortStageCommitLockSync(stageDir, worktreeRoot, hooks) {
  const resolvedStageDir = assertExternalStagePathBoundarySync(stageDir, worktreeRoot), parentDir = path.dirname(resolvedStageDir);
  const lockPath = `${resolvedStageDir}.lock`, reclaimDir = `${lockPath}.reclaim`, staleLockPath = path.join(reclaimDir, 'stale.lock');
  const exclFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW;
  const contended = () => fail(`Concurrent release staging lock is already held at "${lockPath}".`);
  const releaseMatchingLock = (expectedStat) => { if (isSameRegularFileStat(lstatIfExistsSync(lockPath), expectedStat)) unlinkQuietly(lockPath); };
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd = null, held = null, createdByUs = false;
    try {
      fd = fs.openSync(lockPath, exclFlags, 0o600); createdByUs = true; held = fs.fstatSync(fd);
      fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`, 'utf8');
      fs.fsyncSync(fd); closeQuietly(fd); fd = null; fsyncDirectorySync(parentDir);
      return () => releaseMatchingLock(held);
    } catch (err) {
      if (createdByUs) { closeQuietly(fd); if (held) releaseMatchingLock(held); else unlinkQuietly(lockPath); throw err; }
      if (getErrorCode(err) !== 'EEXIST') throw err;
      if (attempt > 0) contended();
      try { fs.mkdirSync(reclaimDir, { recursive: false, mode: 0o700 }); } catch { contended(); }
      let inspectFd = null, reclaimCleaned = false;
      const cleanupReclaimDir = () => { if (reclaimCleaned) return; reclaimCleaned = true; unlinkQuietly(staleLockPath); try { fs.rmdirSync(reclaimDir); } catch { /* ignore */ } };
      try {
        const preStat = lstatIfExistsSync(lockPath);
        if (preStat === null) { cleanupReclaimDir(); continue; }
        if (preStat.isSymbolicLink() || !preStat.isFile()) contended();
        try { inspectFd = fs.openSync(lockPath, fs.constants.O_RDONLY | NOFOLLOW); } catch (openErr) {
          if (getErrorCode(openErr) === 'ENOENT') { cleanupReclaimDir(); continue; }
          contended();
        }
        const fdStat = fs.fstatSync(inspectFd);
        if (!isSameRegularFileStat(fdStat, preStat) || (typeof process.getuid === 'function' && fdStat.uid !== process.getuid())) contended();
        const readBuf = Buffer.alloc(4096);
        if (fdStat.size <= 0 || fdStat.size >= readBuf.length || fs.readSync(inspectFd, readBuf, 0, readBuf.length, 0) !== fdStat.size) contended();
        let rec = null;
        try { rec = parseStrictJson(readBuf.subarray(0, fdStat.size).toString('utf8'), lockPath); } catch { rec = null; }
        if (!isPlainObject(rec) || !isProcessDeadSync(rec.pid)) contended();
        hooks?.onStaleLockObserved?.({ lockPath, reclaimDir });
        if (!isSameRegularFileStat(lstatIfExistsSync(lockPath), fdStat) || !isSameRegularFileStat(fs.fstatSync(inspectFd), fdStat)) contended();
        if (process.platform === 'win32') { closeQuietly(inspectFd); inspectFd = null; }
        try { fs.renameSync(lockPath, staleLockPath); } catch { contended(); }
        closeQuietly(inspectFd); inspectFd = null;
        fs.unlinkSync(staleLockPath); fs.rmdirSync(reclaimDir); reclaimCleaned = true; fsyncDirectorySync(parentDir);
      } finally { closeQuietly(inspectFd); cleanupReclaimDir(); }
    }
  }
  contended();
}
function commitStageDirAtomicallySync(tempDir, finalDir, parentReal, worktreeRoot, preCheck) {
  const release = acquireShortStageCommitLockSync(finalDir, worktreeRoot);
  try { const empty = assertAbsentOrEmptyStageDirSync(finalDir, worktreeRoot); preCheck?.(); if (empty) fs.rmdirSync(finalDir); fs.renameSync(tempDir, finalDir); fsyncDirectorySync(parentReal); }
  finally { release(); }
}
export async function packAndStageReleaseArtifacts({ realRoot, packageVersion, stageDir: stageDirInput, env, execFileImpl }) {
  const rootReal = realPath(realRoot), rawStageDir = stageDirInput ?? env?.RELEASE_STAGE_DIR;
  const { resolvedFinalStageDir: finalDir, parentReal } = prepareTargetStageLocationSync(rawStageDir || path.join(realPath(os.tmpdir()), `missionspec-release-${crypto.randomUUID()}`), rootReal);
  const preInfo = verifyReleaseTagAndCommit({ realRoot: rootReal, env, expectedTag: `v${packageVersion}`, execFileImpl });
  let tmpDir = null, packTempDir = null;
  try {
    tmpDir = createPrivateSiblingTempDirSync(parentReal, `.missionspec-stage-build-${process.pid}-`, rootReal);
    packTempDir = prepareStageDirSync(undefined, rootReal);
    const sanitizedEnv = { ...(env ?? process.env) };
    for (const k of STRIP_ENV) delete sanitizedEnv[k];
    const rawPackJson = String(runCommand(execFileImpl, 'npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', packTempDir], rootReal, sanitizedEnv));
    const postInfo = verifyReleaseTagAndCommit({ realRoot: rootReal, env, expectedTag: `v${packageVersion}`, execFileImpl });
    if (!hasSameReleaseIdentity(postInfo, preInfo)) fail('Drifted during pack.');
    const parsedPack = parseStrictJson(rawPackJson, 'npm pack --json'), filename = (Array.isArray(parsedPack) ? parsedPack[0] : parsedPack)?.filename;
    if (!matchesRegex(filename, TGZ_RE) || path.posix.basename(filename) !== filename) fail(`Invalid filename: "${String(filename)}".`);
    const { bytes: tarballBytes } = readRegularFileBytesNoFollowSync(packTempDir, filename), digests = computeArtifactDigests(tarballBytes), checksumFilename = `${filename}.sha256`;
    writeStageFileSync(tmpDir, filename, tarballBytes);
    writeStageFileSync(tmpDir, checksumFilename, formatSha256ChecksumLine(digests.sha256, filename));
    writeStageFileSync(tmpDir, BUNDLE_FILE, readRegularFileBytesNoFollowSync(rootReal, BUNDLE_REL, 'docs/qualification').bytes);
    const { packageJsonSha256: _pkgSha, ...manifestIdentity } = postInfo;
    writeStageFileSync(tmpDir, MANIFEST_FILE, `${JSON.stringify({ schemaVersion: 1, ...manifestIdentity, filename, checksumFilename, digests })}\n`);
    const verified = verifyStagedArtifactsSync(rootReal, tmpDir, filename, checksumFilename, postInfo.packageName, postInfo.packageVersion, digests, postInfo.qualificationBundleSha256, env);
    if (verified.bundleSha256 !== postInfo.qualificationBundleSha256) fail('Qualification bundle drifted.');
    readStageManifestSync(tmpDir, postInfo, rootReal);
    fsyncDirectorySync(tmpDir);
    commitStageDirAtomicallySync(tmpDir, finalDir, parentReal, rootReal, () => {
      if (readRegularFileBytesNoFollowSync(rootReal, 'package.json').sha256 !== postInfo.packageJsonSha256 || readRegularFileBytesNoFollowSync(rootReal, BUNDLE_REL, 'docs/qualification').sha256 !== postInfo.qualificationBundleSha256) {
        fail('Worktree release inputs drifted before stage commit.');
      }
    });
    tmpDir = null;
    const stageDir = realPath(finalDir);
    assertPrivateExternalDirSync(stageDir, rootReal);
    return { stageDir, filename, checksumFilename, tarballPath: path.join(stageDir, filename), checksumPath: path.join(stageDir, checksumFilename), qualificationBundlePath: path.join(stageDir, BUNDLE_FILE), digests };
  } finally {
    if (packTempDir !== null) cleanStageDirSync(packTempDir);
    if (tmpDir !== null) cleanStageDirSync(tmpDir);
  }
}
export async function stagePublishNpmPackage(options) {
  const { realRoot, packageVersion, env, digests, fetchImpl, execFileImpl } = options;
  const tag0 = verifyReleaseTagAndCommit({ realRoot, env, expectedTag: packageVersion !== undefined ? `v${packageVersion}` : undefined, execFileImpl });
  assertMatchingReleaseOptions(options, tag0);
  const { stageDir, filename, checksumFilename } = resolveStageArtifactArgs(options);
  const verifyStage = () => verifyStagedArtifactsSync(realRoot, stageDir, filename, checksumFilename, tag0.packageName, tag0.packageVersion, digests, tag0.qualificationBundleSha256, env);
  verifyStage();
  const assertUnchangedPostWaitReleaseIdentity = () => {
    const cur = verifyReleaseTagAndCommit({ realRoot, env, expectedTag: tag0.expectedTag, execFileImpl });
    if (!hasSameReleaseIdentity(cur, tag0)) fail('Bundle or release tag drifted before npm stage publish.');
    return cur;
  };
  const registryUrl = `${CANONICAL_NPM_REGISTRY}/${encodeURIComponent(tag0.packageName)}/${encodeURIComponent(tag0.packageVersion)}`;
  const response = await fetchImpl(registryUrl, { method: 'GET', headers: { Accept: 'application/json' } });
  if (response.status === 404) {
    await withImmutablePublicationSnapshot(
      { ...options, packageName: tag0.packageName, packageVersion: tag0.packageVersion, qualificationBundleSha256: tag0.qualificationBundleSha256 },
      async (snap) => {
        if (assertUnchangedPostWaitReleaseIdentity().qualificationBundleSha256 !== snap.bundleSha256) fail('Bundle or release tag drifted before npm stage publish.');
        const publishEnv = { ...(env ?? process.env) };
        for (const k of Object.keys(publishEnv)) if (k.toLowerCase().startsWith('npm_config_')) delete publishEnv[k];
        for (const [k, v] of [['registry', CANONICAL_NPM_REGISTRY], ['userconfig', snap.userNpmrcPath], ['globalconfig', snap.globalNpmrcPath]]) {
          publishEnv[`npm_config_${k}`] = publishEnv[`NPM_CONFIG_${k.toUpperCase()}`] = v;
        }
        runCommand(execFileImpl, 'npm', ['stage', 'publish', snap.tarballPath, '--provenance', '--access', 'public', '--registry', CANONICAL_NPM_REGISTRY, `--@msn-control:registry=${CANONICAL_NPM_REGISTRY}`, '--userconfig', snap.userNpmrcPath, '--globalconfig', snap.globalNpmrcPath], snap.snapshotDir, publishEnv);
      },
    );
    return { action: 'staged-publish', registryUrl };
  }
  if (response.status === 200) {
    const bodyText = await response.text();
    assertUnchangedPostWaitReleaseIdentity();
    verifyStage();
    const meta = parseStrictJson(bodyText, registryUrl);
    if ((meta?.name !== undefined && meta.name !== tag0.packageName) || (meta?.version !== undefined && meta.version !== tag0.packageVersion) || meta?.dist?.shasum !== digests.sha1 || meta?.dist?.integrity !== digests.integrity) {
      fail(`Published npm digest mismatch for ${tag0.packageName}@${tag0.packageVersion}.`);
    }
    return { action: 'verified-existing', registryUrl };
  }
  fail(`Unexpected HTTP ${response.status} from ${registryUrl}.`);
}
function createSanitizedGhEnv(sourceEnv, ghConfigDir) {
  return copyAllowlistedEnv({ GH_TOKEN: typeof sourceEnv?.GH_TOKEN === 'string' ? sourceEnv.GH_TOKEN : (process.env.GH_TOKEN ?? ''), GH_HOST: 'github.com', GH_CONFIG_DIR: ghConfigDir, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, sourceEnv, GH_ENV_ALLOWLIST);
}
export function prepareDownloadedStageDirSync(downloadDir, stageDir, worktreeRoot, env = process.env) {
  if (worktreeRoot !== undefined && !isNonEmptyString(worktreeRoot)) fail('Invalid worktreeRoot.');
  const rootReal = realPath(worktreeRoot ?? env?.RELEASE_WORKTREE_ROOT?.trim() ?? defaultRoot);
  const src = assertExternalStagePathBoundarySync(downloadDir, rootReal), srcStat = lstatIfExistsSync(src);
  if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) fail(`Invalid download directory "${downloadDir}".`);
  const { resolvedFinalStageDir: finalDir, parentReal } = prepareTargetStageLocationSync(stageDir, rootReal);
  let tmpDir = createPrivateSiblingTempDirSync(parentReal, '.missionspec-dl-stage-', rootReal);
  try {
    const entries = fs.readdirSync(src).sort();
    for (const n of entries) {
      if (!NAME_RE.test(n) || n === '.' || n === '..') fail(`Bad stage file "${n}".`);
      writeStageFileSync(tmpDir, n, readRegularFileBytesNoFollowSync(src, n).bytes);
    }
    const m = readStageManifestSync(tmpDir, rootReal), expectedFiles = new Set([m.filename, m.checksumFilename, BUNDLE_FILE, MANIFEST_FILE]);
    if (entries.length !== expectedFiles.size || entries.some((n) => !expectedFiles.has(n))) fail('Unexpected files in downloaded stage directory.');
    for (const [key, val] of [['CANDIDATE_COMMIT_SHA', env?.CANDIDATE_COMMIT_SHA], ['TRUSTED_PROTECTED_BASE_SHA', env?.TRUSTED_PROTECTED_BASE_SHA]]) {
      if (val !== undefined && m.headCommit !== parseRequiredCommitSha(val, key)) fail(`Downloaded stage manifest headCommit != ${key}.`);
    }
    verifyStagedArtifactsSync(rootReal, tmpDir, m.filename, m.checksumFilename, m.packageName, m.packageVersion, m.digests, m.qualificationBundleSha256, env);
    fsyncDirectorySync(tmpDir);
    commitStageDirAtomicallySync(tmpDir, finalDir, parentReal, rootReal);
    tmpDir = null;
    return realPath(finalDir);
  } finally { if (tmpDir !== null) cleanStageDirSync(tmpDir); }
}
export function publishGitHubRelease(options) {
  const { realRoot, expectedTag, env, digests, execFileImpl } = options;
  const tag0 = verifyReleaseTagAndCommit({ realRoot, env, expectedTag, execFileImpl });
  assertMatchingReleaseOptions(options, tag0);
  const tag = tag0.expectedTag, targetRepo = tag0.githubRepo, { stageDir, filename, checksumFilename } = resolveStageArtifactArgs(options);
  return withImmutablePublicationSnapshot(
    { realRoot, stageDir, filename, checksumFilename, packageName: tag0.packageName, packageVersion: tag0.packageVersion, digests, qualificationBundleSha256: tag0.qualificationBundleSha256, env },
    (snap) => {
      const ghConfigDir = path.join(snap.snapshotDir, 'gh-config');
      fs.mkdirSync(ghConfigDir, { recursive: false, mode: 0o700 });
      assertPrivateExternalDirSync(ghConfigDir, realRoot);
      const ghEnv = createSanitizedGhEnv(env, ghConfigDir), runGh = (args) => runCommand(execFileImpl, 'gh', args, snap.snapshotDir, ghEnv);
      const ghRel = (cmd, ...rest) => runGh(['release', cmd, tag, '--repo', targetRepo, ...rest]), viewAssets = () => String(ghRel('view', '--json', 'assets'));
      const assets = [[filename, snap.tarballPath, snap.tarballSha256], [checksumFilename, snap.checksumPath, snap.checksumSha256], [BUNDLE_FILE, snap.qualificationBundlePath, snap.bundleSha256]];
      const verifyRemoteTag = () => {
        const refEp = `repos/${targetRepo}/git/ref/tags/${tag}`, refRec = parseStrictJson(String(runGh(['api', refEp])), refEp);
        if (!isPlainObject(refRec) || (refRec.ref !== undefined && refRec.ref !== `refs/tags/${tag}`) || !isPlainObject(refRec.object)) fail(`Invalid GitHub tag ref for ${targetRepo}@${tag}.`);
        let t = refRec.object.type, sha = typeof refRec.object.sha === 'string' ? refRec.object.sha.trim() : '';
        for (let d = 0; d < 4 && t === 'tag'; d++) {
          if (!SHA_RE.test(sha)) fail(`Invalid tag SHA "${sha}" for ${targetRepo}@${tag}.`);
          const rec = parseStrictJson(String(runGh(['api', `repos/${targetRepo}/git/tags/${sha}`])), sha);
          t = rec?.object?.type; sha = typeof rec?.object?.sha === 'string' ? rec.object.sha.trim() : '';
        }
        if (t !== 'commit' || !SHA_RE.test(sha) || sha.toLowerCase() !== tag0.headCommit) fail(`GitHub tag ${targetRepo}@${tag} (${sha || 'unknown'}) != verified HEAD (${tag0.headCommit}).`);
      };
      const assertBound = () => {
        const cur = verifyReleaseTagAndCommit({ realRoot, env, expectedTag: tag, execFileImpl });
        if (!hasSameReleaseIdentity(cur, tag0) || cur.qualificationBundleSha256 !== snap.bundleSha256) fail('Release tag or qualification bundle drifted before GitHub release mutation.');
        verifyRemoteTag();
      };
      const checkMissing = (rawJson) => {
        const existing = parseStrictJson(rawJson, tag)?.assets ?? [], vDir = prepareStageDirSync(undefined, realRoot);
        try {
          return assets.filter(([name, , sha]) => {
            if (!Array.isArray(existing) || !existing.some((e) => isPlainObject(e) && e.name === name)) return true;
            ghRel('download', '--dir', vDir, '--pattern', name);
            if (readRegularFileBytesNoFollowSync(vDir, name).sha256 !== sha) fail(`Mismatched asset "${name}" on ${tag}.`);
            return false;
          });
        } finally { cleanStageDirSync(vDir); }
      };
      let existingJson = null;
      verifyRemoteTag();
      try { existingJson = viewAssets(); } catch (err) {
        if (!/release not found|not found|404/i.test(errMsg(err))) fail(`Failed to query GitHub release ${tag}: ${errMsg(err)}`);
      }
      if (existingJson === null) {
        assertBound();
        ghRel('create', ...assets.map(([, p]) => p), '--verify-tag', '--title', `MissionSpec ${tag}`, '--notes', `MissionSpec ${tag} release.`);
        if (checkMissing(viewAssets()).length > 0) fail(`Missing assets on ${tag} after create.`);
        return { action: 'created', tag };
      }
      const missing = checkMissing(existingJson);
      if (missing.length === 0) { assertBound(); return { action: 'verified-existing', tag }; }
      assertBound();
      ghRel('upload', ...missing.map(([, p]) => p));
      if (checkMissing(viewAssets()).length > 0) fail(`Missing assets on ${tag} after upload.`);
      return { action: 'updated', tag };
    },
  );
}
export function readStageManifestSync(stageDir, tagInfoOrRoot, maybeRealRoot) {
  const hasInfo = isPlainObject(tagInfoOrRoot), tagInfo = hasInfo ? tagInfoOrRoot : undefined;
  assertPrivateExternalDirSync(stageDir, hasInfo ? maybeRealRoot : tagInfoOrRoot);
  const raw = readRegularFileBytesNoFollowSync(stageDir, MANIFEST_FILE).bytes.toString('utf8');
  if (raw.includes('"__proto__"')) fail('Invalid stage manifest.');
  const p = parseStrictJson(raw, MANIFEST_FILE);
  if (!isPlainObject(p)) fail('Invalid stage manifest.');
  const keys = Object.keys(p);
  for (const k of keys) if (!ALLOWED_MANIFEST_KEYS.has(k)) fail(`Invalid stage manifest: unexpected key "${k}".`);
  const d = p.digests;
  let slug = '';
  try { slug = validateGitHubRepoSlug(p.githubRepo, MANIFEST_FILE); } catch { fail('Invalid stage manifest.'); }
  if (keys.length !== ALLOWED_MANIFEST_KEYS.size || p.schemaVersion !== 1 || !isNonEmptyString(p.packageName) || !matchesRegex(p.packageVersion, SEMVER_RE) || slug !== p.githubRepo || p.expectedTag !== `v${p.packageVersion}` || !matchesRegex(p.headCommit, SHA_RE) || !matchesRegex(p.filename, TGZ_RE) || path.posix.basename(p.filename) !== p.filename || p.checksumFilename !== `${p.filename}.sha256` || !isPlainObject(d) || Object.keys(d).length !== 3 || !matchesRegex(d.sha256, HEX64_RE) || !matchesRegex(d.sha1, SHA_RE) || typeof d.integrity !== 'string' || !d.integrity.startsWith('sha512-') || !matchesRegex(p.qualificationBundleSha256, HEX64_RE) || (tagInfo && MANIFEST_ID_KEYS.some((k) => p[k] !== tagInfo[k]))) {
    fail('Invalid stage manifest.');
  }
  return { ...p, digests: { sha256: d.sha256, sha1: d.sha1, integrity: d.integrity } };
}
export function parseReleaseHelperArgs(argv) {
  if (!Array.isArray(argv)) fail('CLI arguments must be an array.');
  if (argv.length === 0) return { step: undefined };
  if (argv.length === 2 && argv[0] === '--step') {
    const v = argv[1];
    if (!isNonEmptyString(v) || v.startsWith('-') || !VALID_STEPS.has(v)) fail(`Invalid --step "${String(v)}".`);
    return { step: v };
  }
  if (argv.includes('--step')) fail('Invalid --step usage.');
  fail(`Unknown CLI arguments: ${argv.map(String).join(' ')}`);
}
export async function runReleaseWorkflow(options = {}) {
  const step = options.argv !== undefined ? parseReleaseHelperArgs(options.argv).step : options.step;
  if (step !== undefined && !VALID_STEPS.has(step)) fail(`Invalid --step "${String(step)}".`);
  const env = options.env ?? process.env;
  if (options.worktreeRoot === undefined && env.RELEASE_WORKTREE_ROOT !== undefined && !isNonEmptyString(env.RELEASE_WORKTREE_ROOT)) fail('Invalid RELEASE_WORKTREE_ROOT.');
  const realRoot = realPath(options.worktreeRoot ?? env.RELEASE_WORKTREE_ROOT?.trim() ?? defaultRoot);
  const execFileImpl = options.execFileImpl ?? execFileSync, fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const tagInfo = verifyReleaseTagAndCommit({ realRoot, env, expectedTag: undefined, execFileImpl }), stageOpt = options.stageDir ?? env.RELEASE_STAGE_DIR;
  const packed = step === 'stage-npm' || step === 'publish-github'
    ? (() => { if (!stageOpt) fail(`Missing RELEASE_STAGE_DIR for --step ${step}.`); const sd = prepareStageDirSync(stageOpt, realRoot); return { ...readStageManifestSync(sd, tagInfo, realRoot), stageDir: sd }; })()
    : await packAndStageReleaseArtifacts({ realRoot, packageVersion: tagInfo.packageVersion, stageDir: stageOpt, env, execFileImpl });
  if (step === 'pack') return { tagInfo, packed };
  try {
    const ctx = { ...tagInfo, ...packed, realRoot, env, fetchImpl, execFileImpl };
    return { tagInfo, packed, npmResult: step !== 'publish-github' ? await stagePublishNpmPackage(ctx) : undefined, githubResult: step !== 'stage-npm' ? publishGitHubRelease(ctx) : undefined };
  } finally { if (!step && !stageOpt) cleanStageDirSync(packed.stageDir); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let parsed;
  try { parsed = parseReleaseHelperArgs(process.argv.slice(2)); } catch (err) { process.stderr.write(`[release-helper] ERROR: ${errMsg(err)}\n`); process.exit(2); }
  runReleaseWorkflow({ step: parsed.step }).catch((err) => { process.stderr.write(`[release-helper] ERROR: ${errMsg(err)}\n`); process.exit(1); });
}
