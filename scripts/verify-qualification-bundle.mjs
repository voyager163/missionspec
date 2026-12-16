import { Buffer } from 'node:buffer';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import * as zlib from 'node:zlib';

const defaultRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM =
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAuWVW6mTblhzGZixbMD334BzjPA9bfrHPgijJw9B+AK0=\n-----END PUBLIC KEY-----\n';
export function sha256Hex(input) {
  return crypto.createHash('sha256').update(typeof input === 'string' ? Buffer.from(input, 'utf8') : input).digest('hex');
}
function escapeJsonPointerToken(token) { return token.replace(/~/g, '~0').replace(/\//g, '~1'); }
export function parseStrictJson(raw, filePath) {
  if (typeof raw !== 'string') throw new Error(`Invalid JSON syntax${filePath ? ` in ${filePath}` : ''}: input is not a string.`);
  let parsed;
  try { parsed = JSON.parse(raw); } catch (err) {
    throw new Error(`Invalid JSON syntax${filePath ? ` in ${filePath}` : ''}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let idx = 0;
  const len = raw.length;
  const skipWs = () => { while (idx < len && ' \t\n\r'.includes(raw[idx])) idx++; };
  const readStr = () => {
    const start = idx++;
    while (idx < len) {
      const ch = raw.charCodeAt(idx);
      if (ch === 0x5c) { idx += 2; continue; }
      if (ch === 0x22) return JSON.parse(raw.slice(start, ++idx));
      idx++;
    }
    return '';
  };
  const scan = (ptr) => {
    skipWs();
    if (idx >= len) return;
    const ch = raw.charCodeAt(idx);
    if (ch === 0x7b) {
      idx++; skipWs();
      if (idx < len && raw.charCodeAt(idx) === 0x7d) { idx++; return; }
      const seen = new Set();
      while (idx < len) {
        skipWs();
        if (raw.charCodeAt(idx) !== 0x22) break;
        const key = readStr(), kPtr = `${ptr}/${escapeJsonPointerToken(key)}`;
        if (seen.has(key)) throw new Error(`Duplicate JSON object key "${key}" at ${kPtr}${filePath ? ` in ${filePath}` : ''}`);
        seen.add(key); skipWs();
        if (raw.charCodeAt(idx) === 0x3a) idx++;
        scan(kPtr); skipWs();
        if (raw.charCodeAt(idx) === 0x2c) { idx++; continue; }
        if (raw.charCodeAt(idx) === 0x7d) idx++;
        break;
      }
      return;
    }
    if (ch === 0x5b) {
      idx++; skipWs();
      if (idx < len && raw.charCodeAt(idx) === 0x5d) { idx++; return; }
      let n = 0;
      while (idx < len) {
        scan(`${ptr}/${n++}`); skipWs();
        if (raw.charCodeAt(idx) === 0x2c) { idx++; continue; }
        if (raw.charCodeAt(idx) === 0x5d) idx++;
        break;
      }
      return;
    }
    if (ch === 0x22) { readStr(); return; }
    while (idx < len && !' \t\n\r,}]'.includes(raw[idx])) idx++;
  };
  scan('');
  return parsed;
}
export function canonicalizeJcs(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('RFC 8785 does not permit NaN or Infinity in JSON numbers.');
    return Object.is(value, -0) ? '0' : Number(value).toString();
  }
  if (typeof value === 'string') {
    let out = '"';
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) throw new TypeError('RFC 8785 rejects unpaired high UTF-16 surrogate in JSON string.');
        out += value[i] + value[++i]; continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) throw new TypeError('RFC 8785 rejects unpaired low UTF-16 surrogate in JSON string.');
      if (c === 0x08) out += '\\b'; else if (c === 0x09) out += '\\t'; else if (c === 0x0a) out += '\\n';
      else if (c === 0x0c) out += '\\f'; else if (c === 0x0d) out += '\\r'; else if (c === 0x22) out += '\\"';
      else if (c === 0x5c) out += '\\\\'; else if (c < 0x20) out += `\\u${c.toString(16).padStart(4, '0')}`;
      else out += value[i];
    }
    return `${out}"`;
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalizeJcs(item)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${canonicalizeJcs(k)}:${canonicalizeJcs(value[k])}`).join(',')}}`;
  }
  throw new TypeError(`Unsupported value type in RFC 8785 canonicalizer: ${typeof value}`);
}
export const canonicalizeJsonRfc8785 = canonicalizeJcs;
export function resolveSafeWorktreePath(worktreeRoot, candidateRelPosix, allowedPrefix) {
  const canonicalRoot = fs.realpathSync.native(worktreeRoot);
  if (typeof candidateRelPosix !== 'string' || !candidateRelPosix || candidateRelPosix.includes('\0') || candidateRelPosix.includes('\\') || candidateRelPosix.startsWith('/') || /^[a-zA-Z]:/.test(candidateRelPosix)) {
    throw new Error(`Path "${String(candidateRelPosix)}" must be a relative POSIX path inside the worktree.`);
  }
  const segments = candidateRelPosix.split('/');
  for (const seg of segments) if (!seg || seg === '.' || seg === '..') throw new Error(`Path "${candidateRelPosix}" contains invalid segment "${seg}".`);
  const normalizedPosix = segments.join('/'), resolvedAbs = path.resolve(canonicalRoot, ...segments);
  const escapes = (base, target) => { const r = path.relative(base, target); return !r || r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r); };
  if (escapes(canonicalRoot, resolvedAbs)) throw new Error(`Path "${candidateRelPosix}" escapes the Git worktree root.`);
  let cur = canonicalRoot;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    let st = null;
    try { st = fs.lstatSync(cur); } catch (err) { if (!(err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')) throw err; }
    if (st !== null) {
      if (st.isSymbolicLink()) throw new Error(`Symlink is not permitted at "${candidateRelPosix}"`);
      if (i < segments.length - 1 && !st.isDirectory()) throw new Error(`Non-directory ancestor along "${candidateRelPosix}"`);
      if (escapes(canonicalRoot, fs.realpathSync.native(cur))) throw new Error(`Path "${candidateRelPosix}" escapes the Git worktree root.`);
    }
  }
  if (allowedPrefix !== undefined && allowedPrefix !== null && allowedPrefix !== '') {
    if (typeof allowedPrefix !== 'string') throw new Error(`Invalid allowedPrefix "${String(allowedPrefix)}".`);
    const cleanPrefix = allowedPrefix.replace(/\/+$/, '');
    validateStrictRelativePosixPath(cleanPrefix);
    if (normalizedPosix !== cleanPrefix && !normalizedPosix.startsWith(`${cleanPrefix}/`)) throw new Error(`Path "${candidateRelPosix}" is outside allowed directory "${cleanPrefix}/".`);
    const relPfx = path.relative(resolveSafeWorktreePath(canonicalRoot, cleanPrefix), resolvedAbs);
    if (relPfx === '..' || relPfx.startsWith(`..${path.sep}`) || path.isAbsolute(relPfx)) throw new Error(`Path "${candidateRelPosix}" is outside allowed directory "${cleanPrefix}/".`);
  }
  return resolvedAbs;
}
export function validateStrictRelativePosixPath(relPosixPath) {
  if (typeof relPosixPath !== 'string' || !relPosixPath || relPosixPath.includes('\0') || relPosixPath.startsWith('/') || /^[A-Za-z]:/.test(relPosixPath) || relPosixPath.includes('\\') || relPosixPath.includes('//') || relPosixPath.split('/').some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`Invalid worktree-relative POSIX path "${String(relPosixPath)}".`);
  }
}
function assertSingleBasenameSegment(seg, relPosixPath) {
  if (typeof seg !== 'string' || !seg || seg === '.' || seg === '..' || seg.includes('\0') || seg.includes('/') || seg.includes('\\') || path.posix.basename(seg) !== seg || path.win32.basename(seg) !== seg) {
    throw new Error(`Invalid single-component basename "${String(seg)}" in "${String(relPosixPath)}".`);
  }
}
export function readRegularNonSymlinkWorktreeFile(realRoot, relPosixPath, allowedPrefix) {
  validateStrictRelativePosixPath(relPosixPath);
  if (allowedPrefix !== undefined) validateStrictRelativePosixPath(allowedPrefix);
  const inSt = fs.lstatSync(realRoot);
  if (inSt.isSymbolicLink() || !inSt.isDirectory()) throw new Error(`Invalid root "${realRoot}".`);
  const canonicalRoot = fs.realpathSync.native(realRoot), resolvedPath = resolveSafeWorktreePath(canonicalRoot, relPosixPath, allowedPrefix);
  const relRoot = path.relative(canonicalRoot, resolvedPath);
  if (!relRoot || relRoot === '..' || relRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relRoot)) throw new Error(`Path "${relPosixPath}" escapes root.`);
  if (allowedPrefix !== undefined) {
    const relAllow = path.relative(resolveSafeWorktreePath(canonicalRoot, allowedPrefix), resolvedPath);
    if (relAllow === '..' || relAllow.startsWith(`..${path.sep}`) || path.isAbsolute(relAllow)) throw new Error(`Path "${relPosixPath}" is outside allowed prefix "${allowedPrefix}".`);
  }
  const dirFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
  const fileFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const sameDir = (a, b) => Boolean(a && b && !a.isSymbolicLink() && a.isDirectory() && !b.isSymbolicLink() && b.isDirectory() && a.dev === b.dev && a.ino === b.ino);
  const sameFile = (a, b) => Boolean(a && b && !a.isSymbolicLink() && a.isFile() && !b.isSymbolicLink() && b.isFile() && a.dev === b.dev && a.ino === b.ino);
  const savedCwd = process.cwd();
  let cwdRestored = false, fileFd = null;
  const openDirs = [];
  try {
    const rootSt = fs.lstatSync(canonicalRoot);
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) throw new Error(`Invalid canonical root "${canonicalRoot}".`);
    const rootFd = fs.openSync(canonicalRoot, dirFlags);
    const rootRec = { absPath: canonicalRoot, fd: rootFd, stat: null };
    openDirs.push(rootRec);
    const rootFdSt = fs.fstatSync(rootFd);
    if (!sameDir(rootFdSt, rootSt)) throw new Error(`Root directory identity changed at "${canonicalRoot}".`);
    rootRec.stat = rootFdSt;
    process.chdir(canonicalRoot);
    if (!sameDir(fs.lstatSync('.'), rootFdSt)) throw new Error(`Pinned root cwd identity mismatch at "${canonicalRoot}".`);
    let curAbs = canonicalRoot;
    const segments = relPosixPath.split('/');
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      assertSingleBasenameSegment(seg, relPosixPath);
      if (!sameDir(fs.lstatSync('.'), openDirs[openDirs.length - 1].stat)) throw new Error(`Pinned parent cwd changed while walking "${relPosixPath}".`);
      const expDirSt = fs.lstatSync(seg);
      if (expDirSt.isSymbolicLink() || !expDirSt.isDirectory()) throw new Error(`Expected non-symlink directory along "${relPosixPath}".`);
      const dirFd = fs.openSync(seg, dirFlags);
      curAbs = path.join(curAbs, seg);
      const rec = { absPath: curAbs, fd: dirFd, stat: null };
      openDirs.push(rec);
      const dirFdSt = fs.fstatSync(dirFd);
      if (!sameDir(dirFdSt, expDirSt)) throw new Error(`Directory identity changed while walking "${relPosixPath}".`);
      rec.stat = dirFdSt;
      process.chdir(seg);
      if (!sameDir(fs.lstatSync('.'), dirFdSt)) throw new Error(`Pinned directory cwd mismatch while walking "${relPosixPath}".`);
    }
    const leafDirSt = openDirs[openDirs.length - 1].stat, base = segments[segments.length - 1];
    assertSingleBasenameSegment(base, relPosixPath);
    if (path.join(curAbs, base) !== resolvedPath) throw new Error(`Resolved path mismatch for "${relPosixPath}".`);
    const expFileSt = fs.lstatSync(base);
    if (expFileSt.isSymbolicLink() || !expFileSt.isFile()) throw new Error(`Expected regular non-symlink file at "${relPosixPath}".`);
    fileFd = fs.openSync(base, fileFlags);
    const fileFdSt = fs.fstatSync(fileFd);
    if (!sameFile(fileFdSt, expFileSt)) throw new Error(`File identity changed while opening "${relPosixPath}".`);
    if (!sameDir(fs.lstatSync('.'), leafDirSt)) throw new Error(`Leaf parent directory changed while opening "${relPosixPath}".`);
    if (!sameFile(fs.lstatSync(base), fileFdSt)) throw new Error(`Leaf file path changed after opening "${relPosixPath}".`);
    const bytes = fs.readFileSync(fileFd);
    process.chdir(savedCwd);
    cwdRestored = true;
    if (!sameFile(fs.fstatSync(fileFd), fileFdSt)) throw new Error(`Leaf file descriptor changed during read of "${relPosixPath}".`);
    const postInSt = fs.lstatSync(realRoot);
    if (postInSt.isSymbolicLink() || !postInSt.isDirectory() || fs.realpathSync.native(realRoot) !== canonicalRoot) throw new Error(`Worktree root path changed during read of "${relPosixPath}".`);
    if (!sameDir(fs.lstatSync(canonicalRoot), rootFdSt)) throw new Error(`Canonical root path changed during read of "${relPosixPath}".`);
    for (const r of openDirs) {
      if (!sameDir(fs.fstatSync(r.fd), r.stat) || !sameDir(fs.lstatSync(r.absPath), r.stat)) throw new Error(`Ancestor directory path changed during read of "${relPosixPath}".`);
    }
    if (!sameFile(fs.lstatSync(resolvedPath), fileFdSt)) throw new Error(`Leaf file path changed during read of "${relPosixPath}".`);
    return { bytes, sha256: sha256Hex(bytes) };
  } finally {
    if (fileFd !== null) { try { fs.closeSync(fileFd); } catch { /* ignore */ } }
    for (let i = openDirs.length - 1; i >= 0; i--) { try { fs.closeSync(openDirs[i].fd); } catch { /* ignore */ } }
    if (!cwdRestored) process.chdir(savedCwd);
  }
}

const REPEATED_HEX_64_RE = /^(.)\1{63}$/i;

export const REQUIRED_CLIENTS = [
  'copilot-cli',
  'codex-cli',
  'claude-code-cli',
  'copilot-app',
  'chatgpt-desktop',
  'claude-desktop',
];

export const DESKTOP_CLIENTS = ['copilot-app', 'chatgpt-desktop', 'claude-desktop'];

export const EXPECTED_DIRECTED_HANDOFFS = [
  { id: 'H1', senderClient: 'copilot-cli', receiverClient: 'copilot-app' },
  { id: 'H2', senderClient: 'copilot-cli', receiverClient: 'chatgpt-desktop' },
  { id: 'H3', senderClient: 'copilot-cli', receiverClient: 'claude-desktop' },
  { id: 'H4', senderClient: 'codex-cli', receiverClient: 'claude-code-cli' },
  { id: 'H5', senderClient: 'claude-code-cli', receiverClient: 'copilot-cli' },
  { id: 'H6', senderClient: 'copilot-app', receiverClient: 'chatgpt-desktop' },
  { id: 'H7', senderClient: 'chatgpt-desktop', receiverClient: 'codex-cli' },
  { id: 'H8', senderClient: 'claude-desktop', receiverClient: 'copilot-app' },
  { id: 'H9', senderClient: 'copilot-app', receiverClient: 'claude-desktop' },
  { id: 'H10', senderClient: 'chatgpt-desktop', receiverClient: 'copilot-app' },
  { id: 'H11', senderClient: 'chatgpt-desktop', receiverClient: 'claude-desktop' },
  { id: 'H12', senderClient: 'claude-desktop', receiverClient: 'chatgpt-desktop' },
];

const HEX_64_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates sections 1-8 of an unsigned MissionSpec v1 six-client qualification payload.
 * @param {unknown} bundleWithoutAttestation
 * @param {{ allowSynthetic?: boolean }} [options]
 * @returns {{ valid: boolean; errors: string[]; payloadSha256: string | null }}
 */
export function verifyQualificationPayload(bundleWithoutAttestation, options = {}) {
  /** @type {string[]} */
  const errors = [];

  if (
    typeof bundleWithoutAttestation !== 'object' ||
    bundleWithoutAttestation === null ||
    Array.isArray(bundleWithoutAttestation)
  ) {
    return {
      valid: false,
      errors: ['Bundle must be a non-null JSON object.'],
      payloadSha256: null,
    };
  }

  const b = /** @type {Record<string, any>} */ (bundleWithoutAttestation);
  const allowSynthetic = options?.allowSynthetic === true;

  if (b.schemaVersion !== 1) {
    errors.push(`Unsupported schemaVersion: ${String(b.schemaVersion)} (expected 1).`);
  }
  if (typeof b.packageVersion !== 'string' || !b.packageVersion.trim()) {
    errors.push('Missing or invalid packageVersion.');
  }
  if (typeof b.packageTarballSha256 !== 'string' || !HEX_64_RE.test(b.packageTarballSha256)) {
    errors.push('Missing or invalid 64-hex packageTarballSha256.');
  }
  if (typeof b.nodeVersion !== 'string' || !b.nodeVersion.startsWith('v')) {
    errors.push('Missing or invalid nodeVersion (expected e.g. "v22.x.x").');
  }
  if (typeof b.os !== 'string' || !b.os.trim()) {
    errors.push('Missing or invalid os identifier.');
  }

  // 1. Verify all 6 client build descriptors
  const clients = b.clients ?? {};
  for (const clientId of REQUIRED_CLIENTS) {
    const entry = clients[clientId];
    if (!entry || typeof entry.build !== 'string' || !entry.build.trim()) {
      errors.push(`Missing build metadata for client "${clientId}".`);
    }
  }

  // 2. Verify E2E-1 (repeat-init) across all 6 clients
  const e2e1 = b.journeys?.e2e1RepeatInit ?? {};
  for (const clientId of REQUIRED_CLIENTS) {
    const run = e2e1[clientId];
    if (!run) {
      errors.push(`Missing E2E-1 (repeat-init) qualification record for "${clientId}".`);
      continue;
    }
    if (run.outcome !== 'passed') {
      errors.push(
        `E2E-1 outcome for "${clientId}" is "${String(run.outcome)}", expected "passed".`,
      );
    }
    if (typeof run.revision !== 'string' || !HEX_64_RE.test(run.revision)) {
      errors.push(`E2E-1 for "${clientId}" has invalid 64-hex revision.`);
    }
    if (typeof run.attemptId !== 'string' || !UUID_RE.test(run.attemptId)) {
      errors.push(`E2E-1 for "${clientId}" has invalid attemptId UUID.`);
    }
    if (run.archived !== true) {
      errors.push(`E2E-1 for "${clientId}" did not complete Archive (archived !== true).`);
    }
    if (run.a14PreservedEditedSkill !== true) {
      errors.push(`E2E-1 for "${clientId}" did not verify A14 interrupted-init preservation.`);
    }
  }

  // 3. Verify E2E-2 (existing repo notes) across all 6 clients
  const e2e2 = b.journeys?.e2e2ExistingRepo ?? {};
  for (const clientId of REQUIRED_CLIENTS) {
    const run = e2e2[clientId];
    if (!run) {
      errors.push(`Missing E2E-2 (existing-repo) qualification record for "${clientId}".`);
      continue;
    }
    if (run.outcome !== 'passed') {
      errors.push(
        `E2E-2 outcome for "${clientId}" is "${String(run.outcome)}", expected "passed".`,
      );
    }
    if (
      typeof run.countNotesBaselineHash !== 'string' ||
      !HEX_64_RE.test(run.countNotesBaselineHash) ||
      run.countNotesBaselineHash !== run.countNotesFinalHash
    ) {
      errors.push(`E2E-2 for "${clientId}" failed untouched count-notes hash verification.`);
    }
    if (run.canonicalCapability !== 'notes') {
      errors.push(`E2E-2 for "${clientId}" must archive capability "notes".`);
    }
    if (run.externalRunnerCalls !== 0) {
      errors.push(`E2E-2 for "${clientId}" must have externalRunnerCalls === 0.`);
    }
  }

  // 4. Verify DL-1 (Desktop Spec Lookup before and after Archive) on all 3 desktops
  const dl1 = b.journeys?.desktopLookup ?? {};
  for (const desktopId of DESKTOP_CLIENTS) {
    const entry = dl1[desktopId];
    if (!entry) {
      errors.push(`Missing DL-1 desktop lookup record for "${desktopId}".`);
      continue;
    }
    if (entry.beforeArchive?.outcome !== 'passed' || entry.beforeArchive?.repoMutations !== 0) {
      errors.push(`DL-1 beforeArchive lookup failed or mutated repo on "${desktopId}".`);
    }
    if (entry.afterArchive?.outcome !== 'passed' || entry.afterArchive?.repoMutations !== 0) {
      errors.push(`DL-1 afterArchive lookup failed or mutated repo on "${desktopId}".`);
    }
  }

  // 5. Verify Desktop Adapter Qualification (A22, A27, A31, A38, A58, A63)
  const adapterQual = b.adapterQualification ?? {};
  for (const desktopId of DESKTOP_CLIENTS) {
    const rec = adapterQual[desktopId];
    if (!rec) {
      errors.push(`Missing adapterQualification record for "${desktopId}".`);
      continue;
    }
    for (const key of ['A22', 'A27', 'A31', 'A38', 'A58', 'A63']) {
      if (rec[key] !== 'passed') {
        errors.push(
          `Desktop "${desktopId}" adapter check ${key} is "${String(rec[key])}", expected "passed".`,
        );
      }
    }
  }

  // 6. Verify Directed Handoffs H1..H12 (A19, A30)
  const handoffs = b.directedHandoffs ?? {};
  for (const spec of EXPECTED_DIRECTED_HANDOFFS) {
    const h = handoffs[spec.id];
    if (!h) {
      errors.push(`Missing directed handoff record "${spec.id}".`);
      continue;
    }
    if (h.senderClient !== spec.senderClient || h.receiverClient !== spec.receiverClient) {
      errors.push(
        `Handoff "${spec.id}" endpoints (${String(h.senderClient)} -> ${String(h.receiverClient)}) do not match expected (${spec.senderClient} -> ${spec.receiverClient}).`,
      );
    }
    if (
      typeof h.senderGeneration !== 'number' ||
      typeof h.receiverGeneration !== 'number' ||
      h.receiverGeneration !== h.senderGeneration + 1
    ) {
      errors.push(
        `Handoff "${spec.id}" generations (${String(h.senderGeneration)} -> ${String(h.receiverGeneration)}) must increment by exactly 1.`,
      );
    }
    if (typeof h.handoffRef !== 'string' || h.handoffRef.length < 16) {
      errors.push(`Handoff "${spec.id}" is missing a valid handoffRef.`);
    }
    if (!h.shutdownReceiptId && !h.shutdownProofId) {
      errors.push(`Handoff "${spec.id}" is missing shutdownReceiptId or shutdownProofId.`);
    }
    if (h.indexLayerMatched !== true || h.workingLayerMatched !== true) {
      errors.push(`Handoff "${spec.id}" did not preserve indexLayer and workingLayer.`);
    }
    if (h.reopenedSenderWrites !== 0) {
      errors.push(
        `Handoff "${spec.id}" allowed reopened sender writes (${String(h.reopenedSenderWrites)}).`,
      );
    }
  }

  // 7. Verify A34 Continuous Three-Desktop Round Trip
  const a34 = b.roundTripA34;
  if (!a34 || !Array.isArray(a34.hops) || a34.hops.length !== 4) {
    errors.push('roundTripA34 must contain exactly 4 sequential desktop hops.');
  } else {
    const expectedOrder = ['copilot-app', 'chatgpt-desktop', 'claude-desktop', 'copilot-app'];
    for (let i = 0; i < expectedOrder.length; i++) {
      const hop = a34.hops[i];
      if (!hop || hop.client !== expectedOrder[i] || hop.generation !== i + 1) {
        errors.push(
          `roundTripA34 hop ${i + 1} invalid: expected client "${expectedOrder[i]}" at generation ${i + 1}.`,
        );
      }
    }
    if (a34.checkRunPassed !== true || a34.archived !== true) {
      errors.push('roundTripA34 must complete checkRunPassed=true and archived=true.');
    }
  }

  const allowLegacy = options?.allowLegacyUnsigned === true && b.qualificationAttestation === undefined;
  const SIM = 'cli-adapter-simulation';
  const ra = b.reapprovalAndArchiveRecovery;
  if (!allowLegacy) {
    if (b.executionMode !== SIM) errors.push('Invalid executionMode.');
    for (const cid of REQUIRED_CLIENTS) {
      const c = clients[cid], obs = c?.hostObservation, r1 = e2e1[cid], r2 = e2e2[cid];
      if (c && c.executionMode !== SIM) errors.push(`Client "${cid}" bad mode.`);
      if (!obs || typeof obs.installed !== 'boolean' || (obs.installed ? !obs.observedBuild || c.build !== obs.observedBuild : obs.observedBuild !== null || c.build !== 'unobserved')) errors.push(`Client "${cid}" hostObservation mismatch.`);
      if (r1 && (r1.executionMode !== SIM || r1.headlessApproveRejected !== true || r1.cleanRepeatInitByteChanges !== 0)) errors.push(`E2E-1 "${cid}" failed extended checks.`);
      if (r2 && (r2.executionMode !== SIM || r2.headlessApproveRejected !== true || r2.directExecVerified !== true)) errors.push(`E2E-2 "${cid}" failed extended checks.`);
    }
    for (const did of DESKTOP_CLIENTS) {
      const d = dl1[did], aq = adapterQual[did];
      if (d && (d.executionMode !== SIM || d.beforeArchive?.healthyAndDamagedVerified !== true || d.afterArchive?.healthyAndDamagedVerified !== true)) errors.push(`DL-1 "${did}" failed extended checks.`);
      if (aq && (aq.executionMode !== SIM || ['a31CheckoutStoppedGrant', 'a38CheckoutInUseGuard', 'a58DesktopAdapterChallenge', 'a63InvalidShutdownProofRejected'].some((k) => aq[k] !== 'passed'))) errors.push(`Desktop "${did}" extended check failed.`);
    }
    for (const spec of EXPECTED_DIRECTED_HANDOFFS) {
      const h = handoffs[spec.id];
      if (h && (h.executionMode !== SIM || h.headlessApproveRejected !== true || h.staleWriterErrorCode !== 'WRITER_STALE')) errors.push(`Handoff "${spec.id}" failed extended checks.`);
    }
    if (a34 && Array.isArray(a34.hops) && a34.hops.length === 4 && (a34.executionMode !== SIM || a34.headlessApproveRejected !== true || a34.hops.some((h) => h?.stagedAndUnstagedVerified !== true))) errors.push('roundTripA34 failed extended checks.');
    if (!ra || ra.outcome !== 'passed' || ra.executionMode !== SIM || ra.headlessApproveRejected !== true || !HEX_64_RE.test(String(ra.initialRevision)) || !HEX_64_RE.test(String(ra.reapprovedRevision)) || ra.initialRevision === ra.reapprovedRevision || ra.staleRevisionRejected !== true || ra.historyPreserved !== true || ra.interruptedArchiveRecovered !== true || ra.archived !== true) {
      errors.push('Invalid reapprovalAndArchiveRecovery.');
    }
  }
  if (!allowSynthetic) {
    const badHex = (v) => typeof v === 'string' && REPEATED_HEX_64_RE.test(v);
    if (b.isSyntheticSelfTest === true) errors.push('Synthetic bundle rejected.');
    if (badHex(b.packageTarballSha256)) errors.push('Synthetic packageTarballSha256.');
    for (const cid of REQUIRED_CLIENTS) {
      if ([e2e1[cid]?.revision, e2e2[cid]?.revision, e2e2[cid]?.countNotesBaselineHash, e2e2[cid]?.countNotesFinalHash].some(badHex)) errors.push(`Synthetic hash on "${cid}".`);
    }
    if (!allowLegacy) {
      if (badHex(ra?.initialRevision) || badHex(ra?.reapprovedRevision)) errors.push('Synthetic reapproval revision.');
      const sc = b.sourceCheckout;
      const validSc = sc && typeof sc === 'object' && !Array.isArray(sc) && Object.keys(sc).length === 2 && ((sc.kind === 'branch' && typeof sc.ref === 'string' && sc.ref.startsWith('refs/heads/')) || (sc.kind === 'detached' && typeof sc.oid === 'string' && /^[0-9a-f]{40}$/.test(sc.oid)));
      if (typeof b.sourceWorktreeId !== 'string' || !b.sourceWorktreeId.trim() || !validSc || typeof b.headOid !== 'string' || !/^[0-9a-f]{40}$/.test(b.headOid) || /^([0-9a-f])\1{39}$/.test(b.headOid) || typeof b.packageJsonSha256 !== 'string' || !HEX_64_RE.test(b.packageJsonSha256) || badHex(b.packageJsonSha256)) {
        errors.push('Missing or invalid production qualification context (sourceWorktreeId, sourceCheckout, headOid, packageJsonSha256).');
      }
    }
  }
  const payloadObj = { ...b };
  delete payloadObj.qualificationAttestation;
  const payloadSha256 = sha256Hex(Buffer.from(canonicalizeJcs(payloadObj), 'utf8'));
  return { valid: errors.length === 0, errors, payloadSha256 };
}

export function isRecognizedLegacyUnsignedBundle(bundle) {
  return Boolean(
    bundle &&
      typeof bundle === 'object' &&
      !Array.isArray(bundle) &&
      bundle.qualificationAttestation === undefined &&
      verifyQualificationPayload(bundle, { allowSynthetic: false, allowLegacyUnsigned: true }).valid,
  );
}

export function createUnsignedQualificationSigningRequest(bundleWithoutAttestation, { harnessScriptSha256 } = {}) {
  const res = verifyQualificationPayload(bundleWithoutAttestation, { allowSynthetic: false });
  if (!res.valid || !res.payloadSha256) throw new Error(`Invalid qualification payload: ${res.errors.join('; ')}`);
  if (typeof bundleWithoutAttestation.packageName !== 'string' || !bundleWithoutAttestation.packageName.trim()) throw new Error('Missing packageName.');
  if (typeof harnessScriptSha256 !== 'string' || !HEX_64_RE.test(harnessScriptSha256) || REPEATED_HEX_64_RE.test(harnessScriptSha256)) throw new Error('Invalid harnessScriptSha256.');
  const base = {
    schemaVersion: 1, packageName: bundleWithoutAttestation.packageName, packageVersion: bundleWithoutAttestation.packageVersion,
    packageTarballSha256: bundleWithoutAttestation.packageTarballSha256, harnessScriptSha256, interactiveTerminalVerified: true, payloadSha256: res.payloadSha256,
  };
  const payloadOnly = { ...bundleWithoutAttestation };
  delete payloadOnly.qualificationAttestation;
  return { ...payloadOnly, qualificationAttestation: { ...base, attestationDigest: sha256Hex(Buffer.from(canonicalizeJcs(base), 'utf8')) } };
}
function incorporateQualificationSignatureWithTrustAnchor(expectedPublicKeyPem, req, signatureBase64, options = {}) {
  if (typeof signatureBase64 !== 'string' || !signatureBase64.trim()) throw new Error('Invalid signatureBase64.');
  const att = req && typeof req === 'object' && !Array.isArray(req) ? req.qualificationAttestation : null;
  if (!att || typeof att !== 'object' || Array.isArray(att)) throw new Error('Invalid unsigned signing request.');
  const recomputed = createUnsignedQualificationSigningRequest(req, { harnessScriptSha256: att.harnessScriptSha256 });
  const exp = recomputed.qualificationAttestation;
  if (att.schemaVersion !== 1 || att.packageName !== exp.packageName || att.packageVersion !== exp.packageVersion || att.packageTarballSha256 !== exp.packageTarballSha256 || att.harnessScriptSha256 !== exp.harnessScriptSha256 || att.interactiveTerminalVerified !== true || att.payloadSha256 !== exp.payloadSha256 || att.attestationDigest !== exp.attestationDigest) {
    throw new Error('Unsigned signing request attestation does not match measured payload.');
  }
  const signed = { ...recomputed, qualificationAttestation: { ...exp, publicKeyPem: expectedPublicKeyPem, signatureBase64: signatureBase64.trim() } };
  const v = verifyQualificationBundleWithTrustAnchor(expectedPublicKeyPem, signed, { expectedHarnessScriptSha256: options?.expectedHarnessScriptSha256, allowSynthetic: false });
  if (!v.valid) throw new Error(`External qualification signature verification failed: ${v.errors.join('; ')}`);
  return signed;
}
export function incorporateExternalQualificationSignature(req, sig, options = {}) {
  return incorporateQualificationSignatureWithTrustAnchor(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, req, sig, { expectedHarnessScriptSha256: options?.expectedHarnessScriptSha256 });
}
function verifyQualificationBundleWithTrustAnchor(expectedPublicKeyPem, bundle, options = {}) {
  const allowSynthetic = options?.allowSynthetic === true && options?.requireProductionAttestation !== true;
  const payloadRes = verifyQualificationPayload(bundle, { allowSynthetic });
  if (typeof bundle !== 'object' || bundle === null || Array.isArray(bundle)) return { valid: false, errors: payloadRes.errors };
  const errors = [...payloadRes.errors], b = /** @type {Record<string, any>} */ (bundle), att = b.qualificationAttestation;
  if (!(allowSynthetic && b.isSyntheticSelfTest === true && att === undefined)) {
    if (att === undefined || att === null) errors.push('Missing qualificationAttestation.');
    else if (typeof att !== 'object' || Array.isArray(att)) errors.push('Invalid qualificationAttestation.');
    else {
      if (typeof b.packageName !== 'string' || !b.packageName.trim() || att.schemaVersion !== 1 || att.packageName !== b.packageName || att.packageVersion !== b.packageVersion || att.packageTarballSha256 !== b.packageTarballSha256 || att.interactiveTerminalVerified !== true || att.payloadSha256 !== payloadRes.payloadSha256 || typeof att.harnessScriptSha256 !== 'string' || !HEX_64_RE.test(att.harnessScriptSha256) || REPEATED_HEX_64_RE.test(att.harnessScriptSha256)) {
        errors.push('qualificationAttestation field mismatch.');
      }
      if (typeof options?.expectedHarnessScriptSha256 === 'string' && att.harnessScriptSha256 !== options.expectedHarnessScriptSha256) errors.push('harnessScriptSha256 mismatch.');
      const core = { schemaVersion: 1, packageName: att.packageName, packageVersion: att.packageVersion, packageTarballSha256: att.packageTarballSha256, harnessScriptSha256: att.harnessScriptSha256, interactiveTerminalVerified: true, payloadSha256: att.payloadSha256 };
      if (att.attestationDigest !== sha256Hex(Buffer.from(canonicalizeJcs(core), 'utf8'))) errors.push('attestationDigest mismatch.');
      if (att.publicKeyPem !== expectedPublicKeyPem) errors.push(expectedPublicKeyPem === TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM ? 'qualificationAttestation.publicKeyPem does not match the trusted operator key (TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM).' : 'publicKeyPem mismatch.');
      if (typeof att.signatureBase64 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(att.signatureBase64)) errors.push('signatureBase64 malformed.');
      else {
        const sigBuf = Buffer.from(att.signatureBase64, 'base64'), signed = Buffer.from(canonicalizeJcs({ ...core, attestationDigest: att.attestationDigest }), 'utf8');
        let ok = false;
        try { ok = sigBuf.length === 64 && sigBuf.toString('base64') === att.signatureBase64 && crypto.verify(null, signed, expectedPublicKeyPem, sigBuf) === true; } catch { ok = false; }
        if (!ok) errors.push('qualificationAttestation Ed25519 signature verification failed.');
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validates a MissionSpec v1 six-client qualification evidence bundle against the pinned production operator key.
 * @param {unknown} bundle
 * @returns {{ valid: boolean; errors: string[] }}
 */
export function verifyQualificationBundle(bundle, options = {}) {
  return verifyQualificationBundleWithTrustAnchor(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, bundle, {
    allowSynthetic: options?.allowSynthetic === true,
    requireProductionAttestation: options?.requireProductionAttestation === true,
    expectedHarnessScriptSha256: options?.expectedHarnessScriptSha256,
  });
}

/**
 * Generates a deterministic synthetic qualification bundle for self-testing the verifier.
 */
export function createSyntheticQualificationBundle() {
  const revision = 'a'.repeat(64);
  const countNotesHash = 'b'.repeat(64);

  /** @type {Record<string, { build: string }>} */
  const clients = {};
  /** @type {Record<string, any>} */
  const e2e1RepeatInit = {};
  /** @type {Record<string, any>} */
  const e2e2ExistingRepo = {};

  for (const clientId of REQUIRED_CLIENTS) {
    clients[clientId] = { build: '1.0.0-qualified' };
    e2e1RepeatInit[clientId] = {
      outcome: 'passed',
      revision,
      attemptId: crypto.randomUUID(),
      archived: true,
      a14PreservedEditedSkill: true,
    };
    e2e2ExistingRepo[clientId] = {
      outcome: 'passed',
      revision,
      countNotesBaselineHash: countNotesHash,
      countNotesFinalHash: countNotesHash,
      canonicalCapability: 'notes',
      externalRunnerCalls: 0,
    };
  }

  /** @type {Record<string, any>} */
  const desktopLookup = {};
  /** @type {Record<string, any>} */
  const adapterQualification = {};
  for (const desktopId of DESKTOP_CLIENTS) {
    desktopLookup[desktopId] = {
      beforeArchive: { outcome: 'passed', repoMutations: 0 },
      afterArchive: { outcome: 'passed', repoMutations: 0 },
    };
    adapterQualification[desktopId] = {
      A22: 'passed',
      A27: 'passed',
      A31: 'passed',
      A38: 'passed',
      A58: 'passed',
      A63: 'passed',
    };
  }

  /** @type {Record<string, any>} */
  const directedHandoffs = {};
  for (const spec of EXPECTED_DIRECTED_HANDOFFS) {
    directedHandoffs[spec.id] = {
      senderClient: spec.senderClient,
      receiverClient: spec.receiverClient,
      senderGeneration: 1,
      receiverGeneration: 2,
      handoffRef: Buffer.from(JSON.stringify({ id: spec.id, gen: 1 })).toString('base64url'),
      shutdownReceiptId: crypto.randomUUID(),
      indexLayerMatched: true,
      workingLayerMatched: true,
      reopenedSenderWrites: 0,
    };
  }

  return enrichSynth({
    schemaVersion: 1,
    packageVersion: '0.1.0',
    packageTarballSha256: 'c'.repeat(64),
    nodeVersion: process.version,
    os: `${process.platform}-${process.arch}`,
    clients,
    journeys: {
      e2e1RepeatInit,
      e2e2ExistingRepo,
      desktopLookup,
    },
    adapterQualification,
    directedHandoffs,
    roundTripA34: {
      hops: [
        { client: 'copilot-app', generation: 1 },
        { client: 'chatgpt-desktop', generation: 2 },
        { client: 'claude-desktop', generation: 3 },
        { client: 'copilot-app', generation: 4 },
      ],
      checkRunPassed: true,
      archived: true,
    },
  });
}

const enrichSynth = (b) => {
  const executionMode = 'cli-adapter-simulation';
  for (const cid of REQUIRED_CLIENTS) {
    b.clients[cid] = { build: 'unobserved', executionMode, hostObservation: { installed: false, observedBuild: null } };
    Object.assign(b.journeys.e2e1RepeatInit[cid], { executionMode, headlessApproveRejected: true, cleanRepeatInitByteChanges: 0 });
    Object.assign(b.journeys.e2e2ExistingRepo[cid], { executionMode, headlessApproveRejected: true, directExecVerified: true });
  }
  for (const did of DESKTOP_CLIENTS) {
    Object.assign(b.journeys.desktopLookup[did], { executionMode });
    b.journeys.desktopLookup[did].beforeArchive.healthyAndDamagedVerified = true;
    b.journeys.desktopLookup[did].afterArchive.healthyAndDamagedVerified = true;
    Object.assign(b.adapterQualification[did], { executionMode, a31CheckoutStoppedGrant: 'passed', a38CheckoutInUseGuard: 'passed', a58DesktopAdapterChallenge: 'passed', a63InvalidShutdownProofRejected: 'passed' });
  }
  for (const s of EXPECTED_DIRECTED_HANDOFFS) Object.assign(b.directedHandoffs[s.id], { executionMode, headlessApproveRejected: true, staleWriterErrorCode: 'WRITER_STALE' });
  Object.assign(b.roundTripA34, { executionMode, headlessApproveRejected: true });
  for (const h of b.roundTripA34.hops) h.stagedAndUnstagedVerified = true;
  return Object.assign(b, {
    isSyntheticSelfTest: true, executionMode, packageName: '@msn-control/missionspec',
    sourceWorktreeId: '00000000-0000-4000-8000-000000000001',
    sourceCheckout: { kind: 'branch', ref: 'refs/heads/develop' },
    headOid: '0123456789abcdef0123456789abcdef01234567',
    packageJsonSha256: sha256Hex('synthetic-package-json'),
    reapprovalAndArchiveRecovery: { outcome: 'passed', executionMode, headlessApproveRejected: true, initialRevision: 'a'.repeat(64), reapprovedRevision: 'd'.repeat(64), staleRevisionRejected: true, historyPreserved: true, interruptedArchiveRecovered: true, archived: true },
  });
};
function loadAndVerifyQualificationBundleWithTrustAnchor(expectedPublicKeyPem, realRoot, relPosixPath = 'docs/qualification/v1-qualification-bundle.json', options = {}) {
  validateStrictRelativePosixPath(relPosixPath);
  const inSt = fs.lstatSync(realRoot);
  if (inSt.isSymbolicLink() || !inSt.isDirectory()) throw new Error(`Invalid root "${realRoot}".`);
  const root = fs.realpathSync.native(realRoot), rootSt = fs.lstatSync(root);
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) throw new Error(`Invalid root "${root}".`);
  const { bytes: bundleBytes, sha256: bundleSha256 } = readRegularNonSymlinkWorktreeFile(root, relPosixPath, options?.allowedPrefix !== undefined ? options.allowedPrefix : 'docs/qualification');
  const { sha256: harnessSha256 } = readRegularNonSymlinkWorktreeFile(root, 'scripts/run-qualification.mjs', 'scripts');
  const { sha256: pkgJsonSha256 } = readRegularNonSymlinkWorktreeFile(root, 'package.json');
  if (typeof options?.expectedHarnessScriptSha256 === 'string' && options.expectedHarnessScriptSha256 !== harnessSha256) throw new Error('expectedHarnessScriptSha256 mismatch.');
  const bundle = parseStrictJson(bundleBytes.toString('utf8'), relPosixPath);
  const verification = verifyQualificationBundleWithTrustAnchor(expectedPublicKeyPem, bundle, { requireProductionAttestation: true, expectedHarnessScriptSha256: harnessSha256 });
  if (bundle?.packageJsonSha256 !== pkgJsonSha256) verification.errors.push(`Bundle packageJsonSha256 (${String(bundle?.packageJsonSha256)}) does not match package.json (${pkgJsonSha256}).`);
  verification.valid = verification.errors.length === 0;
  if (!verification.valid) throw Object.assign(new Error(`Qualification bundle verification failed: ${verification.errors.join('; ')}`), { verification });
  return { bundleBytes, bundleSha256, bundle, verification };
}
export function loadAndVerifyQualificationBundle(realRoot, relPosixPath = 'docs/qualification/v1-qualification-bundle.json', options = {}) {
  return loadAndVerifyQualificationBundleWithTrustAnchor(TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM, realRoot, relPosixPath, { allowedPrefix: options?.allowedPrefix, expectedHarnessScriptSha256: options?.expectedHarnessScriptSha256 });
}
export function createTestOnlyQualificationBundleVerifier(testPublicKeyPem) {
  const sameAnchor = 'Test-only verifier must not use the production operator trust anchor';
  if (typeof testPublicKeyPem !== 'string' || !testPublicKeyPem.trim() || testPublicKeyPem.trim() === TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM.trim()) throw new Error(sameAnchor);
  let key;
  try { key = crypto.createPublicKey(testPublicKeyPem); } catch (err) { throw new Error(`Invalid test Ed25519 key: ${err instanceof Error ? err.message : String(err)}`); }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Test-only verifier requires Ed25519.');
  if (String(key.export({ type: 'spki', format: 'pem' })).trim() === TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM.trim()) throw new Error(sameAnchor);
  return Object.freeze({
    verifyBundle: (bundle, o = {}) => verifyQualificationBundleWithTrustAnchor(testPublicKeyPem, bundle, { allowSynthetic: o?.allowSynthetic === true, requireProductionAttestation: o?.requireProductionAttestation === true, expectedHarnessScriptSha256: o?.expectedHarnessScriptSha256 }),
    loadAndVerifyBundle: (r, p = 'docs/qualification/v1-qualification-bundle.json', o = {}) => loadAndVerifyQualificationBundleWithTrustAnchor(testPublicKeyPem, r, p, { allowedPrefix: o?.allowedPrefix, expectedHarnessScriptSha256: o?.expectedHarnessScriptSha256 }),
    incorporateSignature: (req, sig, o = {}) => incorporateQualificationSignatureWithTrustAnchor(testPublicKeyPem, req, sig, { expectedHarnessScriptSha256: o?.expectedHarnessScriptSha256 }),
  });
}

const TAR_OCTAL_FIELD_RE = /^\s*[0-7]+[\0 ]*$/;
const TAR_ALLOWED_PAX_KEYS = new Set(['path', 'atime', 'mtime', 'ctime']);
const TAR_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TAR_UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

export function validateAndParseNpmTarballSync(tarballBytes) {
  if (!Buffer.isBuffer(tarballBytes) && !(tarballBytes instanceof Uint8Array)) throw new Error('Invalid tarball bytes.');
  let tar;
  try { tar = zlib.gunzipSync(tarballBytes, { maxOutputLength: 64 * 1024 * 1024 }); } catch { throw new Error('Invalid tarball gzip stream.'); }
  if (tar.length < 1024 || tar.length % 512 !== 0) throw new Error('Invalid ustar archive length.');
  const decodeUtf8 = (b) => { try { return TAR_UTF8_STRICT.decode(b); } catch { throw new Error('Invalid UTF-8 in tarball.'); } };
  const cutNul = (b) => { const idx = b.indexOf(0); return decodeUtf8(idx === -1 ? b : b.subarray(0, idx)); };
  const parseOctal = (b) => {
    const raw = b.toString('ascii');
    if ((b[0] & 0x80) !== 0 || !TAR_OCTAL_FIELD_RE.test(raw)) throw new Error('Invalid tar octal field.');
    return Number.parseInt(raw.replace(/\0.*$/, '').trim(), 8);
  };
  const seenPaths = new Map(), ancestorDirs = new Set(), entries = [];
  let manifestBytes = null, pendingPax = null, sawZeroEof = false;
  for (let off = 0; off < tar.length; ) {
    const hdr = tar.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) {
      if (pendingPax !== null || tar.length - off < 1024 || !tar.subarray(off).every((b) => b === 0)) throw new Error('Invalid tar EOF block.');
      sawZeroEof = true; break;
    }
    let chkSum = 0;
    for (let i = 0; i < 512; i++) chkSum += i >= 148 && i < 156 ? 0x20 : hdr[i];
    if (chkSum !== parseOctal(hdr.subarray(148, 156))) throw new Error('Tar checksum mismatch.');
    if (hdr.subarray(257, 262).toString('ascii') !== 'ustar') throw new Error('Missing ustar magic.');
    const mode = parseOctal(hdr.subarray(100, 108)), size = parseOctal(hdr.subarray(124, 136)), dataStart = off + 512, nextOff = dataStart + Math.ceil(size / 512) * 512;
    if (!Number.isSafeInteger(size) || size < 0 || nextOff > tar.length) throw new Error('Truncated tar entry.');
    const entryBytes = tar.subarray(dataStart, dataStart + size), typeflag = hdr[156] === 0 ? '\0' : String.fromCharCode(hdr[156]);
    if (typeflag === 'g' || !hdr.subarray(157, 257).every((b) => b === 0)) throw new Error(`Unsupported tar header "${typeflag}".`);
    if (typeflag === 'x') {
      if (pendingPax !== null || size === 0) throw new Error('Invalid PAX header.');
      const seenKeys = new Set();
      let pos = 0, paxPath;
      while (pos < entryBytes.length) {
        const sp = entryBytes.indexOf(0x20, pos), lenText = sp > pos ? entryBytes.subarray(pos, sp).toString('ascii') : '';
        const recLen = /^[1-9][0-9]*$/.test(lenText) ? Number.parseInt(lenText, 10) : 0;
        if (!Number.isSafeInteger(recLen) || recLen <= sp - pos + 3 || pos + recLen > entryBytes.length || entryBytes[pos + recLen - 1] !== 0x0a) throw new Error('Malformed PAX record.');
        const kv = decodeUtf8(entryBytes.subarray(sp + 1, pos + recLen - 1)), eq = kv.indexOf('=');
        if (eq <= 0) throw new Error('Malformed PAX record.');
        const key = kv.slice(0, eq);
        if (!TAR_ALLOWED_PAX_KEYS.has(key) || seenKeys.has(key)) throw new Error(`Unsupported PAX key "${key}".`);
        seenKeys.add(key);
        if (key === 'path') paxPath = kv.slice(eq + 1);
        pos += recLen;
      }
      pendingPax = { hasPath: paxPath !== undefined, path: paxPath };
      off = nextOff; continue;
    }
    if (typeflag !== '0' && typeflag !== '\0' && typeflag !== '5') throw new Error(`Unsupported tar entry typeflag "${typeflag}".`);
    const isDir = typeflag === '5';
    if (isDir && size !== 0) throw new Error('Directory tar entry must be empty.');
    const rawName = cutNul(hdr.subarray(0, 100)), rawPrefix = cutNul(hdr.subarray(345, 500));
    let entryPath = pendingPax !== null && pendingPax.hasPath ? pendingPax.path : (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    pendingPax = null;
    if (!entryPath || entryPath.includes('\0') || entryPath.includes('\\') || entryPath.includes('//') || entryPath.startsWith('/') || (!isDir && entryPath.endsWith('/'))) throw new Error(`Invalid tar path "${entryPath}".`);
    if (isDir && entryPath.endsWith('/')) entryPath = entryPath.slice(0, -1);
    if (isDir ? entryPath !== 'package' && !entryPath.startsWith('package/') : !entryPath.startsWith('package/')) throw new Error(`Invalid tar path "${entryPath}".`);
    const segments = entryPath.split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new Error(`Invalid tar path "${entryPath}".`);
    const pathKey = entryPath.toLowerCase();
    if (seenPaths.has(pathKey) || (!isDir && ancestorDirs.has(pathKey))) throw new Error(`Duplicate ${entryPath} entry in tarball.`);
    for (let i = 1; i < segments.length; i++) {
      const anc = segments.slice(0, i).join('/').toLowerCase();
      if (seenPaths.get(anc) === 'file') throw new Error(`Conflicting tar hierarchy at "${entryPath}".`);
      ancestorDirs.add(anc);
    }
    seenPaths.set(pathKey, isDir ? 'dir' : 'file');
    if (!isDir && entryPath === 'package/package.json') manifestBytes = entryBytes;
    entries.push({ isDir, relPath: entryPath, mode: isDir ? mode & 0o777 : (mode & 0o111) !== 0 ? 0o755 : 0o644, data: isDir ? null : Buffer.from(entryBytes) });
    off = nextOff;
  }
  if (!sawZeroEof || pendingPax !== null) throw new Error('Invalid tar trailer.');
  if (manifestBytes === null) throw new Error('Missing package/package.json in tarball.');
  const manifest = parseStrictJson(decodeUtf8(manifestBytes), 'package/package.json');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || typeof manifest.name !== 'string' || !manifest.name.trim() || typeof manifest.version !== 'string' || !TAR_SEMVER_RE.test(manifest.version)) {
    throw new Error('Invalid package/package.json in tarball.');
  }
  return { manifest, entries };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const arg = process.argv[2];
  if (arg === '--self-test') {
    const bundle = createSyntheticQualificationBundle();
    const res = verifyQualificationBundle(bundle, { allowSynthetic: true });
    if (!res.valid) {
      process.stderr.write(`Self-test failed: ${res.errors.join('; ')}\n`);
      process.exit(1);
    }
    const mkHdr = (name, size, type = '0') => {
      const h = Buffer.alloc(512, 0);
      h.write(name, 0, 100, 'utf8');
      h.write('0000644\0', 100, 8, 'ascii');
      for (const off of [108, 116]) h.write('0000000\0', off, 8, 'ascii');
      h.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
      h.write('00000000000\0', 136, 12, 'ascii');
      h.fill(0x20, 148, 156);
      h.write(type, 156, 1, 'ascii');
      h.write('ustar\x0000', 257, 8, 'ascii');
      let s = 0;
      for (const b of h) s += b;
      h.write(`${s.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
      return h;
    };
    const pkgBytes = Buffer.from('{"name":"@msn-control/missionspec","version":"0.1.0"}\n');
    const padPkg = Buffer.alloc(512 - (pkgBytes.length % 512), 0);
    const validTgz = zlib.gzipSync(
      Buffer.concat([mkHdr('package/package.json', pkgBytes.length), pkgBytes, padPkg, Buffer.alloc(1024, 0)]),
    );
    const parsedTar = validateAndParseNpmTarballSync(validTgz);
    if (parsedTar.manifest.name !== '@msn-control/missionspec' || parsedTar.entries.length !== 1) {
      throw new Error('Tarball self-test failed on valid archive.');
    }
    let rejectedNoEof = false;
    try {
      validateAndParseNpmTarballSync(
        zlib.gzipSync(Buffer.concat([mkHdr('package/package.json', pkgBytes.length), pkgBytes, padPkg])),
      );
    } catch {
      rejectedNoEof = true;
    }
    if (!rejectedNoEof) throw new Error('Tarball self-test failed to reject missing EOF trailer.');
    process.stdout.write(
      JSON.stringify({ ok: true, mode: 'self-test', verifiedHandoffs: 12 }) + '\n',
    );
    process.exit(0);
  }

  if (!arg) {
    process.stderr.write(
      'Usage: node scripts/verify-qualification-bundle.mjs <bundle.json | --self-test>\n',
    );
    process.exit(2);
  }

  try {
    loadAndVerifyQualificationBundle(fs.realpathSync.native(defaultRepoRoot), arg);
    process.stdout.write(JSON.stringify({ ok: true, errors: [] }, null, 2) + '\n');
  } catch (err) {
    const errors =
      err &&
      typeof err === 'object' &&
      'verification' in err &&
      Array.isArray(err.verification?.errors)
        ? err.verification.errors
        : [err instanceof Error ? err.message : String(err)];
    process.stderr.write(JSON.stringify({ ok: false, errors }, null, 2) + '\n');
    process.exit(1);
  }
}
