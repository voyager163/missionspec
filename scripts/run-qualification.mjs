import { Buffer } from 'node:buffer';
import { ChildProcess, execFileSync, spawnSync as esmSpawnSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { TextDecoder, promisify } from 'node:util';
import * as zlib from 'node:zlib';
const qualificationFd3TokenEnv = 'COPILOT_QUALIFICATION_FD3_TOKEN';
const isAnonymousQualificationFd3 = (stat, fd = 3, { platform = process.platform, uid = process.getuid?.(), readlink = fs.readlinkSync, readFile = fs.readFileSync } = {}) => {
  if (!stat) return false;
  if (platform === 'win32' && (stat.mode & 61440) === 4096) return true;
  if (!stat.isFIFO() && !stat.isSocket()) return false;
  if (stat.isSocket() && ((uid !== void 0 && stat.uid !== uid) || (stat.nlink !== 0 && stat.nlink !== 1))) return false;
  if (platform !== 'linux') return true; /*! Linux socketpairs may expose nlink 1; proc links distinguish named descriptors. */
  const optional = (fn) => {
    try {
      return fn();
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EINVAL'].includes(error?.code)) return null;
      throw error;
    }
  };
  const link = optional(() => readlink(`/proc/self/fd/${fd}`));
  if (link !== null) {
    const match = /^(pipe|socket):\[(\d+)\]$/.exec(link);
    if (!match || (stat.isFIFO() ? match[1] !== 'pipe' : match[1] !== 'socket') || match[2] !== String(stat.ino)) return false;
  }
  if (stat.isSocket()) {
    const unix = optional(() => readFile('/proc/net/unix', 'utf8'));
    if (unix !== null)
      for (const line of unix.split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields[6] === String(stat.ino) && fields.slice(7).join(' ')) return false;
      }
  }
  return true;
};
const readQualificationFd3Manifest = async (fd = 3, expectedToken = pEnv[qualificationFd3TokenEnv]) => {
  let stat;
  try {
    stat = fstat(fd);
  } catch {
    fail(`Missing fd ${fd}.`);
  }
  if (!isAnonymousQualificationFd3(stat, fd)) {
    cl0(fd);
    fail(
      `Snapshot fd ${fd} must be an anonymous OS pipe.${
        process.platform === 'win32'
          ? ` (fifo=${stat.isFIFO()}, socket=${stat.isSocket()}, char=${stat.isCharacterDevice?.()}\
, file=${stat.isFile()}, nlink=${stat.nlink}, ino=${stat.ino}, mode=${stat.mode})`
          : ''
      }`,
    );
  }
  let raw = '';
  if (stat.isFIFO() || process.platform === 'win32') {
    try {
      raw = u8d.decode(fs.readFileSync(fd));
    } catch {
      fail(`Invalid snapshot pipe on fd ${fd}.`);
    } finally {
      cl0(fd);
    }
  } else {
    const { Socket } = cRq('node:net');
    raw = await new Promise((resolve, reject) => {
      let socket;
      try {
        socket = new Socket({ fd, readable: true, writable: false });
      } catch (error) {
        cl0(fd);
        reject(error);
        return;
      }
      const chunks = [];
      let end = false,
        error = socket.remoteAddress || socket.localAddress || oKs(socket.address() || {}).length ? new Error(`Bad fd ${fd}.`) : null;
      if (error) socket.destroy();
      socket.on('data', (chunk) => chunks.push(chunk));
      socket.once('error', (e) => {
        error ??= e;
        socket.destroy();
      });
      socket.once('end', () => {
        end = true;
        socket.destroy();
      });
      socket.once('close', () => {
        if (error || !end) reject(error ?? new Error(`EOF fd ${fd}.`));
        else {
          try {
            resolve(u8d.decode(Buffer.concat(chunks)));
          } catch (e) {
            reject(e);
          }
        }
      });
    });
  }
  try {
    fstat(fd);
    fail(`fd ${fd} open`);
  } catch (error) {
    must(error?.code === 'EBADF');
  }
  const envelope = sJs(raw, 'manifest');
  must(
    isO(envelope) && oKs(envelope).length === 2 && 'manifest' in envelope && typeof envelope.fd3Token === 'string' && /^[0-9a-f]{64}$/.test(envelope.fd3Token) && envelope.fd3Token === expectedToken && isO(envelope.manifest),
    `Invalid snapshot fd ${fd} token or manifest.`,
  );
  return envelope.manifest;
};
const handoffLayerPath = (rel) => rel !== '.missionspec' && !rel.startsWith('.missionspec/');
const handoffBytesEqual = (a, b) => (a === null ? b === null : b !== null && Buffer.compare(a, b) === 0);
const handoffEntriesEqual = (a, b, equal) => a.size === b.size && [...a].every(([k, v]) => b.has(k) && equal(v, b.get(k)));
const handoffWorkingBytes = (root, rel) => {
  const abs = wtP(root, rel),
    st = ls0(abs);
  if (!st) return { kind: 'absent', mode: null, bytes: null };
  if (isSym(st)) return { kind: 'symlink', mode: '120000', bytes: tBf(fs.readlinkSync(abs)) };
  if (st.isFile()) return { kind: 'regular', mode: st.mode & 64 ? '100755' : '100644', bytes: rBy(root, rel) };
  return { kind: 'special', mode: st.mode.toString(8), bytes: null };
};
const captureHandoffLayers = (root) => {
  const index = new Map(),
    paths = new Set(),
    untracked = new Map();
  const indexRaw = gSy(root, ['ls-files', '--stage', '-z']);
  for (const rec of utf8(indexRaw).split('\0').filter(Boolean)) {
    const tab = rec.indexOf('	');
    must(tab > 0);
    const [mode, oid, stage] = rec.slice(0, tab).split(' '),
      rel = rec.slice(tab + 1);
    if (!handoffLayerPath(rel)) continue;
    paths.add(rel);
    const bytes = mode === '160000' ? null : gSy(root, ['cat-file', 'blob', oid]);
    if (!index.has(rel)) index.set(rel, []);
    index.get(rel).push({ mode, oid, stage, bytes });
  }
  for (const rec of index.values()) rec.sort((a, b) => a.stage.localeCompare(b.stage));
  const untrackedRaw = gSy(root, [
    'ls-f\
iles',
    '--others',
    '--exclude-standard',
    '-z',
  ]);
  for (const rel of utf8(untrackedRaw)
    .split('\0')
    .filter((rel2) => rel2 && handoffLayerPath(rel2))) {
    paths.add(rel);
    untracked.set(rel, handoffWorkingBytes(root, rel));
  }
  const working = new Map([...paths].sort().map((rel) => [rel, untracked.get(rel) ?? handoffWorkingBytes(root, rel)]));
  const untrackedDigest = sh2(jcs([...untracked].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([rel, item]) => [rel, item.kind, item.mode, item.bytes === null ? null : sh2(item.bytes)])));
  return { index, indexRaw, working, untrackedDigest };
};
const compareHandoffLayers = (sender, receiver) => {
  const indexLayerMatched =
    handoffBytesEqual(sender.indexRaw, receiver.indexRaw) &&
    handoffEntriesEqual(sender.index, receiver.index, (a, b) => a.length === b.length && a.every((x, i) => x.mode === b[i].mode && x.oid === b[i].oid && x.stage === b[i].stage && handoffBytesEqual(x.bytes, b[i].bytes)));
  const workingLayerMatched = handoffEntriesEqual(sender.working, receiver.working, (a, b) => a.kind === b.kind && a.mode === b.mode && handoffBytesEqual(a.bytes, b.bytes)) && sender.untrackedDigest === receiver.untrackedDigest;
  return { indexLayerMatched, workingLayerMatched };
};
const validateHandoffLayers = (sender, receiver) => {
  const matched = compareHandoffLayers(sender, receiver);
  must(matched.indexLayerMatched && matched.workingLayerMatched, 'Handoff index, working-tree bytes, or untracked digest drifted.');
  return matched;
};
const canonicalSignatureRequest = (request, harnessSha) => mSR(request, { harnessScriptSha256: harnessSha });
const signatureRequestCanonicalSha = (request, harnessSha) => sh2(jcs(canonicalSignatureRequest(request, harnessSha)));
const completedRequestRel = (sha) => `${RTD}/completed-qualification-signing-requests/${sha}.json`;
const completedReceiptRel = (sha) => `${RTD}/completed-qualification-signing-receipts/${sha}.json`;
const completedRequestBytes = (root, sha) => {
  if (!h6P(sha) || !hRl(root, completedRequestRel(sha), RTD)) return null;
  const bytes = rBy(root, completedRequestRel(sha), RTD);
  must(sh2(bytes) === sha, 'Completed qualification request SHA-256 mismatch.');
  return bytes;
};
const rememberQualificationRecord = (root, rel, bytes, validate) => {
  if (!hRl(root, rel, RTD)) wBf(root, rel, bytes, RTD, 384, false, true);
  else validate(rBy(root, rel, RTD));
  flushQualificationTarget(root, rel, RTD);
  /*! The record directory entry lives in the runtime parent. */
  pnD(root, RTD, RTD, (fd) => fsJ(fd, '.'));
};
const rememberQualificationRequest = (root, sha, bytes) => {
  must(h6P(sha) && sh2(bytes) === sha);
  rememberQualificationRecord(root, completedRequestRel(sha), bytes, (existing) => must(sh2(existing) === sha, 'Completed qualification request SHA-256 mismatch.'));
};
const rememberQualificationReceipt = (root, requestSha, canonicalSha, bundleSha) => {
  must(h6P(requestSha) && h6P(canonicalSha) && h6P(bundleSha));
  const rel = completedReceiptRel(requestSha),
    receipt = v1({ requestSha256: requestSha, requestCanonicalSha256: canonicalSha, bundleSha256: bundleSha });
  rememberQualificationRecord(root, rel, tBf(jDc(receipt)), (existing) => must(jcs(pJs(utf8(existing), rel)) === jcs(receipt), 'Completed qualification receipt mismatch.'));
};
const completedQualificationReceipt = (root, sha) => {
  if (!h6P(sha) || !hRl(root, completedReceiptRel(sha), RTD)) return null;
  const rel = completedReceiptRel(sha),
    receipt = pJs(utf8(rBy(root, rel, RTD)), rel);
  must(isO(receipt) && receipt.schemaVersion === 1 && receipt.requestSha256 === sha && h6P(receipt.requestCanonicalSha256) && h6P(receipt.bundleSha256), 'Invalid completed qualification receipt.');
  return receipt;
};
const finalizeQualificationSignature = (root, requestSha, canonicalSha, bundleSha, liveRequest = null) => {
  const completed = liveRequest ?? completedRequestBytes(root, requestSha);
  if (completed !== null) rememberQualificationRequest(root, requestSha, completed);
  rememberQualificationReceipt(root, requestSha, canonicalSha, bundleSha);
  /*! An interrupted unlink may already be absent; its parent must still be flushed. */
  if (!rmR(root, RQF, RTD, true)) flushQualificationTarget(root, RQF, RTD);
};
const signatureRequestRawMatches = (request, rawSha, harnessSha) => {
  const reconstructed = canonicalSignatureRequest(request, harnessSha),
    compact = JSON.stringify(reconstructed),
    pretty = JSON.stringify(reconstructed, null, 2);
  return [
    jDc(reconstructed),
    pretty,
    compact,
    `${compact}
`,
    `${pretty}\r
`,
    `${compact}\r
`,
    pretty.replace(/\n/g, '\r\n'),
    `${pretty.replace(/\n/g, '\r\n')}\r
`,
    jcs(reconstructed),
    `${jcs(reconstructed)}
`,
  ].some((bytes) => sh2(bytes) === rawSha);
};
const installedQualificationSignature = (root, live, key, harnessSha, signature, expectedSha, journal) => {
  must(hRl(root, BDF, QDR), 'No unsigned qualification signing request or recovered bundle.');
  const bytes = rBy(root, BDF, QDR),
    signed = cSg(bytes, harnessSha, key);
  cLP(root, live, signed, journal);
  if (journal) {
    must(journal.phase === 'committing' && sh2(bytes) === journal.nextSha256, 'Recovered qualification bundle SHA-256 mismatch.');
    if (expectedSha !== void 0) must(expectedSha === journal.requestSha256, 'Signature recovery request SHA-256 mismatch.');
    if (journal.requestCanonicalSha256 !== void 0) {
      must(signatureRequestCanonicalSha(signed, harnessSha) === journal.requestCanonicalSha256, 'Signature recovery request canonical SHA-256 mismatch.');
    }
  } else if (expectedSha !== void 0) {
    const completed = completedRequestBytes(root, expectedSha);
    const receipt = completedQualificationReceipt(root, expectedSha);
    if (completed !== null) {
      const unsigned = pJs(utf8(completed), RQF);
      cLP(root, live, unsigned);
      must(
        jcs(unsigned) === jcs(canonicalSignatureRequest(signed, harnessSha)),
        'Signature recovery r\
equest payload mismatch for completed bundle.',
      );
    } else if (receipt) {
      must(receipt.bundleSha256 === sh2(bytes) && receipt.requestCanonicalSha256 === signatureRequestCanonicalSha(signed, harnessSha), 'Completed qualification receipt mismatch.');
    } else must(signatureRequestRawMatches(signed, expectedSha, harnessSha), 'Signature recovery request SHA-256 mismatch for completed bundle.');
  }
  must(qAt(signed).signatureBase64 === signature, 'Qualification signature does not match recovered bundle.');
  return signed;
};
const validateSignatureRequest = (root, live, journal, harnessSha, key) => {
  must(h6P(journal.requestSha256), 'Invalid signature recovery request SHA-256.');
  must(h6P(journal.nextSha256) && (journal.priorSha256 === null || h6P(journal.priorSha256)), 'Invalid signature recovery journal hashes.');
  if (journal.requestCanonicalSha256 !== void 0) must(h6P(journal.requestCanonicalSha256), 'Invalid signature recovery request canonical SHA-256.');
  const liveCompleted = journal.phase === 'committing' && hRl(root, BDF, QDR) && sRl(root, BDF, QDR) === journal.nextSha256;
  const request = hRl(root, RQF, RTD) ? rBy(root, RQF, RTD) : liveCompleted ? completedRequestBytes(root, journal.requestSha256) : null;
  if (request !== null) {
    must(sh2(request) === journal.requestSha256, 'Signature recovery request SHA-256 mismatch.');
    if (journal.phase !== 'committing') {
      if (journal.requestCanonicalSha256 !== void 0) {
        must(signatureRequestCanonicalSha(pJs(utf8(request), RQF), harnessSha) === journal.requestCanonicalSha256, 'Signature recovery request canonical SHA-256 mismatch.');
      }
      return;
    }
  } else {
    must(liveCompleted, 'Signature recovery request is absent before bundle completion.');
  }
  const stagedRel = journal.entries?.[0]?.stagingRelPath;
  const staged = stagedRel && hRl(root, stagedRel, RTD) ? rBy(root, stagedRel, RTD) : null;
  if (staged !== null) must(sh2(staged) === journal.nextSha256, 'Signature recovery staged bundle SHA-256 mismatch.');
  const liveBundle = hRl(root, BDF, QDR) && sRl(root, BDF, QDR) === journal.nextSha256 ? rBy(root, BDF, QDR) : null;
  const bundle = staged ?? liveBundle;
  must(bundle !== null, 'Signature recovery staged bundle is absent before bundle completion.');
  const signed = cSg(bundle, harnessSha, key);
  cLP(root, live, signed, journal);
  const reconstructed = canonicalSignatureRequest(signed, harnessSha);
  if (journal.requestCanonicalSha256 !== void 0) {
    must(signatureRequestCanonicalSha(signed, harnessSha) === journal.requestCanonicalSha256, 'Signature recovery request canonical SHA-256 mismatch for staged bundle.');
  }
  if (request !== null) {
    const unsigned = pJs(utf8(request), RQF);
    cLP(root, live, unsigned, journal);
    must(jcs(unsigned) === jcs(reconstructed) && isO(qAt(unsigned)) && jcs(qAt(unsigned)) === jcs(qAt(reconstructed)), 'Signature recovery request payload or attestation mismatch for staged bundle.');
    if (journal.requestCanonicalSha256 !== void 0) {
      must(signatureRequestCanonicalSha(unsigned, harnessSha) === journal.requestCanonicalSha256, 'Signature recovery request canonical SHA-256 mismatch.');
    }
    return;
  }
  if (journal.requestCanonicalSha256 !== void 0) return;
  /*! Older journals only stored raw bytes; recognize their writer format and common equivalent line endings. */ must(
    signatureRequestRawMatches(signed, journal.requestSha256, harnessSha),
    'Signature recovery request SHA-256 mismatch for completed bundle.',
  );
};
const resolveQualificationHead = (gitAdminDir, gitCommonDir, read) => {
  const record = (raw) => raw.replace(/\r?\n$/, ''),
    symbolic = (value) => value.startsWith('ref:') ? value.slice(4).replace(/^[ \t]+/, '') : null,
    head = record(read(gitAdminDir, 'HEAD') ?? fail('No HEAD.'));
  if (h4P(lo(head))) return { checkout: { kind: 'detached', oid: lo(head) }, headOid: lo(head) };
  let ref = symbolic(head) ?? fail('Bad HEAD.');
  const checkout = (oid) => (ref.startsWith('refs/heads/') ? { kind: 'branch', ref } : oid ? { kind: 'detached', oid } : fail('Bad HEAD.'));
  for (let depth = 0; depth < 5; depth++) {
    must(ref.startsWith('refs/') && !/[\0-\x20\x7f\\]/.test(ref) && ref.split('/').every((s) => s && s !== '.' && s !== '..') && !ref.includes('..'), `Invalid symbolic ref "${ref}" in HEAD.`);
    const privateRef = /^refs\/(?:bisect|worktree|rewritten)(?:\/|$)/.test(ref);
    const ordered = gitCommonDir === gitAdminDir ? [gitAdminDir] : privateRef ? [gitAdminDir] : [gitCommonDir];
    const packed = (privateRef ? '' : read(gitCommonDir, 'packed-refs') || '')
      .split(/\r?\n/)
      .find((line) => line && !/^[#^]/.test(line) && line.indexOf(' ') > 0 && line.slice(line.indexOf(' ') + 1) === ref);
    if (ordered[0] === gitCommonDir && !read(gitCommonDir, ref) && packed) {
      const oid = lo(packed.slice(0, packed.indexOf(' ')));
      must(
        h4P(oid),
        `Malf\
ormed Git ref content in "${ref}".`,
      );
      return { checkout: checkout(oid), headOid: oid };
    }
    const raw = ordered
      .map((dir) => read(dir, ref))
      .find((item) => item !== null);
    if (raw !== void 0) {
      const value = record(raw), target = symbolic(value);
      if (target !== null) {
        ref = target;
        continue;
      }
      must(h4P(lo(value)), `Malformed Git ref content in "${ref}".`);
      const oid = lo(value);
      return { checkout: checkout(oid), headOid: oid };
    }
    if (packed) {
      const oid = lo(packed.slice(0, packed.indexOf(' ')));
      must(h4P(oid), `Malformed Git ref content in "${ref}".`);
      return { checkout: checkout(oid), headOid: oid };
    }
    return { checkout: checkout(null), headOid: null };
  }
  fail('Symbolic ref indirection limit exceeded.');
};
const resolveQualificationNpm = ({
  platform = process.platform,
  node = NDB,
  envPath = IPH,
  realpath = real,
  stat = fs.statSync,
  access = fs.accessSync,
  outside = (candidate) =>
    [WTR, real(os.tmpdir())].every((root) => {
      const rel = path.relative(root, candidate);
      return !!rel && (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
    }),
} = {}) => {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const nodeBin = realpath(node);
  must(paths.isAbsolute(nodeBin) && stat(nodeBin).isFile(), 'Unable to locate trusted Node executable.');
  const dirs = [
    ...new Set([
      paths.dirname(nodeBin),
      paths.dirname(node),
      ...String(envPath ?? '')
        .split(platform === 'win32' ? ';' : ':')
        .map((dir) => dir.replace(/^"+|"+$/g, ''))
        .filter((dir) => paths.isAbsolute(dir)),
    ]),
  ];
  const candidate = (file, executable = false) => {
    if (!paths.isAbsolute(file) || !outside(file)) return null;
    try {
      const target = realpath(file);
      const info = stat(target);
      if (!outside(target) || !info.isFile()) return null;
      if (platform !== 'win32' && typeof process.getuid === 'function' && typeof info.uid === 'number' && typeof info.mode === 'number' && ((info.uid !== 0 && info.uid !== process.getuid()) || (info.mode & 18) !== 0)) return null;
      if (executable && platform !== 'win32') access(target, fs.constants.X_OK);
      return target;
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error?.code)) return null;
      throw error;
    }
  };
  const cli = (dir) =>
    [paths.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), paths.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), paths.join(dir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
      .map((file) => candidate(file))
      .find(Boolean);
  /*! Resolve npm.cmd to its JS entrypoint instead of executing a Windows shell shim. */ for (const dir of dirs) {
    const script = cli(dir);
    if (script) return { bin: nodeBin, args: [script] };
  }
  for (const dir of dirs) {
    const entry = platform === 'win32' ? paths.join(dir, 'npm.exe') : paths.join(dir, 'npm');
    const target = candidate(entry, true);
    if (!target) continue;
    if (
      paths.basename(target).toLowerCase() ===
      'npm-cli.\
js'
    )
      return { bin: nodeBin, args: [target] };
    if (platform === 'win32' ? paths.basename(target).toLowerCase() === 'npm.exe' : paths.basename(target) === 'npm') return { bin: target, args: [] };
  }
  fail('Unable to locate trusted npm CLI script or executable.');
};
const runQualificationNpm = (args, options = {}, tool = resolveQualificationNpm(), exec = execFileSync) => exec(tool.bin, [...tool.args, ...args], { ...options, shell: false });
const verifySignatureRecoveryControls = async ({ stB, recPub, applyPub, bd, rq, hasJ, jShaOf, th0: th02, reqSha, vPr, priorH, nxD, pkgSha, otherNxD }) => {
  const signed = pJs(nxD, BDF),
    requestBytes = rq.has() ? rq.txt() : jDc(mSR(signed, { harnessScriptSha256: qAt(signed).harnessScriptSha256 }));
  const priorBytes = bd.txt(),
    expected = { requestSha256: reqSha, packageJsonSha256: pkgSha };
  if (!rq.has()) rq.put(requestBytes);
  must(rq.sha() === reqSha);
  const stage = (phase, extra = {}, write = true, next = nxD) => stB(phase, vPr, priorH, 'signed', next, { ...expected, ...extra }, write);
  const rejects = async (c, message) => {
    const bundleSha = bd.sha(),
      journalSha = jShaOf(c.tx),
      requestSha = rq.has() ? rq.sha() : null;
    await th02(recPub, message);
    must(bd.sha() === bundleSha && jShaOf(c.tx) === journalSha && hasJ(c.tx) && (rq.has() ? rq.sha() : null) === requestSha);
    c.journal.retire();
    bd.put(vPr);
    rq.put(requestBytes);
  };
  try {
    let c = stage('prepared');
    rq.put('{"wrong":1}\n');
    await rejects(c, 'request SHA-256 mismatch');
    c = stage('committing', {}, false);
    rq.rm();
    await rejects(c, 'absent before bundle completion');
    c = stage('prepared');
    rq.rm();
    await rejects(c, 'absent before bundle completion');
    c = stage('committing', { requestSha256: sh2('wrong-request') });
    rq.rm();
    await rejects(c, 'request SHA-256 mismatch for completed bundle');
    c = stage('committing', { requestSha256: null });
    await rejects(c, 'Invalid signature recovery request SHA-256');
    c = stage('committing', {}, false, otherNxD);
    await rejects(c, 'request payload or attestation mismatch');
    c = stage('committing', {}, true, otherNxD);
    await rejects(c, 'request payload or attestation mismatch');
    c = stage('committing', {}, false);
    must((await recPub()) === true && !hasJ(c.tx) && !rq.has() && bd.sha() === sh2(nxD));
    rq.put(requestBytes);
    for (const variant of [JSON.stringify(pJs(requestBytes, RQF)), JSON.stringify(pJs(requestBytes, RQF), null, 2).replace(/\n/g, '\r\n'), `${JSON.stringify(pJs(requestBytes, RQF), null, 2)}   \n`]) {
      const raw = rq.put(variant),
        canonical = signatureRequestCanonicalSha(signed, qAt(signed).harnessScriptSha256);
      c = stage('committing', { requestSha256: raw, requestCanonicalSha256: canonical }, false);
      rq.rm();
      bd.put(nxD);
      must((await recPub()) === true && !hasJ(c.tx) && !rq.has() && bd.sha() === sh2(nxD));
      await applyPub(qAt(signed).signatureBase64, raw);
      rq.put(requestBytes);
      bd.put(vPr);
    }
    c = stage('committing');
    rq.rm();
    const completedSha = bd.sha();
    must((await recPub()) === true && !hasJ(c.tx) && !rq.has() && bd.sha() === completedSha);
  } finally {
    if (!rq.has()) rq.put(requestBytes);
    bd.put(priorBytes);
  }
};
const { basename: bn, dirname: dn, join: pj_, posix: px, resolve: rs0 } = path,
  { randomUUID: uuid } = crypto,
  { isArray: isA } = Array,
  { isBuffer: isB } = Buffer,
  { assign, entries: oEn, fromEntries: fEn, keys: oKs } = Object,
  { existsSync: has0, fstatSync: fstat, lstatSync: lstat, readdirSync: lsD } = fs,
  SLF = fileURLToPath(import.meta.url),
  NDB = process.execPath,
  u8d = new TextDecoder('utf-8', { fatal: true }),
  gitUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }),
  pEnv = process.env,
  cwd0_ = () => process.cwd(),
  mGt = (w) => w.missionSpecGitDir,
  qAt = (x) => x?.qualificationAttestation,
  strP = (v) => typeof v === 'string',
  lo = (s) => String(s).toLowerCase(),
  isSym = (st) => !!st?.isSymbolicLink(),
  sp0 = (s) => s.split(' '),
  v1 = (o) => ({ schemaVersion: 1, ...o }),
  OK0 = { expectCode: 0 },
  U8 = { encoding: 'utf8' },
  utf8 = (b) => Buffer.from(b).toString('utf8'),
  mkdir = (p, o) => fs.mkdirSync(p, o),
  rmdir = (p) => fs.rmdirSync(p),
  unlink = (p) => fs.unlinkSync(p),
  chmod = (p, m) => fs.chmodSync(p, m),
  wTx = (p, s) => fs.writeFileSync(p, s, 'utf8'),
  rTx = (p) => fs.readFileSync(p, 'utf8'),
  chdir = (p) => process.chdir(p),
  cl0 = (fd) => {
    if (fd != null)
      try {
        fs.closeSync(fd);
      } catch {
        void 0;
      }
  },
  WEX = '.COM;.EXE;.BAT;.CMD',
  IPH = pEnv.PATH ?? pEnv.Path ?? '',
  IEX = pEnv.PATHEXT ?? pEnv.PathExt ?? WEX,
  FD3F = '--internal-snapshot-fd3',
  PKN = '@msn-control/missionspec',
  PKF = 'package.json',
  DST = 'dist/index.js',
  FMS = 'copilot,codex,claude',
  EXM = 'cli-adapter-simulation',
  MSD = '.missionspec',
  RTD = `${MSD}/.runtime`,
  CHD = `${MSD}/changes`,
  CFF = `${MSD}/config.json`,
  ISP = `${MSD}/specs/installer.json`,
  NSP = `${MSD}/specs/notes.json`,
  MS_GIT = '.git/missionspec',
  WRF = `${MS_GIT}/\
writer.json`,
  WIF = 'worktree-id.json',
  QDR = 'docs/qualification',
  QID = 'qual-bundle',
  CIN = 'repeat-init',
  CBK = 'broken',
  DMG_BEF = 'bef',
  DMG_AFT = 'aft',
  OP_POP = 'pop',
  OP_AMEND = 'amend',
  OP_SEED = 'seed',
  FLG = 'legacy-unsigned',
  FSG = '--incorporate-signature',
  FRQ = '--request-sha256',
  STD = `${RTD}/populate-staging`,
  JRD = `${RTD}/journals`,
  HRF = 'scripts/run-qualification.mjs',
  VRF = 'scripts/verify-qualification-bundle.mjs',
  RQF = `${RTD}/unsigned-qualification-signing-request.json`,
  BDF = `${QDR}/v1-qualification-bundle.json`,
  OP_REQ =
    'w\
rite-signing-request',
  OP_SIG = 'apply-signature',
  qualificationTarget = (op) => {
    if (op === OP_REQ) return { rel: RQF, pfx: RTD };
    if (op === OP_SIG) return { rel: BDF, pfx: QDR };
    fail(`Unsupported qualification journal operation "${op}"; plan mutations require their revision-aware helpers.`);
  },
  OFL = sp0('--no-optional-locks --no-lazy-fetch'),
  OEK = sp0('GIT_OPTIONAL_LOCKS GIT_NO_LAZY_FETCH GIT_CONFIG_NOSYSTEM GIT_CONFIG_GLOBAL GIT_ATTR_NOSYSTEM'),
  [G_OPT, G_LAZY] = OEK,
  OES = new Set(OEK),
  FNT = sp0('clean= smudge= process= required=false').map((s) => `filter.rec.${s}`),
  GAE = sp0('PATH HOME USER LOGNAME SHELL TMPDIR TMP TEMP LANG LC_ALL TERM SYSTEMROOT COMSPEC WINDIR PATHEXT APPDATA LOCALAPPDATA USERPROFILE'),
  IGC = new Set(sp0('status ls-files diff')),
  { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_TRUNC = 0, O_APPEND = 0, O_NOFOLLOW = 0, O_DIRECTORY = 0, X_OK } = fs.constants,
  ORN = O_RDONLY | O_NOFOLLOW,
  DOF = ORN | O_DIRECTORY,
  OXN = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
  CRE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  U4R = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  UAR = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/,
  H4R = /^[0-9a-f]{40}$/,
  H6R = /^[0-9a-f]{64}$/,
  ISW = process.platform === 'win32',
  NGC = ISW ? 'NUL' : '/dev/null',
  SYD = ISW ? 'junction' : 'dir',
  BGE = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: NGC, GIT_ATTR_NOSYSTEM: '1' },
  FSO = new Set(sp0('EINVAL EBADF ENOTSUP EPERM EACCES EISDIR').slice(0, ISW ? 6 : 3)),
  TMM = new Map(),
  STM = new Map(),
  real = fs.realpathSync.native,
  isO = (v) => !!v && typeof v === 'object' && !isA(v),
  h4P = (v) => strP(v) && H4R.test(v),
  h6P = (v) => strP(v) && H6R.test(v),
  ok6 = (v) => h6P(v) && !/^([0-9a-f])\1{63}$/.test(v),
  eqA = (a, b) => isA(a) && a.length === b.length && a.every((v, i) => v === b[i]),
  dIn = (st) => ({ dev: st.dev, ino: st.ino }),
  tBf = (c) => (isB(c) ? c : Buffer.from(String(c), 'utf8')),
  wMd = (o) => ({ executionMode: EXM, ...o }),
  mMg = (s) => `Multiple conflicti\
ng ${s} journals`,
  gJR = (tx) => `journals/${tx}.json`,
  mJR = (tx) => `${JRD}/${tx}.json`,
  mJO = (transactionId, ex0 = {}) => v1({ transactionFormatVersion: 1, transactionId, ...ex0 }),
  dmP = (m) => m === DMG_BEF || m === DMG_AFT,
  fail = (msg) => {
    throw new Error(msg);
  },
  must = (cond, msg = 'Assertion failed.') => {
    if (!cond) throw new Error(msg);
  },
  cCI = (id) => must(strP(id) && CRE.test(id)),
  sh2 = (val) => crypto.hash('sha256', val, 'hex'),
  wEv = async (patch, fn) => {
    const saved = oKs(patch).map((k) => [k, pEnv[k]]);
    assign(pEnv, patch);
    try {
      return await fn();
    } finally {
      for (const [k, v] of saved)
        if (v === void 0) delete pEnv[k];
        else pEnv[k] = v;
    }
  },
  eCI = (env, k) => {
    if (!isO(env)) return;
    if (!ISW) return strP(env[k]) || env[k] === void 0 ? env[k] : null;
    const u = k.toUpperCase(),
      h = oEn(env).filter(([x]) => x.toUpperCase() === u);
    return !h.length ? void 0 : h.every(([, v]) => strP(v) && v === h[0][1]) ? h[0][1] : null;
  },
  eqE = (env, k, exp) => eCI(env, k) === exp;
let iRt = null;
const lCx = new AsyncLocalStorage();
const activateQualificationEnvironment = () => {
  for (const k of oKs(pEnv)) if (/^(GIT_|MISSIONSPEC_)/i.test(k)) delete pEnv[k];
  assign(pEnv, BGE);
};
const sJs = (
    raw,
    label = '\
JSON',
  ) => {
    must(strP(raw), `Invalid ${label}.`);
    const parsed = JSON.parse(raw),
      stk = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i],
        t = stk.at(-1);
      if (c === '"') {
        const s = i;
        while (raw[++i] !== '"') if (raw[i] === '\\') i++;
        if (t && !t.v) {
          const k = JSON.parse(raw.slice(s, i + 1));
          must(!t.s.has(k), `Duplicate key "${k}".`);
          t.s.add(k);
        }
      } else if (c === '{') stk.push({ s: new Set(), v: 0 });
      else if (c === '[') stk.push(null);
      else if (c === ':' && t) t.v = 1;
      else if (c === ',' && t) t.v = 0;
      else if (c === '}' || c === ']') stk.pop();
    }
    return parsed;
  },
  spX = (buf, hLen) => {
    if (buf.length < 12 + hLen || buf.toString('ascii', 0, 4) !== 'DIRC') return true;
    const ver = buf.readUInt32BE(4),
      cnt = buf.readUInt32BE(8),
      ex = hLen - 20,
      end = buf.length - hLen;
    if (ver < 2 || ver > 4) return true;
    let o = 12;
    for (let i = 0; i < cnt; i++) {
      if (o + 62 + ex > end) return true;
      const bs0 = ver >= 3 && buf.readUInt16BE(o + 60 + ex) & 16384 ? 64 + ex : 62 + ex;
      if (o + bs0 > end) return true;
      if (ver === 4) {
        o += bs0;
        while (o < end && buf[o++] & 128);
        const n = buf.indexOf(0, o);
        if (n < 0 || n >= end) return true;
        o = n + 1;
      } else {
        const s = o;
        o += bs0;
        const n = buf.indexOf(0, o);
        if (n < 0 || n >= end) return true;
        o = n + 1 + ((8 - ((n + 1 - s) % 8)) % 8);
      }
    }
    while (o + 8 <= end) {
      const sz = buf.readUInt32BE(o + 4);
      if (buf.toString('ascii', o, o + 4) === 'link' || o + 8 + sz > end) return true;
      o += 8 + sz;
    }
    return o !== end;
  },
  rP0 = (d, n) =>
    pnD(d, '', void 0, () => {
      const s = ls0(n);
      return s ? rFd(n, s).bytes : null;
    }),
  gHL = (gd, cd = gd) => {
    let fmt = 'sha1';
    for (const d of cd === gd ? [gd] : [cd, gd]) {
      const b = rP0(d, 'config');
      must(d !== cd || !!b);
      if (!b) continue;
      let sec = '',
        acc = '',
        q = false;
      const lines = [],
        flush = () => {
          must(!q);
          if (acc.trim()) lines.push(acc.trim());
          acc = '';
        };
      for (const r of u8d.decode(b).split(/\r?\n/)) {
        let cont = false;
        for (let i = 0; i < r.length; i++) {
          const ch = r[i];
          if (ch === '\\') {
            if (i === r.length - 1) {
              cont = true;
              break;
            }
            acc += ch + r[++i];
          } else if (ch === '"') {
            q = !q;
            acc += ch;
          } else if (!q && '#;'.includes(ch)) break;
          else acc += ch;
        }
        if (!cont) flush();
      }
      flush();
      for (const l of lines) {
        if (l[0] === '[') {
          const m = /^\[\s*([A-Za-z0-9-]+)(?:\.([A-Za-z0-9._-]+)|\s*"((?:\\.|[^"\\])*)")?\s*\]$/.exec(l);
          must(!!m);
          sec = m[2] || m[3] ? '' : lo(m[1]);
          continue;
        }
        const eq = l.indexOf('=');
        if (
          sec !== 'extensions' ||
          lo((eq < 0 ? l : l.slice(0, eq)).trim()) !==
            'obje\
ctformat'
        )
          continue;
        const rv = eq < 0 ? 'true' : l.slice(eq + 1).trim();
        let v = '',
          vq = false;
        for (let i = 0; i < rv.length; i++)
          if (rv[i] === '"') vq = !vq;
          else if (rv[i] === '\\' && i + 1 < rv.length) v += { n: '\n', t: '	', b: '\b' }[rv[++i]] ?? rv[i];
          else v += rv[i];
        must(!vq);
        fmt = lo(v.trim());
      }
    }
    must(fmt === 'sha1' || fmt === 'sha256');
    return fmt === 'sha256' ? 32 : 20;
  },
  spI = (gd, cd = gd) => {
    try {
      const idxBytes = pnD(gd, '', void 0, () => {
        must(!lsD('.').some((n) => cBs(n).startsWith('sharedindex.')));
        const s = ls0('index');
        return s ? rFd('index', s).bytes : null;
      });
      return idxBytes ? spX(idxBytes, gHL(gd, cd)) : false;
    } catch {
      return true;
    }
  },
  cnD = (c) => {
    if (!strP(c) || !c || c.includes('\0') || !path.isAbsolute(c)) return false;
    const normalized = ISW ? c.replace(/\//g, '\\') : c;
    if (rs0(c) !== normalized) return false;
    try {
      const canonical = rlD(c);
      return ISW ? lo(canonical) === lo(normalized) : canonical === c;
    } catch {
      return false;
    }
  },
  gWD = (g, w) => {
    if (!cnD(g) || !cnD(w)) return null;
    try {
      const v = chkDotGit(ISW ? rs0(w) : w);
      return (ISW ? lo(v.gitAdminDir) === lo(rs0(g)) : v.gitAdminDir === g) ? v : null;
    } catch {
      return null;
    }
  },
  PSP =
    'ChildProcess.pr\
ototype.spawn',
  CDE = 'Standalone .git must not contain commondir',
  RPH = sp0('rev-parse --verify HEAD'),
  cRq = createRequire(import.meta.url),
  cCp = cRq('node:child_process'),
  oCp = new Map(sp0('execFile spawn exec fork execFileSync spawnSync execSync').map((k) => [k, cCp[k]])),
  oSp = ChildProcess.prototype.spawn;
let observerInstalled = false,
  observerDepth = 0;
const installQualificationObservers = () => {
  if (observerInstalled) return;
  observerInstalled = true;
  const cloneEnv = (o) => (isO(o) ? fEn(oEn(o).flatMap(([k, v]) => (v === void 0 ? [] : [[k, `${v}`]]))) : {}),
    sArr = (v) => (isA(v) ? v.map(String) : []),
    toCwd = (c) => (c instanceof URL ? fileURLToPath(c) : strP(c) && c ? rs0(c) : cwd0_()),
    chkDirs = (a, env) => {
      if (eCI(env, 'GIT_OBJECT_DIRECTORY') !== void 0) return false;
      const g = a.filter((x) => x.startsWith('--git-dir=')),
        w = a.filter((x) => x.startsWith('--work-tree='));
      if (!g.length && !w.length) return true;
      if (g.length !== 1 || w.length !== 1) return false;
      const v = gWD(g[0].slice(10), w[0].slice(12));
      return !!(v && (!IGC.has(a[a.indexOf(w[0]) + 1] ?? '') || !spI(v.gitAdminDir, v.gitCommonDir)));
    },
    mkL = (f) => ({
      effFile: '',
      args: [],
      effArgs: null,
      effCwd: '',
      shell: false,
      shellFalse: false,
      protoOk: false,
      gitDirsOk: true,
      stdout: '',
      stderr: '',
      ...f,
    });
  ChildProcess.prototype.spawn = function (opts) {
    const ctx = lCx.getStore();
    if (!ctx) return oSp.call(this, opts);
    const file = String(opts?.file ?? ''),
      args = sArr(opts?.args?.slice(1)),
      cwd = toCwd(opts?.cwd),
      effectiveEnv = isA(opts?.envPairs)
        ? fEn(
            opts.envPairs.flatMap((p) => {
              const i = strP(p) ? p.indexOf('=') : -1;
              return i > 0 ? [[p.slice(0, i), p.slice(i + 1)]] : [];
            }),
          )
        : cloneEnv(pEnv),
      patch = {
        protoOk: true,
        effFile: file,
        effArgs: args,
        effectiveEnv,
        effCwd: cwd,
        gitDirsOk: chkDirs(args, effectiveEnv),
      };
    if (ctx.curWrap) {
      assign(ctx.curWrap, patch);
      ctx.curWrap = null;
    } else ctx.launches.push(mkL({ method: PSP, file, args, cwd, ...patch }));
    return oSp.call(this, opts);
  };
  for (const [method, orig] of oCp) {
    const noA = method === 'exec' || method === 'execSync',
      isS = method.endsWith('Sync'),
      wrapped = function (...a) {
        const ctx = lCx.getStore();
        if (!ctx) return orig.apply(this, a);
        const m = noA ? [] : a[1],
          raw = noA ? a[1] : isA(m) ? a[2] : m,
          opts = isO(raw) ? raw : void 0,
          args = sArr(m),
          effectiveEnv = cloneEnv(opts?.env === void 0 ? pEnv : opts.env),
          shell = noA || !!opts?.shell,
          file = String(a[0] ?? ''),
          cwd = toCwd(opts?.cwd),
          rec = mkL({
            method,
            file,
            args,
            effectiveEnv,
            cwd,
            shell,
            shellFalse: opts?.shell === false,
            gitDirsOk: isS ? chkDirs(args, effectiveEnv) : true,
            ...(isS && !shell ? { effFile: file, effArgs: [...args], effCwd: cwd } : {}),
          });
        ctx.launches.push(rec);
        const cbI = method === 'execFile' ? a.findIndex((x, i) => i >= 2 && typeof x === 'function') : -1;
        if (cbI > 0) {
          const cb = a[cbI];
          a[cbI] = function (e, o, er) {
            rec.stdout = String(o ?? '');
            rec.stderr = String(er ?? '');
            return cb.call(this, e, o, er);
          };
        }
        if (!isS) ctx.curWrap = rec;
        try {
          return orig.apply(this, a);
        } finally {
          if (!isS) ctx.curWrap = null;
        }
      };
    if (method === 'execFile' || method === 'exec')
      wrapped[promisify.custom] = (...a) => {
        const { promise, resolve: res, reject: rej } = Promise.withResolvers();
        promise.child = wrapped(...a, (e, stdout, stderr) => (e !== null ? (assign(e, { stdout, stderr }), rej(e)) : res({ stdout, stderr })));
        return promise;
      };
    cCp[method] = wrapped;
  }
  syncBuiltinESMExports();
};
const restoreQualificationObservers = () => {
  if (!observerInstalled) return;
  ChildProcess.prototype.spawn = oSp;
  for (const [method, orig] of oCp) cCp[method] = orig;
  syncBuiltinESMExports();
  observerInstalled = false;
};
const rlI = (b, c) => {
    const r = path.relative(b, c);
    return !!r && r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r);
  },
  otD = (bs0, cand, label = 'dir') => {
    const b = real(bs0),
      c = real(cand);
    must(b !== c && !rlI(b, c), `${label} must be strictly outside.`);
  },
  rgD = (st) => !!(st && !isSym(st) && st.isDirectory()),
  rgF = (st) => !!(st && !isSym(st) && st.isFile()),
  inD = (b, t) => must(rlI(b, t)),
  cBs = (n) => (must(strP(n) && n.length > 0 && n !== '.' && n !== '..' && !/[\0/\\]/.test(n) && !(ISW && n.includes(':'))), n),
  cPx = (p, l = 'temp directory') => (must(strP(p) && !!p && p !== '.' && !p.includes('..') && !/[\0/\\:]/.test(p), `Invalid ${l} prefix "${String(p)}".`), cBs(p)),
  nSy = (p) => {
    const norm = rs0(p),
      { root: rt0 } = path.parse(norm);
    let cur = rt0;
    for (const s of norm.slice(rt0.length).split(path.sep).filter(Boolean)) must(!isSym(lstat((cur = pj_(cur, s)))), `Symlink "${cur}".`);
    return norm;
  },
  fsF = (fd) => {
    try {
      fs.fsyncSync(fd);
    } catch (e) {
      if (!FSO.has(e?.code)) throw e;
    }
  },
  fsJ = (fd, leaf) => {
    try { fs.fsyncSync(fd); }
    catch (e) {
      if (!ISW || !sp0('EINVAL ENOTSUP EISDIR EPERM').includes(e?.code)) throw e;
      const file = fs.openSync(leaf, O_RDWR | O_NOFOLLOW | (leaf === '.' || leaf === '..' ? O_DIRECTORY : 0));
      try { fs.fsyncSync(file); } finally { fs.closeSync(file); }
    }
  },
  rCw = (s, fb = null) => {
    try {
      chdir(s);
    } catch (e) {
      if (e?.code === 'ENOENT' && fb) chdir(fb);
      else throw e;
    }
  },
  ls0 = (p) => {
    try {
      return lstat(p);
    } catch (e) {
      if (e?.code === 'ENOENT') return null;
      throw e;
    }
  },
  eqI = (st, exp, m) => must(!exp || (st.dev === exp.dev && st.ino === exp.ino), m),
  dIo = (st, exp, m = 'not a regular dir') => {
    must(rgD(st), m);
    eqI(st, exp, m);
  },
  fIo = (st, exp) => {
    must(rgF(st));
    eqI(st, exp);
  },
  vDr = (p, exp = null, m) => {
    const s = lstat(p);
    dIo(s, exp, m);
    return s;
  },
  vFl = (p, exp = null) => {
    const s = lstat(p);
    fIo(s, exp);
    return s;
  },
  cDP = (p, fd, exp) => {
    vDr(p, exp);
    dIo(fstat(fd), exp);
  },
  pDt = (fd, exp) => cDP('.', fd, exp),
  opD = (t, exp = null) => {
    const lst = vDr(t, exp),
      fd = fs.openSync(t, DOF);
    try {
      const fst = fstat(fd);
      dIo(fst, exp ?? lst);
      return { fd, stat: fst };
    } catch (e) {
      cl0(fd);
      throw e;
    }
  },
  cPn = (dirs) => {
    for (const d of dirs) cDP(d.absPath, d.fd, d.stat);
  },
  rlD = (d) => (vDr(d), nSy(real(d))),
  oTm = (rt0) => {
    const t = rlD(real(os.tmpdir()));
    otD(rt0, t);
    return t;
  },
  stD = (rp, rel, pfx, mode = 0, cb = null, durable = false) => {
    const rt0 = rlD(rp),
      clean = !rel || rel === '.' ? '' : rel,
      ss = clean ? clean.split('/').filter((s) => !!cBs(s)) : [],
      tgt = clean ? (pfx !== void 0 ? sWP(rt0, clean, pfx) : pj_(rt0, ...ss)) : rt0,
      cwd0 = cwd0_(),
      pin = [];
    let done = false,
      cur = rt0;
    const restore = () => {
        if (!done) {
          rCw(cwd0, rt0);
          done = true;
        }
      },
      enter = (t, abs) => {
        const { fd, stat } = opD(t);
        pin.push({ absPath: abs, fd, stat });
        chdir(t);
        pDt(fd, stat);
      };
    try {
      enter(rt0, rt0);
      for (const s of ss) {
        const p = pin.at(-1),
          st = ls0(s);
        vDr('.', p.stat);
        let mk = false;
        if (st) dIo(st, null);
        else if (mode === 1) {
          mkdir(s, { recursive: false });
          mk = true;
        } else if (mode === 2) return void 0;
        else throw assign(new Error(`ENOENT:${s}`), { code: 'ENOENT' });
        enter(s, (cur = pj_(cur, s)));
        if (mode === 1) {
          if (durable) fsJ(pin.at(-1).fd, '.'); else fsF(pin.at(-1).fd);
          // An earlier attempt may have created the child but failed to flush its parent.
          if (mk || durable) {
            if (durable) fsJ(p.fd, '..'); else fsF(p.fd);
          }
        }
      }
      cPn(pin);
      return cb ? cb(pin.at(-1).fd, pin.at(-1).stat, pin, restore) : tgt;
    } finally {
      try {
        restore();
      } finally {
        for (const p of pin.reverse()) cl0(p.fd);
      }
    }
  },
  pnD = (r, rel, pfx, cb, optDir = false) => stD(r, rel, pfx, optDir ? 2 : 0, cb),
  mkR = (r, rel, pfx, durable = false) => stD(r, rel, pfx, 1, null, durable),
  fsD = (d, durable = false) => pnD(d, '', void 0, durable ? (fd) => fsJ(fd, '.') : fsF),
  rDS = (d, exp) => (nSy(d), vDr(d, exp)),
  rwM = (baseDir, rawTarget, leafDir = true) => {
    must(strP(rawTarget));
    const t = rawTarget.trim(),
      norm = ISW ? t.replace(/\//g, '\\') : t,
      isAbs = path.isAbsolute(norm);
    must(!!t && !t.includes('\0') && (ISW || !norm.includes('\\')) && (isAbs || !(ISW && norm.includes(':'))));
    const { root: rt0 } = path.parse(norm);
    let cur = isAbs ? rt0 : (rDS(baseDir, null), rs0(baseDir));
    const rest = isAbs ? norm.slice(rt0.length) : norm,
      parts = rest ? rest.split(path.sep) : [];
    must((isAbs || parts.length > 0) && parts.every(Boolean));
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i];
      if (s === '.' || s === '..') {
        vDr(cur);
        if (s === '..') {
          const p = dn(cur);
          must(p !== cur);
          vDr((cur = p));
        }
      } else {
        const st = lstat((cur = pj_(cur, cBs(s))));
        must(!isSym(st) && (i === parts.length - 1 && !leafDir ? st.isFile() : st.isDirectory()));
      }
    }
    nSy(cur);
    return leafDir ? (vDr(cur), cur) : (vFl(cur), cur);
  },
  mTD = (b, s, exp) => {
    const target = real(rwM(b, s, true));
    return { target, st: rDS(target, exp) };
  },
  wEF = (d, n, bytes, m) => {
    const fd = fs.openSync(d ? pj_(d, n) : n, OXN, m);
    try {
      const st0 = fstat(fd);
      fIo(st0, null);
      must(st0.nlink === 1);
      fs.writeFileSync(fd, bytes);
      fs.fchmodSync(fd, m);
      fs.fsyncSync(fd);
      return fstat(fd);
    } finally {
      fs.closeSync(fd);
    }
  },
  rFd = (p, es = null, eb = null, eh = null) => {
    const lst = vFl(p, es),
      fd = fs.openSync(p, ORN);
    let bytes;
    try {
      fIo(fstat(fd), es ?? lst);
      bytes = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    must((!eb || !Buffer.compare(bytes, eb)) && (!eh || sh2(bytes) === eh));
    return { stat: lst, bytes };
  },
  rML = (p, exp) => {
    const { stat, bytes } = rFd(p, exp, exp?.bytes),
      raw = utf8(bytes),
      line = raw.replace(/\r?\n$/, '');
    must(!raw.includes('\0') && !!line.trim() && !/[\r\n]/.test(line));
    return { stat, bytes, line };
  },
  chkDotGit = (rt0, expDot = null, expCommon = void 0, expAdmin = null, expCommonStat = null) => {
    const dp = pj_(rt0, '.git'),
      ds = lstat(dp),
      chkH = (d) => vFl(pj_(d, 'HEAD')),
      pBuf = (st, bytes) => ({ ...dIn(st), bytes }),
      res = (gitAdminDir, gitCommonDir, adminStat, commonStat, dotGit, commonGit = null) => ({
        gitAdminDir,
        gitCommonDir,
        adminStat,
        commonStat,
        dotGit,
        commonGit,
      });
    must(!isSym(ds));
    eqI(ds, expDot);
    if (ds.isDirectory()) {
      must((!expDot || expDot.kind === 'dir') && expCommon == null && real(dp) === dp);
      cl0(opD(dp, ds).fd);
      const as2 = rDS(dp, expAdmin);
      eqI(as2, expCommonStat);
      chkH(dp);
      must(!ls0(pj_(dp, 'commondir')), CDE);
      return res(dp, dp, as2, as2, { kind: 'dir', ...dIn(ds) });
    }
    must(ds.isFile() && (!expDot || expDot.kind === 'file') && expCommon !== null);
    const { bytes: dotB, line } = rML(dp, expDot);
    must(line.startsWith('gitdir:'));
    const { target: ad, st: as } = mTD(rt0, line.slice(7), expAdmin),
      rdM = (f, e) => rML(pj_(ad, f), e);
    chkH(ad);
    const { stat: cSt, bytes: cB, line: cL } = rdM('commondir', expCommon),
      { target: cd, st: cs } = mTD(ad, cL, expCommonStat),
      { stat: bSt, bytes: bB, line: bL } = rdM('gitdir', expDot ? { ...expDot.backStat, bytes: expDot.backBytes } : null),
      back = rwM(ad, bL, false),
      wtDir = rlD(pj_(cd, 'worktrees')),
      wtStat = rDS(wtDir, expDot?.wtStat ?? null);
    must(bn(back) === '.git' && real(dn(back)) === rt0 && rlD(dn(ad)) === wtDir);
    vFl(back, ds);
    return res(ad, cd, as, cs, { kind: 'file', ...pBuf(ds, dotB), backStat: dIn(bSt), backBytes: bB, wtStat: dIn(wtStat) }, pBuf(cSt, cB));
  },
  readPinnedFdFileSync = (abP, { expectedSha256: exS2 = null } = {}) => {
    must(strP(abP) && path.isAbsolute(abP) && rs0(abP) === abP);
    nSy(abP);
    must(real(abP) === abP);
    return pnD(dn(abP), '', void 0, () => {
      const r = rFd(cBs(bn(abP)), null, null, exS2);
      vFl(abP, r.stat);
      return r;
    });
  },
  wPW = (fbD, fn) => {
    const cwd0 = cwd0_(),
      fds = [],
      enter = (t, exp) => {
        const r = opD(t, exp);
        fds.push(r.fd);
        chdir(t);
        pDt(r.fd, r.stat);
        return r;
      },
      leave = (sub, pFd, pExp, name) => {
        chdir('..');
        pDt(pFd, pExp);
        dIo(fstat(sub.fd), sub.stat);
        const i = fds.lastIndexOf(sub.fd);
        if (i >= 0) fds.splice(i, 1);
        fs.closeSync(sub.fd);
        vDr(name, sub.stat);
      };
    try {
      return fn(enter, leave);
    } finally {
      try {
        rCw(cwd0, fbD);
      } finally {
        while (fds.length) cl0(fds.pop());
      }
    }
  },
  verifyEntireSnapshotAgainstManifestSync = (snD1, mn0) => {
    must(
      isO(mn0) &&
        mn0.version === 1 &&
        strP(mn0.repoRoot) &&
        strP(mn0.snapshotDir) &&
        ok6(mn0.measuredHarnessSha256) &&
        isO(mn0.entries) &&
        [mn0.snapParentDev, mn0.snapParentIno, mn0.snapDirDev, mn0.snapDirIno].every((n) => typeof n === 'number' && Number.isFinite(n)),
    );
    const rRt = rlD(mn0.repoRoot),
      snR1 = rlD(snD1),
      pExp = { dev: mn0.snapParentDev, ino: mn0.snapParentIno },
      dExp = { dev: mn0.snapDirDev, ino: mn0.snapDirIno },
      ents = mn0.entries,
      mKeys = oKs(ents),
      seen = new Set(),
      leaf = cBs(bn(snR1));
    must(rRt === mn0.repoRoot && snR1 === mn0.snapshotDir);
    cBS(rRt, snR1, pj_(snR1, HRF), mn0.measuredHarnessSha256);
    for (const r of [HRF, DST, VRF]) must(ents[r]?.kind === 'file' && ents[r].sourceAbs === pj_(rRt, ...r.split('/')));
    must(ents[HRF].sha256 === mn0.measuredHarnessSha256);
    wPW(rRt, (enter, leave) => {
      const pOpen = enter(dn(snR1), pExp),
        rOpen = enter(leaf, dExp),
        walk = (cFd, cExp, pfx) => {
          pDt(cFd, cExp);
          for (const raw of lsD('.').sort()) {
            const n = cBs(raw),
              rel = pfx ? `${pfx}/${n}` : n;
            pDt(cFd, cExp);
            const lst = lstat(n),
              ent = ents[rel];
            must(!isSym(lst), `Symlink "${rel}".`);
            must(isO(ent), `Unlisted snapshot entry "${rel}".`);
            seen.add(rel);
            if (lst.isDirectory()) {
              must(ent.kind === 'dir' && oKs(ent).length === 1 && (ISW || (lst.mode & 511) === 448));
              const sub = enter(n, lst);
              walk(sub.fd, sub.stat, rel);
              leave(sub, cFd, cExp, n);
            } else {
              must(
                lst.isFile() &&
                  ent.kind === 'file' &&
                  oKs(ent).length === 4 &&
                  Number.isInteger(ent.size) &&
                  ent.size >= 0 &&
                  h6P(ent.sha256) &&
                  strP(ent.sourceAbs) &&
                  rs0(ent.sourceAbs) === ent.sourceAbs &&
                  (ISW || (lst.mode & 146) === 0) &&
                  rFd(n, lst, null, ent.sha256).bytes.length === ent.size,
              );
            }
          }
        };
      walk(rOpen.fd, dExp, '');
      leave(rOpen, pOpen.fd, pExp, leaf);
    });
    must(seen.size === mKeys.length && mKeys.every((k) => seen.has(k)));
    for (const k of mKeys) {
      const e = ents[k];
      if (e.kind === 'file') {
        inD(rRt, e.sourceAbs);
        if (/^(scripts|dist|schemas|skills)\//.test(k) || k === PKF) must(e.sourceAbs === pj_(rRt, ...k.split('/')));
        must(readPinnedFdFileSync(e.sourceAbs, { expectedSha256: e.sha256 }).bytes.length === e.size);
      }
    }
    return mn0;
  },
  finishSnapLoad = async (s, fromSnap) => {
    verifyEntireSnapshotAgainstManifestSync(s.snapDir, s.manifest);
    const [dMd2, vMd2] = await Promise.all([DST, VRF].map((r) => import(pathToFileURL(pj_(s.snapDir, r)).href)));
    return { ...s, fromSnap, distMod: dMd2, verifyMod: vMd2 };
  },
  mGE = (ex0 = {}) => ({
    ...BGE,
    ...fEn(GAE.filter((k) => strP(pEnv[k])).map((k) => [k, pEnv[k]])),
    ...fEn(oEn(ex0).filter(([, v]) => strP(v))),
  }),
  alT = (pDir, pf0, mode = 448, outRoot = iRt) => {
    cPx(pf0);
    const pPath = rlD(pDir);
    if (outRoot) otD(outRoot, pPath, 'tempParent');
    const { fd: pFd, stat: pSt } = opD(pPath);
    let dFd = null;
    try {
      const rwD = fs.mkdtempSync(pj_(pPath, pf0)),
        leaf = cBs(bn(rwD));
      must(dn(rwD) === pPath);
      vDr(pPath, pSt);
      const dOpen = opD(rwD);
      dFd = dOpen.fd;
      if (mode !== void 0) {
        if (!ISW) fs.fchmodSync(dFd, mode);
        else chmod(rwD, mode);
      }
      must(real(rwD) === rwD);
      if (outRoot)
        otD(
          outRoot,
          rwD,
          'temp\
Dir',
        );
      TMM.set(rwD, {
        pPath,
        pExp: dIn(pSt),
        leaf,
        dExp: dIn(dOpen.stat),
        outRoot: outRoot ? real(outRoot) : null,
      });
      return rwD;
    } finally {
      cl0(dFd);
      cl0(pFd);
    }
  },
  cleanSnap = (dir) => {
    must(strP(dir) && !!dir.trim(), 'Invalid cleanup dir');
    const abs = rs0(dir),
      b = TMM.get(abs);
    must(!!b, `Refusing unallocated "${abs}"`);
    must(dn(abs) === b.pPath && cBs(bn(abs)) === b.leaf);
    nSy(b.pPath);
    const br0 = iRt ?? b.outRoot,
      chkOut = (p, l) => br0 && otD(br0, p, l),
      { pExp, dExp } = b;
    chkOut(b.pPath, 'tempParent');
    wPW(iRt ?? b.pPath, (enter, leave) => {
      const pOpen = enter(b.pPath, pExp),
        leaf = ls0(b.leaf);
      if (!leaf) {
        TMM.delete(abs);
        return;
      }
      dIo(leaf, dExp, `Directory identity changed "${abs}"`);
      chkOut(abs, 'tempDir');
      const removeDir = (name, expected, parentFd, parent) => {
          for (let attempt = 0; ; attempt++) {
            const sub = enter(name, expected);
            empty(sub.fd, sub.stat);
            leave(sub, parentFd, parent, name);
            if (parentFd === pOpen.fd) nSy(b.pPath);
            try { return rmdir(name); }
            catch (e) {
              // A late Git maintenance write can repopulate a directory after enumeration.
              if (e.code !== 'ENOTEMPTY' || attempt >= 2) throw e;
            }
          }
        },
        empty = (cFd, cExp) => {
          pDt(cFd, cExp);
          for (const raw of lsD('.')) {
            const n = cBs(raw);
            vDr('.', cExp);
            const st = lstat(n);
            if (rgD(st)) {
              removeDir(n, st, cFd, cExp);
            } else {
              if (rgF(st) && st.nlink === 1 && !(st.mode & 128)) {
                if (ISW) chmod(n, 384);
                else {
                  const fd = fs.openSync(n, ORN);
                  try {
                    fIo(fstat(fd), st);
                    fs.fchmodSync(fd, 384);
                  } finally {
                    fs.closeSync(fd);
                  }
                }
              }
              const re = lstat(n);
              must(isSym(re) === isSym(st));
              eqI(re, st);
              vDr('.', cExp);
              unlink(n);
            }
          }
        };
      removeDir(b.leaf, dExp, pOpen.fd, pExp);
      TMM.delete(abs);
    });
  },
  cleanDirs = (...dirs) => {
    let err = null;
    for (const d of dirs)
      if (d != null)
        try {
          cleanSnap(d);
        } catch (e) {
          err ??= e;
        }
    if (err) throw err;
  },
  cl0S = (d) => {
    if (TMM.has(d))
      try {
        cleanSnap(d);
      } catch {
        void 0;
      }
  },
  wTE = (d, fn) => wEv({ TMPDIR: d, TMP: d, TEMP: d }, fn),
  cBS = (r, s, h, mSha) => {
    chkDotGit(r);
    otD(r, s);
    must(dn(s) === oTm(r));
    rFd(h, null, null, mSha);
  },
  bootstrapSnap = (cr0, cHrn, exClean = true, inc = true) => {
    const rawH = rs0(cHrn || SLF),
      rawLst = vFl(rawH),
      execAbs = nSy(real(rawH)),
      rRt = rlD(rs0(cr0 || pj_(dn(execAbs), '..'))),
      parsePkg = (b) => sJs(utf8(b), PKF);
    must(execAbs === pj_(rRt, HRF));
    const sn0 = alT(oTm(rRt), 'ms-qual-bootstrap-', 448, rRt),
      { pExp, dExp } = TMM.get(sn0),
      ents = {};
    try {
      const mkD = (rel) => {
          let cur = sn0,
            acc = '';
          for (const s of rel.split('/').filter(Boolean)) {
            acc = acc ? `${acc}/${cBs(s)}` : cBs(s);
            if (!ls0((cur = pj_(cur, s)))) {
              mkdir(cur, { mode: 448 });
              chmod(cur, 448);
            }
            must(!ents[acc] || ents[acc].kind === 'dir');
            ents[acc] = { kind: 'dir' };
          }
          return cur;
        },
        wSnap = (relDir, b, bytes, srA) => {
          const dst = relDir ? mkD(relDir) : sn0,
            leaf = cBs(b),
            k = relDir ? `${relDir}/${leaf}` : leaf;
          must(!ents[k] && strP(srA));
          wEF(dst, leaf, bytes, 292);
          ents[k] = { kind: 'file', size: bytes.length, sha256: sh2(bytes), sourceAbs: srA };
        },
        rdChild = (recs, b) => {
          const srA = pj_(recs.at(-1).absPath, cBs(b)),
            r = rFd(b);
          cPn(recs);
          vFl(srA, r.stat);
          must(real(srA) === srA);
          return { ...r, sourceAbs: srA };
        },
        cpTree = (bs0, relDir, pfx, onFile, skipNm = false) => {
          const subs = [];
          pnD(bs0, relDir, void 0, (_f, _s, recs) => {
            if (relDir) inD(bs0, recs.at(-1).absPath);
            mkD(pfx);
            for (const n of lsD('.').sort()) {
              if (skipNm && !relDir && cBs(n) === 'node_modules') continue;
              const rel = relDir ? `${relDir}/${cBs(n)}` : cBs(n),
                lst = lstat(n);
              must(!isSym(lst), `Symlink "${rel}".`);
              if (lst.isDirectory()) subs.push(n);
              else {
                must(lst.isFile());
                const { bytes, stat, sourceAbs: srA } = rdChild(recs, n);
                wSnap(pfx, n, bytes, srA);
                onFile?.(rel, stat, bytes, srA);
              }
            }
          });
          for (const s of subs) cpTree(bs0, relDir ? `${relDir}/${s}` : s, `${pfx}/${s}`, onFile);
        },
        seen = new Map();
      let sawJs = false,
        hBytes = null;
      for (const top of sp0(inc ? 'scripts dist schemas skills' : 'scripts dist'))
        cpTree(rRt, top, top, (rel, st, b) => {
          seen.set(rel, st);
          if (rel === HRF) hBytes = b;
          if (rel.startsWith('dist/') && rel.endsWith('.js')) sawJs = true;
        });
      const hSt = seen.get(HRF);
      must(hSt && isB(hBytes) && eqI(hSt, rawLst) === void 0 && seen.has(VRF) && seen.has(DST) && sawJs);
      const hSha = sh2(hBytes);
      cBS(rRt, sn0, pj_(sn0, HRF), hSha);
      if (inc) {
        const { bytes: pBuf, sourceAbs: pSrc } = pnD(rRt, '', void 0, (_f, _s, recs) => rdChild(recs, PKF));
        wSnap('', PKF, pBuf, pSrc);
        const nmRoot = rlD(pj_(rRt, 'node_modules')),
          pCache = new Map();
        inD(rRt, nmRoot);
        const resDep = (impDir, dep, optOnly) => {
            for (const s of dep?.startsWith('@') ? (must(dep.split('/').length === 2 && dep.indexOf('/') > 1), dep.split('/')) : [dep]) cBs(s);
            const req = createRequire(pj_(impDir, PKF)),
              tryR = (q) => {
                try {
                  return req.resolve(q);
                } catch {
                  return null;
                }
              },
              ent0 = tryR(`${dep}/${PKF}`) ?? tryR(dep);
            if (!ent0) return optOnly ? null : fail(`Missing ${dep}`);
            const ent = nSy(real(ent0));
            for (let cur = lstat(ent).isDirectory() ? ent : dn(ent); cur !== nmRoot && dn(cur) !== cur; cur = dn(cur)) {
              inD(nmRoot, cur);
              const p = pj_(cur, PKF),
                lst = ls0(p);
              if (rgF(lst) && parsePkg(rFd(p, lst).bytes)?.name === dep) return cur;
            }
            fail(`Unresolved ${dep}`);
          },
          walk = (impDir, pfx, deps, opt, scope = new Map(), vis = new Set()) => {
            const next = new Map(scope),
              kids = [];
            for (const dep of new Set([...oKs(deps || {}).sort(), ...oKs(opt || {}).sort()])) {
              const dpD = resDep(impDir, dep, !(deps && dep in deps));
              if (!dpD) continue;
              let c = pCache.get(dpD);
              if (!c) {
                const files = [];
                let raw = null;
                cpTree(
                  dpD,
                  '',
                  `.pkgs\
/${dep.replace(/[@/]/g, '_')}-${sh2(dpD).slice(0, 12)}`,
                  (r, _s, b, srcAbs) => (files.push([r, b, srcAbs]), r === PKF && (raw = b)),
                  true,
                );
                const m2 = parsePkg(raw ?? fail('No pkg'));
                pCache.set(
                  dpD,
                  (c = {
                    files,
                    deps: m2.dependencies,
                    opt: { ...m2.optionalDependencies, ...m2.peerDependencies },
                  }),
                );
              }
              const pair = `${impDir}->${dpD}`;
              if (scope.get(dep) === dpD || vis.has(pair)) continue;
              const cp = pfx ? `${pfx}/node_modules/${dep}` : `node_modules/${dep}`;
              mkD(cp);
              for (const [r, b, srcAbs] of c.files) {
                const d = px.dirname(r);
                wSnap(d === '.' ? cp : `${cp}/${d}`, px.basename(r), b, srcAbs);
              }
              next.set(dep, dpD);
              kids.push([dpD, cp, c, pair]);
            }
            for (const [d, cp, c, p] of kids) walk(d, cp, c.deps, c.opt, next, new Set([...vis, p]));
          },
          m = parsePkg(pBuf);
        walk(rRt, '', m.dependencies, m.optionalDependencies);
      }
      const mn0 = {
        version: 1,
        repoRoot: rRt,
        snapshotDir: sn0,
        snapParentDev: pExp.dev,
        snapParentIno: pExp.ino,
        snapDirDev: dExp.dev,
        snapDirIno: dExp.ino,
        measuredHarnessSha256: hSha,
        entries: fEn(
          oKs(ents)
            .sort()
            .map((k) => [k, ents[k]]),
        ),
      };
      if (exClean) process.on('exit', () => cl0S(sn0));
      return { repoRoot: rRt, execAbs, snapDir: sn0, hSha, manifest: mn0 };
    } catch (e) {
      cl0S(sn0);
      throw e;
    }
  },
  loadWtSnap = async (cr0, cHrn, exClean = true, inc = true) => {
    const s = bootstrapSnap(cr0, cHrn, exClean, inc);
    try {
      return await finishSnapLoad(s, false);
    } catch (e) {
      if (!exClean) cleanSnap(s.snapDir);
      throw e;
    }
  },
  readFd3Manifest = () => readQualificationFd3Manifest(),
  loadActSnap = async () => {
    const m = await readFd3Manifest(),
      execAbs = nSy(real(SLF));
    must(
      isO(m) &&
        m.version === 1 &&
        strP(m.repoRoot) &&
        strP(m.snapshotDir) &&
        execAbs === pj_(m.snapshotDir, HRF) &&
        rlD(cwd0_()) === m.repoRoot &&
        sp0(`${PKF}\
 schemas skills`).every((k) => k in (m.entries || {})),
    );
    return finishSnapLoad(
      {
        repoRoot: rlD(m.repoRoot),
        execAbs,
        snapDir: rlD(m.snapshotDir),
        hSha: m.measuredHarnessSha256,
        manifest: m,
      },
      true,
    );
  },
  isM =
    !!process.argv[1] &&
    (() => {
      try {
        return real(rs0(process.argv[1])) === real(SLF);
      } catch {
        return false;
      }
    })();
if (isM) activateQualificationEnvironment();
const rawArgs0 = process.argv.slice(2),
  hasFd3Flag = isM && rawArgs0[0] === FD3F,
  testOnly = hasFd3Flag && rawArgs0.length === 2 && rawArgs0[1] === '--test-only';
class QualificationCancelled extends Error {}
must(!rawArgs0.slice(hasFd3Flag ? 1 : 0).includes(FD3F) && (!hasFd3Flag || !rawArgs0.includes(FSG)));
if (isM && !rawArgs0.includes(FSG) && !hasFd3Flag) {
  const { repoRoot: rRt, snapDir: sn0, manifest: mn0 } = bootstrapSnap(void 0, void 0, false),
    fd3Token = crypto.randomBytes(32).toString('hex');
  process.once('exit', () => cl0S(sn0));
  let status = 1;
  try {
    status = await new Promise((res, rej) => {
      const ch = oCp.get('spawn')(NDB, [pj_(sn0, HRF), FD3F, ...rawArgs0], {
        cwd: rRt,
        stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
        shell: false,
        env: {
          ...pEnv,
          PATH: IPH,
          [qualificationFd3TokenEnv]: fd3Token,
          ...(ISW ? { PATHEXT: IEX } : {}),
        },
      });
      ch.once('error', rej);
      const ipc = ch.stdio[3];
      if (!ipc) {
        rej(new Error('Missing snapshot fd 3 pipe.'));
        return;
      }
      ipc.on('error', () => void 0);
      ipc.end(JSON.stringify({ fd3Token, manifest: mn0 }), () => ipc.destroy());
      ch.once('exit', (c, sig) => {
        ipc.destroy();
        res(sig ? 1 : (c ?? 1));
      });
    });
  } finally {
    cl0S(sn0);
  }
  process.exit(status);
}
const { repoRoot: WTR, execAbs: HRA, snapDir: SND, hSha: HRS, manifest: SNM, fromSnap: FSN, distMod: dMd, verifyMod: vMd } = hasFd3Flag ? await loadActSnap() : await loadWtSnap(),
  {
    PACKAGE_VERSION: PKV,
    assertWriteCompatibility: cCp0,
    canonicalizeJsonRfc8785: jcs,
    configureAdapterSupervisor: dSp,
    faultInjector: dFi,
    listTransactionJournals: lsJ,
    normalizeMarkdownLf: nMd,
    parseAndValidateJson: pVJ,
    parseStrictJson: pJs,
    readVerifiedWriterRecord: rWr,
    resolveSafeWorktreePath: sWP,
    resolveWorkspace: rWB,
    runCli: dCl,
    sha256File: shF,
    validateChangeDirectory: vCD,
    withOrderedLocks: wLk,
  } = dMd,
  {
    DESKTOP_CLIENTS: DSK,
    REQUIRED_CLIENTS: CLS,
    TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM: TPM,
    createUnsignedQualificationSigningRequest: mSR,
    isRecognizedLegacyUnsignedBundle: iLB,
    readRegularNonSymlinkWorktreeFile: rPn,
    verifyQualificationPayload: cPy,
  } = vMd;
iRt = WTR;
must(TPM.includes('MCowBQYDK2VwAyEA3LWTmF6ZEPCe9rismFxn0LnUuaKT3beiz60jTzSrlwg='), 'Trusted operator key mismatch.');
const oRT = (p, l) => {
    otD(WTR, p, l);
    otD(real(os.tmpdir()), p, l);
  },
  fEx = (file, envMap, cwd, winCwd = true) => {
    if (!strP(file) || !file || file.includes('\0') || !isO(envMap)) return null;
    const bs0 = strP(cwd) && cwd ? rs0(cwd) : cwd0_(),
      sep = file.includes('/') || (ISW && /[:\\]/.test(file)),
      pRaw = eCI(envMap, 'PATH'),
      eRaw = ISW ? (eCI(envMap, 'PATHEXT') ?? WEX) : '';
    if (pRaw === null || eRaw === null) return null;
    const rDirs = strP(pRaw) && pRaw ? pRaw.split(path.delimiter) : [],
      exts = ISW
        ? String(eRaw)
            .split(';')
            .map((e) => e.trim())
            .filter((e) => e.startsWith('.'))
        : [],
      names = ISW && !exts.some((e) => lo(file).endsWith(lo(e))) ? [file, ...exts.map((e) => `${file}${e}`)] : [file],
      dirs = sep ? [bs0] : ISW ? [...(winCwd && !eCI(envMap, 'NoDefaultCurrentDirectoryInExePath') ? [bs0] : []), ...rDirs.map((s) => s.replace(/^"+|"+$/g, '')).filter(Boolean)] : rDirs.map((s) => s || bs0);
    for (const d of dirs)
      for (const n of names) {
        const cand = rs0(d, n);
        try {
          if (!fs.statSync(cand).isFile()) continue;
          if (!ISW) fs.accessSync(cand, X_OK);
        } catch {
          continue;
        }
        try {
          const realPath = real(cand),
            st = lstat(realPath);
          return rgF(st) ? { resolvedPath: cand, realPath, dev: st.dev, ino: st.ino } : null;
        } catch {
          return null;
        }
      }
    return null;
  },
  PGT = (() => {
    let f = fEx(ISW ? 'git.exe' : 'git', { PATH: IPH, PATHEXT: IEX }, WTR, false);
    if (!f && ISW) {
      const base = pEnv.ProgramFiles ?? pEnv.PROGRAMFILES ?? 'C:\\Program Files';
      for (const dir of [pj_(base, 'Git', 'cmd'), pj_(base, 'Git', 'bin')]) {
        f = fEx('git.exe', { PATH: dir, PATHEXT: IEX }, WTR, false);
        if (f) break;
      }
    }
    must(!!f, `No system git (PATH=${IPH}).`);
    oRT(f.realPath, 'PINNED_GIT');
    return Object.freeze({ realPath: f.realPath, dev: f.dev, ino: f.ino });
  })(),
  rEI = (file, env, cwd) => {
    const r = fEx(file, env, cwd);
    if (!r) return null;
    let ok = false;
    try {
      oRT(real(dn(r.resolvedPath)), 'git');
      ok = true;
    } catch {
      ok = false;
    }
    return { ...r, matchesPinnedGit: ok && sp0('realPath dev ino').every((k) => r[k] === PGT[k]) };
  },
  mTD0 = (pf0, mode = 448) => (cPx(pf0), alT(oTm(WTR), pf0, mode, WTR)),
  wTS = (pfx, fn) => {
    const d = mTD0(pfx);
    try {
      return fn(d);
    } finally {
      cleanDirs(d);
    }
  },
  wTA = async (pfx, fn) => {
    const d = mTD0(pfx);
    try {
      return await fn(d);
    } finally {
      cleanDirs(d);
    }
  },
  ssI = (c, pfx = c.repeat(8)) => `${pfx}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`,
  S1 = ssI('1'),
  S2 = ssI('2'),
  S3 = ssI('3'),
  RQI = `R-${ssI('8')}`,
  CRI = `AC-${ssI('9')}`,
  TSI = `T-${S3}`,
  BCR = `AC-${ssI('f')}`,
  jDc = (val) => `${JSON.stringify(val, null, 2)}
`,
  SKD = { copilot: '.github/skills', codex: '.agents/skills', claude: '.claude/skills' },
  CLM = 'Local CLI session',
  CSP = {
    'copilot-cli': ['copilot', CLM, 'copilot'],
    'codex-cli': ['codex', CLM, 'codex'],
    'claude-code-cli': ['claude', CLM, 'claude'],
    'copilot-app': ['copilot', 'This computer / Current checkout', 0, 'GitHub Copilot.app'],
    'chatgpt-desktop': ['codex', 'Codex Local & Work Folder Lookup', 0, 'ChatGPT.app'],
    'claude-desktop': ['claude', 'Local Code (Worktree off) & Cowork Lookup', 0, 'Claude.app'],
  },
  fmO = (c) => CSP[c][0],
  RBN = new Set(sp0('npm pnpm npx yarn sh bash zsh cmd powershell pwsh')),
  DFL = new Set(sp0('--no-ext-diff --no-textconv --cached --name-only --binary --quiet HEAD')),
  OPR = [
    ...sp0('normal event perf').map((k) => `trace2.${k}Target=false`),
    ...sp0('fsmonitor=false hooksPath= untrackedCache=false splitIndex=false').map((s) => `core.${s}`),
    ...sp0('gc.auto=0 maintenance.auto=false diff.ignoreSubmodules=all status.submodulesummary=0 submodule.recurse=false'),
    ...sp0('attributesFile excludesFile').map((k) => `core.${k}=${NGC}`),
  ],
  OGC = new Map(
    OPR.map((kv) => {
      const eq = kv.indexOf('='),
        k = kv.slice(0, eq),
        v = kv.slice(eq + 1);
      return [k, k === 'core.attributesFile' || k === 'core.excludesFile' ? (x) => x === '/dev/null' || x === 'NUL' : (x) => x === v];
    }),
  ),
  NSB = '--ignore-submodules=all',
  GLS = sp0('ls-files --stage -z'),
  SST = ['status', '--porcelain', NSB],
  GTP = new Set(
    [
      ...' -uall| --untracked-files=all|'.split('|').map((s) => `status --porcelain=v1 -z${s} ${NSB}`),
      `status -z --porcelain=v2 --untracked-files=all ${NSB}`,
      `status --porcelain ${NSB}`,
      ...'--verify HEAD|HEAD|--git-dir|--git-co\
mmon-dir|--show-toplevel|--path-format=absolute --show-toplevel --git-dir'
        .split('|')
        .map((s) => `rev-parse ${s}`),
      ...'--quiet --short|-q'.split('|').map((s) => `symbolic-ref ${s} HEAD`),
      'ls-files --stage -z',
      'ls-files -z --stage',
      'ls-files --others --ignored --exclude-standard --directory -z',
      ...'--stage -t -z|--stage -z -t|-t --stage -z|-t -z --stage|-z --stage -t|-z -t --stage'.split('|').map((s) => `ls-files ${s}`),
      'ls-tree -r -z HEAD',
      'cat-file --batch-check',
      'cat-file --batch',
      'config --bool core.filemode',
    ].map((s) => s.replace(/ /g, '\0')),
  ),
  oDC = (k, v) =>
    k ===
    'core.autocr\
lf'
      ? sp0('true false input').includes(v)
      : (() => {
          const m = /^(filter|diff)\.(.+)\.(clean|smudge|process|required|textconv|command|cachetextconv)$/.exec(k);
          return !!(
            m &&
            !m[2].startsWith('-') &&
            !/[\0\r\n=]/.test(m[2]) &&
            sp0(m[1] === 'filter' ? 'clean smudge process required' : 'textconv command cachetextconv').includes(m[3]) &&
            (m[3] === 'required' || m[3] === 'cachetextconv' ? v === 'false' : v === '')
          );
        })(),
  mOE = (ex0 = {}) => mGE({ PATH: IPH, ...(ISW ? { PATHEXT: IEX } : {}), [G_OPT]: '0', [G_LAZY]: '1', ...ex0 }),
  oGA = (sub, g, wt, p = OPR) => [...OFL, ...p.flatMap((kv) => ['-c', kv]), ...(g !== null ? [`--git-dir=${g}`] : []), ...(wt !== null ? [`--work-tree=${wt}`] : []), ...sub];
let rCF = dCl,
  cfgSup = dSp,
  aFi = dFi;
const oGr = (rAg, { effectiveEnv: env } = {}) => {
    if (!isA(rAg) || rAg.length < 3 || !isO(env) || rAg.some((a) => !strP(a) || !a || a.includes('\0')) || rAg[0] !== OFL[0] || rAg[1] !== OFL[1]) return false;
    const gCfg = eCI(env, 'GIT_CONFIG_GLOBAL');
    if (
      (gCfg !== '/dev/null' && gCfg !== 'NUL') ||
      [[G_OPT, '0'], ...sp0('NO_LAZY_FETCH CONFIG_NOSYSTEM ATTR_NOSYSTEM').map((s) => [`GIT_${s}`, '1'])].some(([k, v]) => !eqE(env, k, v)) ||
      oEn(env).some(([k, v]) => v !== void 0 && /^GIT_/i.test(k) && !OES.has(k.toUpperCase()))
    )
      return false;
    if (rAg.length === 3 && rAg[2] === '--version') return true;
    let idx = 2;
    const seen = new Set();
    for (; idx < rAg.length && rAg[idx] === '-c'; idx += 2) {
      const kv = rAg[idx + 1] ?? '',
        eq = kv.indexOf('='),
        k = eq > 0 ? kv.slice(0, eq) : '',
        v = kv.slice(eq + 1),
        chk = OGC.get(k);
      if (!k || seen.has(k) || !(chk ? chk(v) : oDC(k, v))) return false;
      seen.add(k);
    }
    if (
      [...OGC.keys()].some((k) => !seen.has(k)) ||
      !rAg[idx]?.startsWith('--git-dir=') ||
      !rAg[idx + 1]?.startsWith(
        '--work-tr\
ee=',
      )
    )
      return false;
    const vDirs = gWD(rAg[idx].slice(10), rAg[idx + 1].slice(12)),
      raw = rAg.slice(idx + 2),
      literal = raw[0] === '--literal-pathspecs',
      args = literal ? raw.slice(1) : raw,
      dArgs = args.slice(1),
      safe = (p) => !path.isAbsolute(p) && !p.includes('\\') && p.split('/').every((s) => s && s !== '.' && s !== '..'),
      sep = dArgs.indexOf('--'),
      pathArgs = sep >= 0 && dArgs.slice(sep + 1).length > 0 && dArgs.slice(sep + 1).every(safe),
      attr =
        literal &&
        args[0] === 'check-attr' &&
        dArgs[0] === '-z' &&
        ((dArgs[1] === '--stdin' && dArgs[2] === 'filter' && dArgs.length === 3) || (dArgs[1] === 'filter' && dArgs[2] === '--' && dArgs.slice(3).length > 0 && dArgs.slice(3).every(safe))),
      ls = literal && args[0] === 'ls-files' && pathArgs && dArgs.slice(0, sep).every((f) => sp0('--stage -z -t').includes(f));
    return !!(
      vDirs &&
      args.length &&
      !args[0].startsWith('-') &&
      (!literal || args[0] === 'check-attr' || args[0] === 'ls-files') &&
      (!IGC.has(args[0]) || !spI(vDirs.gitAdminDir, vDirs.gitCommonDir)) &&
      (GTP.has(args.join('\0')) || attr || ls || (args[0] === 'diff' && dArgs.length >= 3 && dArgs.length <= 6 && sp0('--cached --no-ext-diff --no-textconv').every((f) => dArgs.includes(f)) && dArgs.every((t) => DFL.has(t))))
    );
  },
  oGL = (l) =>
    !!(
      isO(l) &&
      !l.shell &&
      l.gitDirsOk !== false &&
      ['execFile', 'execFileSync', 'spawn', PSP].includes(l.method) &&
      (l.method.endsWith('Sync') || l.protoOk) &&
      l.effFile &&
      eqA(l.effArgs, l.args) &&
      oGr(l.effArgs, { effectiveEnv: l.effectiveEnv }) &&
      [
        [l.file, l.cwd],
        [l.effFile, l.effCwd || l.cwd],
      ].every(([f, c]) => rEI(f, l.effectiveEnv, c)?.matchesPinnedGit)
    ),
  rBy = (rt0, rel, pfx) => rPn(rt0, rel, pfx).bytes,
  sRl = (r, rel, pfx) => rPn(r, rel, pfx).sha256,
  rRl = (r, rel, pfx) => utf8(rBy(r, rel, pfx)),
  rJR = (r, rel, pfx) => pJs(rRl(r, rel, pfx), rel),
  hRl = (r, rel, pfx) => has0(wtP(r, rel, pfx)),
  gSy = (cwd, gitArgs, opts = {}) =>
    execFileSync(PGT.realPath, [...OFL, '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...gitArgs], {
      ...opts,
      cwd,
      env: mGE({ [G_OPT]: '0', [G_LAZY]: '1', ...(opts.env || {}) }),
    }),
  tEx = (cmd, args) => {
    try {
      return execFileSync(cmd, args, {
        ...U8,
        env: mGE(),
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  },
  wtP = (r, rel, pfx) => {
    const rt0 = real(r);
    must(!isSym(lstat(rt0)));
    return sWP(rt0, rel, pfx);
  },
  wPP = (rPath, relFile, pfx, opts, cb, durable = false) => {
    const r = rlD(rPath),
      abs = wtP(r, relFile, pfx),
      pRel = px.dirname(relFile),
      cp = pfx ? pfx.replace(/\/+$/, '') : '';
    return stD(r, pRel, cp && pRel && pRel !== '.' && (pRel === cp || pRel.startsWith(`${cp}/`)) ? cp : void 0, opts, (fd, _s, pin) => cb(fd, cBs(px.basename(relFile)), pin, abs), durable);
  },
  gAT = (d, f) => (hRl(d, f) ? gitUtf8.decode(rBy(d, f)) : null),
  rLW = (r, ws) => {
    rDS(r, null);
    must(r === real(ws.worktreeRoot) && ['dir', 'file'].includes(ws.dotGit?.kind) && !!(ws.gitAdminDir && mGt(ws)));
    rDS(mGt(ws), ws.msGitStat);
    const { gitAdminDir: ad, gitCommonDir: cd } = chkDotGit(r, ws.dotGit, ws.commonGit, ws.adminStat, ws.commonStat);
    must(ad === real(ws.gitAdminDir) && cd === real(ws.gitCommonDir ?? ad) && (ws.dotGit.kind !== 'dir' || cd === ad));
    const { checkout: co, headOid } = resolveQualificationHead(ad, cd, gAT),
      pid = pJs(gAT(mGt(ws), WIF) ?? fail('No id.'), WIF),
      lid = lo(pid.sourceWorktreeId ?? ''),
      out = {
        ...ws,
        worktreeRoot: r,
        gitAdminDir: ad,
        gitCommonDir: cd,
        sourceWorktreeId: lid,
        sourceCheckout: co,
        headOid,
      };
    must(pid.schemaVersion === 1 && UAR.test(lid) && strP(ws.sourceWorktreeId) && sWC(out, { ...ws, sourceWorktreeId: lo(ws.sourceWorktreeId) }));
    return out;
  },
  gRP = (cwd, flag) => real(rwM(cwd, gSy(cwd, ['rev-parse', flag], U8), true)),
  cGA = (rlR) => {
    const rt0 = rlD(rlR),
      b = chkDotGit(rt0);
    must(gRP(rt0, '--git-dir') === b.gitAdminDir && gRP(rt0, '--git-common-dir') === b.gitCommonDir && (b.dotGit.kind !== 'dir' || b.gitCommonDir === b.gitAdminDir));
    return { canonicalWorktreeRoot: rt0, ...b };
  },
  rQW = async (rlR) => {
    const { canonicalWorktreeRoot: rt0, ...b } = cGA(rlR),
      baseWs = await rWB(rt0),
      msStat = rDS(mGt(baseWs), null),
      headOid = resolveQualificationHead(b.gitAdminDir, b.gitCommonDir, gAT).headOid;
    must(h4P(headOid) && lo(gSy(rt0, ['rev-parse', '--verify', `${headOid}^{commit}`], U8).trim()) === headOid, 'HEAD object mismatch.');
    return rLW(rt0, {
      ...baseWs,
      worktreeRoot: rt0,
      ...b,
      adminStat: dIn(b.adminStat),
      commonStat: dIn(b.commonStat),
      msGitStat: dIn(msStat),
      headOid,
    });
  },
  wRl = (r, rel, c, pfx, durable = false) => wBf(r, rel, tBf(c), pfx, 420, false, durable),
  wJR = (r, rel, obj, pfx, durable = false) => wRl(r, rel, jDc(obj), pfx, durable),
  wBf = (wtR, relPath, buf, pfx, mode = 420, excl = false, durable = false) => {
    must(isB(buf));
    const chk = (n) => {
      const s = ls0(n);
      if (s) {
        must(!excl);
        fIo(s, null);
      }
    };
    return wPP(wtR, relPath, pfx, excl ? 0 : 1, (dirFd, bs0, pin, abs) => {
      must(dn(abs) === pin.at(-1).absPath);
      const putEx = (n) => {
        const st = wEF('', n, buf, mode);
        cPn(pin);
        vFl(n, st);
        return st;
      };
      if (excl) {
        chk(bs0);
        putEx(bs0);
        if (durable) fsJ(dirFd, bs0); else fsF(dirFd);
        return sh2(buf);
      }
      const tmp = cBs(`.tmp-${process.pid}-${uuid()}`);
      try {
        chk(bs0);
        const st = putEx(tmp);
        chk(bs0);
        fs.renameSync(tmp, bs0);
        vFl(bs0, st);
        cPn(pin);
        if (durable) fsJ(dirFd, bs0); else fsF(dirFd);
        return sh2(buf);
      } catch (e) {
        try {
          if (rgF(ls0(tmp))) unlink(tmp);
        } catch {
          void 0;
        }
        throw e;
      }
    }, durable);
  },
  rmR = (r, rel, pfx, durable = false) =>
    !!wPP(r, rel, pfx, 2, (fd, b) => {
      const s = ls0(b);
      if (!s) return false;
      fIo(s, null);
      unlink(b);
      if (durable) fsJ(fd, '.'); else fsF(fd);
      return true;
    }, durable),
  cGD = (wtR) => {
    const rt0 = rlD(wtR),
      gitAbs = wtP(rt0, '.git', '.git'),
      b = chkDotGit(rt0);
    must(b.dotGit.kind === 'dir' && b.gitAdminDir === gitAbs && b.gitCommonDir === gitAbs);
    return { root: rt0, gitAbs, adminStat: b.adminStat };
  },
  wEx = (wtR, relPath, content, pfx, mode = 384) => {
    const r = rlD(wtR);
    if (pfx === '.git' || relPath === '.git' || relPath.startsWith('.git/')) cGD(r);
    return wBf(r, relPath, tBf(content), pfx, mode, true);
  },
  rGR = (wtR, relPath) => rmR(cGD(wtR).root, relPath, '.git'),
  rSI = (wtR) => {
    const { root: rt0, adminStat } = cGD(wtR);
    return pnD(rt0, '.git', '.git', (fd, st) => {
      eqI(st, adminStat);
      const ns = lsD('.')
        .sort()
        .filter((n) => cBs(n).startsWith('sharedindex.'));
      for (const n of ns) {
        wtP(rt0, `.git/${n}`, '.git');
        vDr('.', st);
        vFl(n);
        unlink(n);
      }
      if (ns.length) fsF(fd);
      return ns.length;
    });
  },
  fLn = (s) => s?.split(/\r?\n/)[0]?.trim() || null,
  dtC = () =>
    fEn(
      CLS.map((id) => {
        const [fm0, mode, bin, app] = CSP[id],
          plist = app ? `/Applications/${app}/Contents/Info.plist` : '';
        let b = bin ? fLn(tEx(bin, ['--version'])) : null;
        if (!bin && app && process.platform === 'darwin' && ls0(plist)?.isFile()) {
          const v = fLn(tEx('defaults', ['read', plist, 'CFBundleShortVersionString']));
          if (v)
            b = `${app}\
 ${v}`;
        }
        return [
          id,
          wMd({
            build: b ?? 'unobserved',
            family: fm0,
            skillPath: SKD[fm0],
            mode,
            hostObservation: { installed: !!b, observedBuild: b },
          }),
        ];
      }),
    ),
  mGR = (pf0) => {
    cPx(pf0, 'temp repo');
    must(/^[a-zA-Z0-9._-]+$/.test(pf0), `Invalid temp repo prefix "${pf0}".`);
    const wt0 = alT(oTm(WTR), `${pf0}-`, 448, WTR);
    try {
      gSy(wt0, ['init', '--template=', '-b', 'main']);
      const { gitAbs: gd } = cGD(wt0);
      mkR(wt0, '.git/missionspec-empty-hooks', '.git');
      for (const kv of sp0(
        'core.hooksPath=.git/missionspec-empty-hooks commit.gpgsign=false tag.gpgSign=fa\
lse user.email=q@missionspec.dev user.name=Qualifier',
      )) {
        const i = kv.indexOf('=');
        gSy(wt0, ['config', kv.slice(0, i), kv.slice(i + 1)]);
      }
      must(sp0('--show-toplevel --git-dir --git-common-dir').every((f, i) => gRP(wt0, f) === (i ? gd : wt0)));
      gSy(wt0, ['commit', '--allow-empty', '-m', 'init']);
      return wt0;
    } catch (e) {
      cleanDirs(wt0);
      throw e;
    }
  },
  TTS = [process.stdin, process.stdout, process.stderr],
  dOf = (r) => r.envelope?.data,
  iCE = (r, c, ec) => r.code === c && r.envelope?.ok === false && (!ec || r.envelope?.error?.code === ec),
  prM = (t, o = 'Verified.') => `#\
 Proposal: ${t}

## Problem
${t}.

## First Developer Outcome
${o}

## Scope
In scope.
`,
  dfT = (title = 'Task', criteria = [CRI]) => [{ id: TSI, title, criteria, dependsOn: [] }],
  rVJ = (r, s, rel) => pVJ(s, rRl(r, rel), rel),
  wGJ = (d, tx, rec) => wJR(d, gJR(tx), rec, void 0, true),
  hGJ = (d, tx) =>
    !!wPP(d, gJR(tx), void 0, 2, (_fd, b) => {
      const st = ls0(b);
      return st ? (fIo(st, null), true) : false;
    }),
  rqT = () => must(TTS.every((s) => !!s.isTTY), 'Release qualification requires a terminal. For automated checks run pnpm qualify:test.'),
  mSD = (p, t, n = 'sym-git') => {
    const s = pj_(p, n);
    fs.symlinkSync(t, s, SYD);
    return s;
  },
  ivC = async (cwd, args, o = {}) => {
    let out = '',
      err = '',
      code;
    const full = args.includes('--json') ? args : [...args, '--json'],
      fixturePrompt = !o.headless && (args[0] === 'approve' || args.includes('--takeover') || (args[0] === 'archive' && args[1] === 'recover')),
      prompt = fixturePrompt && !testOnly ? new dMd.NodeTtyPromptAdapter() : undefined,
      run = () =>
        rCF(
          [
            'node',
            'missions\
pec',
            ...full,
          ],
          {
            cwd,
            prompt,
            stdin: o.stdin,
            streams: {
              stdout: (c) => {
                out += c;
              },
              stderr: (c) => {
                err += c;
              },
            },
          },
        ),
      saved = o.headless ? TTS.map((s) => [s, Object.getOwnPropertyDescriptor(s, 'isTTY')]) : [];
    let declined = false;
    if (prompt) {
      const confirm = prompt.confirm.bind(prompt);
      prompt.confirm = async (...params) => {
        const accepted = await confirm(...params);
        declined = !accepted;
        return accepted;
      };
    }
    for (const [s] of saved) Object.defineProperty(s, 'isTTY', { value: false, configurable: true, writable: true });
    try {
      code = await run();
    } finally {
      for (const [s, d] of saved)
        if (d) Object.defineProperty(s, 'isTTY', d);
        else delete s.isTTY;
    }
    if (declined) throw new QualificationCancelled();
    const envelope = out.trim() ? JSON.parse(out) : null;
    if (envelope && isA(envelope.errors)) envelope.error = envelope.errors[0] ?? null;
    must(o.expectCode === void 0 || code === o.expectCode, `CLI ${args[0]} exited ${code}: ${out || err}`);
    return { code, envelope, stderr: err };
  },
  wWr = async (fn, match = () => true) => {
    const cjsFs = cRq('node:fs'),
      fds = new Set(),
      saved = [],
      bs0 = sp0('writeFile appendFile mkdir mkdtemp unlink rm rmdir truncate symlink link chmod chown utimes lutimes'),
      dual = sp0('rename copyFile cp');
    let wAt = 0;
    const hit = (c) => (typeof c === 'number' ? fds.has(c) : !!match(c)),
      setFn = (m, n, w) => (saved.push([m, n, m[n]]), (m[n] = w)),
      wrap = (m, ns, pred) => {
        for (const n of ns)
          if (typeof m?.[n] === 'function') {
            const o = m[n];
            setFn(m, n, function (...a) {
              if (pred(a)) wAt++;
              return o.apply(this, a);
            });
          }
      };
    for (const [m, s] of [
      [cjsFs, 1],
      [cjsFs.promises, 0],
    ]) {
      wrap(m, [...bs0, ...(s ? [...bs0.map((n) => `${n}Sync`), 'ftruncateSync', 'ftruncate'] : [])], ([a]) => hit(a));
      wrap(m, [...dual, ...(s ? dual.map((n) => `${n}Sync`) : [])], ([a, b]) => hit(a) || hit(b));
      wrap(m, ['open'], ([t, fl]) => iWF(fl) && hit(t));
    }
    const { openSync: oOpen, closeSync: oClose } = cjsFs;
    setFn(cjsFs, 'openSync', function (t, fl, m) {
      const w = iWF(fl) && hit(t),
        fd = (w && wAt++, oOpen.call(this, t, fl, m));
      if (w && typeof fd === 'number') fds.add(fd);
      return fd;
    });
    setFn(cjsFs, 'closeSync', (fd) => (fds.delete(fd), oClose.call(cjsFs, fd)));
    syncBuiltinESMExports();
    try {
      return { result: await fn(), writeAttempts: wAt };
    } finally {
      for (const [m, n, o] of saved) m[n] = o;
      syncBuiltinESMExports();
    }
  },
  rCA = (c) => {
    const raw = strP(c) ? c : isB(c) ? utf8(c) : c instanceof URL && c.protocol === 'file:' ? fileURLToPath(c) : null;
    return raw ? rs0(cwd0_(), raw) : null;
  },
  wTg = (dirAbs, bs0, fn) =>
    wWr(fn, (c) => {
      const res = rCA(c);
      if (!res) return false;
      const b = bn(res);
      return res.startsWith(pj_(dirAbs, bs0)) || (dn(res) === dirAbs && (b.startsWith(bs0) || b.startsWith('.tmp-')));
    }),
  wWL = (r, ws, locks, fn) => wLk(mGt(ws), locks, () => fn(rLW(r, ws)));
let cH1 = false,
  cL1 = false;
const checkHeadlessApproval = async (wt0, id, expRev, ex0 = []) => {
    cCI(id);
    must(h6P(expRev));
    const args = ['approve', id, '--revision', expRev, ...ex0.map(String)];
    if (!cH1) {
      await wTA('ms-neg-', async (neg) => {
        const sub = mkR(neg, 'sub'),
          cwd0 = cwd0_();
        wEx(sub, '.s', '');
        try {
          chdir(sub);
          must((await wTg(sub, '.s', async () => fs.closeSync(fs.openSync('.s', 'w')))).writeAttempts > 0);
        } finally {
          rCw(cwd0, WTR);
        }
        cH1 = true;
      });
    }
    const cDir = cgR(id),
      snap = fSn(wt0, cDir),
      { result: hRes, writeAttempts: wAt } = await wTg(wtP(rlD(wt0), cDir), 'approval.json', () => ivC(wt0, args, { headless: true }));
    must(hRes.code === 2 && sp0('NON_INTERACTIVE_CONFIRMATION_REQUIRED APPROVAL_TTY_REQUIRED').includes(hRes.envelope?.error?.code) && wAt === 0 && sDf(snap, fSn(wt0, cDir)) === 0);
    return args;
  },
  apT = async (wt0, id, expRev, ex0 = []) => {
    must(!testOnly);
    rqT();
    const args = await checkHeadlessApproval(wt0, id, expRev, ex0), appRel = `${cgR(id)}/approval.json`;
    const res = await cOk(wt0, args);
    must(hRl(wt0, appRel) && rJR(wt0, appRel).revision === expRev);
    return res;
  },
  vTx = (txId) => (must(strP(txId) && U4R.test(txId)), txId),
  sDO = (txId) => `${STD}/${vTx(txId)}`,
  mJRc = (ws, txId, operation, changeId, stagingRelDir, ex0 = {}) => mJO(txId, { operation, changeId, phase: 'prepared', ...pWC(ws), stagingRelDir, ...ex0 }),
  wPS = (pFd, pSt, bs0, exp, fn) => {
    const b = cBs(bs0),
      s = ls0(b);
    if (!s) return false;
    const { fd: cFd, stat: cSt } = opD(b, exp ?? s);
    try {
      chdir(b);
      pDt(cFd, cSt);
      const rm = fn(cFd, cSt);
      chdir('..');
      pDt(pFd, pSt);
      if (!rm) return false;
    } finally {
      cl0(cFd);
    }
    vDr(b, cSt);
    rmdir(b);
    fsJ(pFd, '.');
    return true;
  },
  rES = (r, pRel, b, pfx) => pnD(r, pRel, pfx, (pFd, pSt) => wPS(pFd, pSt, b, null, () => !lsD('.').length), true),
  pST = (sRel) => {
    const raw = String(sRel ?? ''),
      pfx = `${STD}/`,
      txId = raw.startsWith(pfx) ? raw.slice(pfx.length) : '';
    must(U4R.test(txId), `Invalid stagingRelDir "${raw}".`);
    return { raw, txId };
  },
  assertNoLiveJournalForTxSync = (rt0, lkW, txId, rwR) => {
    const mG0 = lkW ? mGt(rLW(rt0, lkW)) : pj_(chkDotGit(rt0).gitAdminDir, 'missionspec');
    if (!has0(mG0)) return;
    let cliHit = false;
    try {
      cliHit = lsJ(mG0).some((j) => j?.transactionId === txId || j?.stagingRelDir === rwR);
    } catch {
      void 0;
    }
    must(!cliHit && !hGJ(mG0, txId) && rGJs(mG0).every((e) => e.txId !== txId && e.journal?.transactionId !== txId && e.journal?.stagingRelDir !== rwR), `Active transaction ${txId}.`);
  },
  cleanStg = (r, sRel, lkW = null, flushJournal = false) => {
    const { raw, txId } = pST(sRel),
      rt0 = rlD(r),
      stgAbs = pj_(rt0, ...raw.split('/')),
      bound = STM.get(stgAbs);
    must(!!bound || lkW !== null, `Refusing unbound staging directory "${raw}".`);
    assertNoLiveJournalForTxSync(rt0, lkW, txId, raw);
    if (flushJournal) pnD(mGt(lkW), 'journals', void 0, (fd) => fsJ(fd, '.'), true);
    pnD(
      rt0,
      STD,
      RTD,
      (pFd, pSt) => {
        if (bound) eqI(pSt, bound.pExp);
        wPS(pFd, pSt, txId, bound?.dExp ?? null, (dFd, dSt) => {
          for (const n of lsD('.').sort()) {
            cBs(n);
            vDr('.', dSt);
            vFl(n);
            unlink(n);
          }
          fsJ(dFd, '.');
          return true;
        });
        STM.delete(stgAbs);
      },
      true,
    );
    rES(rt0, RTD, 'populate-staging');
  },
  cleanupStagingDir = async (rRt, sRel) => {
    const { raw, txId } = pST(sRel),
      r = rlD(rRt),
      ws = await rQW(r);
    return wWL(r, ws, cTL('staging-cleanup', txId, false), async (lw) => {
      cCp0(lw);
      cleanStg(r, raw, lw, true);
    });
  },
  flJ = (r, ws, rec) => {
    const stg = sDO(rec?.transactionId);
    must(rec.stagingRelDir === stg, 'stagingRelDir mismatch.');
    mkR(r, stg, RTD, true);
    mkR(mGt(ws), 'journals', void 0, true);
    wGJ(mGt(ws), rec.transactionId, rec);
    if (hRl(r, MSD)) wJR(r, mJR(rec.transactionId), rec, void 0, true);
  },
  rmJ = (r, rel, pfx) => {
    if (!rmR(r, rel, pfx, true)) pnD(r, px.dirname(rel), pfx, (fd) => fsJ(fd, '.'), true);
  },
  rtJ_ = (r, ws, txId, sg0, fault = null) => {
    must(sg0 === sDO(txId));
    rmJ(r, mJR(txId), RTD);
    must(fault !== 'mir', 'F_RET_M');
    rmJ(mGt(ws), gJR(txId));
    must(fault !== 'auth', 'F_RET_A');
    cleanStg(r, sg0, ws);
  },
  cDg = (r, id) => {
    cCI(id);
    const p = cgP(id),
      cAbs = wtP(r, p.dir);
    for (const f of [p.cj, p.prop, p.req, p.tasks, ...(hRl(r, p.des) ? [p.des] : [])]) vFl(wtP(r, f));
    const d = dMd.computeChangeDigests(cAbs);
    must(d.isCompleteAndValid && h6P(lo(d.revision ?? '')));
    return { ...d, revision: lo(d.revision), changeAbs: cAbs };
  },
  PMD = 'proposal.md',
  pRO = (m, md) => {
    const norm = nMd(String(md));
    must(!!norm.trim());
    return sh2(
      jcs(
        v1({
          files: m.map((e) => (e.path === PMD ? { path: PMD, state: 'present', mode: 'markdown-lf', sha256: sh2(norm) } : e)),
        }),
      ),
    );
  },
  sPF = (stg, rel, hasP) => {
    const b = cBs(px.basename(rel));
    return {
      stagingRelPath: `${stg}/next-${b}`,
      backupRelPath: hasP ? `${stg}/backup-${b}` : null,
    };
  },
  mOw = (act, exp, id) => (exp === null ? act === null : isO(act) && act.changeId === id && act.editState === 'active' && (strP(exp) && exp ? act.sessionId === exp : isO(exp) && jcs(act) === jcs(exp))),
  cgR = (id, sub = '') => (sub ? `${CHD}/${id}/${sub}` : `${CHD}/${id}`),
  cgP = (id) => {
    const [cj, des, app, prog, cp, prop, req, tasks] = sp0(`change.json design.md approval.json progress.json checkpoint.json ${PMD} requirements.json tasks.json`).map((f) => cgR(id, f));
    return { dir: cgR(id), cj, des, app, prog, cp, prop, req, tasks };
  },
  dDg = (r, p, incProp) => sh2(jcs([sRl(r, p.cj), hRl(r, p.des) ? sRl(r, p.des) : null, incProp ? sRl(r, p.prop) : null])),
  okC = (ws, id) => must(vCD(ws.missionSpecRoot, id).valid),
  journalTargetPrefix = (op, tid, pairs, pfx) => {
    cCI(tid);
    must(isA(pairs) && pairs.length > 0 && pairs.every((pair) => isA(pair) && pair.length === 2 && strP(pair[0]) && px.basename(pair[0]) !== 'approval.json'), 'approval.json is not a generic journal target.');
    const paths = pairs.map(([rel]) => rel),
      expected = (prefix, targets, required = targets) => {
        must(pfx === prefix && new Set(paths).size === paths.length && required.every((rel) => paths.includes(rel)) && paths.every((rel) => targets.includes(rel)), `Invalid journal targets or prefix for ${op}.`);
        return prefix;
      };
    if (op === OP_REQ || op === OP_SIG) {
      must(tid === QID, 'Invalid qualification journal change ID.');
      const target = qualificationTarget(op);
      return expected(target.pfx, [target.rel]);
    }
    const p = cgP(tid);
    if (op === OP_POP) return expected(p.dir, [p.prop, p.req, p.tasks], [p.req, p.tasks]);
    if (op === OP_AMEND) return expected(p.dir, [p.prop]);
    if (op === OP_SEED) {
      must(paths.includes(NSP) !== paths.includes(p.prop), `Invalid seed journal targets for ${tid}.`);
      return expected(MSD, [NSP, p.cj, p.prop, p.req, p.tasks], [p.cj, p.req, p.tasks]);
    }
    fail(`Unknown journal operation "${op}".`);
  },
  stageJournal = (r, ws, txId, op, tid, pairs, pfx, buildExtra = () => ({}), onStaged = null, phase = 'prepared') => {
    journalTargetPrefix(op, tid, pairs, pfx);
    const sg0 = sDO(txId),
      stgAbs = stD(r, sg0, RTD, 1, (_fd, dSt, pin) => {
        const p = pin.at(-2),
          cur = pin.at(-1);
        STM.set(cur.absPath, { pExp: dIn(p.stat), dExp: dIn(dSt) });
        return cur.absPath;
      }, true),
      sgL = pairs.map(([rel, c]) => {
        const prior = hRl(r, rel, pfx) ? rBy(r, rel, pfx) : null,
          nb = tBf(c),
          sp = sPF(sg0, rel, !!prior);
        wBf(r, sp.stagingRelPath, nb, sg0, 420, false, true);
        if (prior) wBf(r, sp.backupRelPath, prior, sg0, 420, false, true);
        return {
          entry: { path: rel, priorSha256: prior ? sh2(prior) : null, nextSha256: sh2(nb), ...sp },
          nb,
        };
      });
    fsD(stgAbs, true);
    const entries = sgL.map((i) => i.entry);
    let extra;
    try {
      onStaged?.(sg0, sgL);
      extra = buildExtra(entries, sgL);
    } catch (e) {
      cleanStg(r, sg0, ws);
      throw e;
    }
    const record = { ...mJRc(ws, txId, op, tid, sg0, { ...extra, entries }), phase };
    flJ(r, ws, record);
    return {
      journal: { record, stagingRelDir: sg0, retire: (f = null) => rtJ_(r, ws, txId, sg0, f) },
      stgDir: sg0,
      staged: sgL,
    };
  },
  journalWrite = (r, ws, txId, op, tid, pairs, pfx, { extra: ex0, check, onPrep, onCom, onFirst, onDone, fault = null } = {}) => {
    const { journal: jr0, stgDir: sg0, staged: sgL } = stageJournal(r, ws, txId, op, tid, pairs, pfx, ex0, check);
    onPrep?.(sg0, sgL);
    jr0.record.phase = 'committing';
    flJ(r, ws, jr0.record);
    onCom?.(sg0, sgL);
    let lastSha = null;
    for (let i = 0; i < sgL.length; i++) {
      lastSha = wBf(r, sgL[i].entry.path, sgL[i].nb, pfx, 420, false, true);
      if (i === 0) onFirst?.(sg0, sgL);
    }
    onDone?.(sg0, sgL, lastSha);
    jr0.retire(fault);
    return lastSha;
  },
  recEntries = (r, sg0, j, txId, expP, pfx, chkN = null, chkP = null, chkAll = null) => {
    const tgts = j.entries,
      isPrep = j.phase === 'prepared';
    must(
      (isPrep || j.phase === 'committing') &&
        isA(tgts) &&
        eqA(
          tgts.map((e) => e?.path),
          expP,
        ),
    );
    const rd = (rel, h, d = sg0) => {
        must(!!rel);
        const b = rBy(r, rel, d);
        must(sh2(b) === h);
        return b;
      },
      sts = tgts.map((t) => {
        const hasP = t?.priorSha256 !== null,
          exp = sPF(sg0, t.path, hasP),
          abs = wtP(r, t.path, pfx),
          cur = has0(abs) ? sRl(r, t.path, pfx) : null;
        must(
          isO(t) && h6P(t.nextSha256) && (!hasP || h6P(t.priorSha256)) && t.stagingRelPath === exp.stagingRelPath && t.backupRelPath === exp.backupRelPath && (cur === t.priorSha256 || cur === t.nextSha256),
          `unrecognized SHA-256: ${t.path}`,
        );
        return { t, abs, hasP, atP: cur === t.priorSha256, atN: cur === t.nextSha256 };
      }),
      ops = [],
      fMap = new Map();
    for (const { t, abs, hasP, atP, atN } of sts) {
      if (isPrep) {
        if (!atP && atN) {
          if (!hasP) {
            ops.push({ rm: 1, p: t.path });
            fMap.set(t.path, null);
          } else {
            const b = rd(t.backupRelPath, t.priorSha256);
            chkP?.(b, t.path);
            ops.push({ p: t.path, abs, h: t.priorSha256, b });
            fMap.set(t.path, b);
          }
        } else if (atP && hasP) {
          const b = rd(t.path, t.priorSha256, pfx);
          chkP?.(b, t.path);
          fMap.set(t.path, b);
        } else fMap.set(t.path, null);
      } else {
        if (atN && hRl(r, t.stagingRelPath, RTD)) rd(t.stagingRelPath, t.nextSha256);
        const b = atN ? rd(t.path, t.nextSha256, pfx) : rd(t.stagingRelPath, t.nextSha256);
        chkN?.(b, t.path);
        if (!atN) ops.push({ p: t.path, abs, h: t.nextSha256, b });
        fMap.set(t.path, b);
      }
    }
    chkAll?.(fMap, j.phase);
    for (const o of ops)
      if (o.rm) rmR(r, o.p, pfx, true);
      else {
        wBf(r, o.p, o.b, pfx, 420, false, true);
        must(shF(o.abs) === o.h);
      }
    const flushed = new Set();
    for (const { t } of sts) { const parent = px.dirname(t.path); flushQualificationTarget(r, t.path, pfx, !flushed.has(parent)); flushed.add(parent); }
  },
  qualificationTestRoot = (r, ws) => {
    const root = rlD(r),
      bound = TMM.get(root);
    must(!!bound && bound.outRoot === WTR && dn(root) === bound.pPath && bn(root) === bound.leaf, 'Test journal writes require a harness-allocated disposable Git repository.');
    vDr(bound.pPath, bound.pExp); vDr(root, bound.dExp);
    const { gitAbs } = cGD(root);
    must(ws?.worktreeRoot === root && ws.gitAdminDir === gitAbs && mGt(ws) === pj_(gitAbs, 'missionspec'), 'Test journal workspace mismatch.');
    return root;
  },
  journalWriteForTest = async (r, ws, txId, op, tid, pairs, pfx, options) => {
    const root = qualificationTestRoot(r, ws);
    const target = qualificationTarget(op);
    must(pfx === void 0 || pfx === target.pfx, `Invalid test journal prefix for ${op}.`);
    journalTargetPrefix(op, tid, pairs, target.pfx);
    const testOptions = options?.extra === void 0 ? options : {
      ...options,
      extra: (...args) => {
        must(typeof options.extra === 'function');
        const extra = options.extra(...args);
        must(isO(extra) && sp0('schemaVersion transactionFormatVersion transactionId operation changeId phase stagingRelDir entries sourceWorktreeId sourceCheckout headOid priorSha256 nextSha256').every((k) => !(k in extra)), 'Test journal extra cannot override transaction identity or targets.');
        return extra;
      },
    };
    return wWL(root, ws, cTL(tid, txId), async (lw) => {
      cCp0(lw);
      nJC(lw, tid, txId);
      return journalWrite(root, lw, txId, op, tid, pairs, target.pfx, testOptions);
    });
  },
  recoverPlanJournalForTest = (r, ws, op, id) => {
    const root = qualificationTestRoot(r, ws); must([OP_POP, OP_AMEND, OP_SEED].includes(op), 'Unsupported plan recovery operation.');
    return (op === OP_POP ? rcP : op === OP_AMEND ? rcA : rcD)(root, id);
  },
  iQO = (op) => op === OP_REQ || op === OP_SIG,
  rGJs = (mG0) =>
    pnD(
      mG0,
      'journals',
      void 0,
      () =>
        lsD('.')
          .sort()
          .flatMap((n) => {
            cBs(n);
            if (/^\.tmp-\d+-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(n)) {
              must(rgF(ls0(n)), 'Invalid qualification journal temporary file.');
              return [];
            }
            must(n.endsWith('.json'));
            const txId = vTx(n.slice(0, -5)),
              jr0 = pJs(utf8(rFd(n).bytes), n);
            must(isO(jr0));
            return [{ txId, journal: jr0 }];
          }),
      true,
    ) ?? [],
  fCJ = (ents, curTx, tid) =>
    ents.find(({ txId, journal: o }) => {
      must(txId !== curTx || o.transactionId === curTx);
      return !(o.transactionId === curTx && txId === curTx) && (o.changeId === tid || !strP(o.changeId) || o.operation === 'archive' || (tid === QID && iQO(o.operation)));
    }) ?? null,
  cTL = (id, txId, scoped = true) => (vTx(txId), [{ kind: 'archive' }, { kind: 'writer', ...(scoped ? { id, targetId: id } : {}) }, { kind: 'change', id, targetId: id }, { kind: 'transaction', id, targetId: txId }]),
  nCH = (ents, txId, tid) => {
    const hit = fCJ(ents, txId, tid);
    must(!hit, `Conflicting pending journal ${hit?.journal.transactionId || hit?.txId} blocks recovery of ${txId}`);
  },
  nJC = (ws, id, txId) => {
    vTx(txId);
    const ents = rGJs(mGt(ws));
    must(ents.every((e) => e.txId !== txId));
    nCH(ents, txId, id);
  },
  rCW = async (wt0, id) => {
    cCI(id);
    const r = real(wt0);
    return { r, ws: await rQW(r) };
  },
  wCT = async (wt0, id, scoped, fn) => {
    const { r, ws } = await rCW(wt0, id),
      txId = vTx(uuid());
    return wWL(r, ws, cTL(id, txId, scoped), async (lw) => {
      cCp0(lw);
      nJC(lw, id, txId);
      return fn({ r, lw, txId });
    });
  },
  pkR = (gitDir, tid, pred, mErr) => {
    const ents = rGJs(gitDir),
      ids = ents.filter(pred).map(({ txId }) => txId);
    must(ids.length <= 1, mErr);
    if (!ids.length) return { txId: null, ents, hasConflict: !!fCJ(ents, '', tid) };
    nCH(ents, ids[0], tid);
    return { txId: ids[0], ents, hasConflict: false };
  },
  swO = async (r, ws, id, expOp, ownsOrphan = null) => {
    const lsUuid = (d, sfx) =>
      hRl(r, d)
        ? lsD(wtP(r, d))
            .sort()
            .map((n) => (sfx ? (n.endsWith(sfx) ? n.slice(0, -5) : '') : n))
            .filter((c) => U4R.test(c))
        : [];
    for (const tx of new Set([...lsUuid(JRD, '.json'), ...lsUuid(STD, '')]))
      await wWL(r, ws, cTL(id, tx, false), async (lw) => {
        if (hGJ(mGt(lw), tx)) return;
        const mRel = mJR(tx),
          m = hRl(r, mRel) ? rJR(r, mRel) : null;
        if (m && ((m.changeId !== void 0 && m.changeId !== id) || (m.operation !== void 0 && expOp && !(isA(expOp) ? expOp.includes(m.operation) : m.operation === expOp)))) return;
        if (!m && ownsOrphan && !ownsOrphan(tx)) return;
        if (m) rmJ(r, mRel, RTD);
        cleanStg(r, sDO(tx), lw, true);
      });
  },
  rJRc = async (r, ws, tid, scoped, pred, mErr, onEmpty, recFn) => {
    const pre = pkR(mGt(ws), tid, pred, mErr);
    if (!pre.txId) {
      await onEmpty?.(pre.hasConflict);
      return false;
    }
    const txId = pre.txId,
      sg0 = sDO(txId);
    return wWL(r, ws, cTL(tid, txId, scoped), async (lw) => {
      cCp0(lw);
      const cand = pkR(mGt(lw), tid, pred, mErr);
      if (!cand.txId) {
        nCH(cand.ents, txId, tid);
        must(!hGJ(mGt(lw), txId), mErr);
        rmJ(r, mJR(txId), RTD);
        return false;
      }
      must(cand.txId === txId, mErr);
      const j = cand.ents.find(e => e.txId === txId).journal;
      must(
        j.stagingRelDir === sg0 && j.schemaVersion === 1 && j.transactionFormatVersion === 1 && j.transactionId === txId && j.changeId === tid && sWC(j, lw) && sp0('committing prepared').includes(j.phase),
        'Bad stagingRelDir or precondition.',
      );
      pnD(mGt(lw), 'journals', void 0, (fd) => {
        const leaf = `${txId}.json`, file = fs.openSync(leaf, O_RDWR | O_NOFOLLOW);
        try { fs.fsyncSync(file); } finally { cl0(file); }
        fsJ(fd, leaf);
      });
      recFn({ r, lw, txId, stgDir: sg0, j });
      rtJ_(r, lw, txId, sg0);
      return true;
    });
  },
  rcCJ = async (wt0, id, op, recFn) => {
    must(!!op);
    const { r, ws } = await rCW(wt0, id),
      ok = await rJRc(
        r,
        ws,
        id,
        ![OP_POP, OP_SEED].includes(op),
        ({ journal: jr0 }) => jr0.changeId === id && jr0.operation === op,
        mMg(op),
        async (c) => {
          if (!c) await swO(r, ws, id, op);
        },
        (ctx) => {
          must(ctx.j.operation === op);
          recFn(ctx);
        },
      );
    if (ok) await swO(r, ws, id, op);
    return ok;
  },
  cDP0 = (r, ws, id, reqChange = true, zeroJ = false) => {
    if (zeroJ) must(!rGJs(mGt(ws)).length);
    const p = cgP(id),
      w = rWr(ws, false);
    must(!hRl(r, p.app) && !hRl(r, p.prog) && !hRl(r, p.cp) && w.owner === null && w.generation === 0);
    if (reqChange || hRl(r, p.cj)) {
      const rec = rVJ(r, 'change', p.cj);
      must(rec.id === id && (rec.status === void 0 || rec.status === 'draft'));
    }
    return p;
  },
  cPM = (r, ws, id, p, prop, req, tasks) => {
    must(!!nMd(prop).trim());
    pVJ('requirements', req, p.req);
    pVJ('tasks', tasks, p.tasks);
    wTS('ms-val-', (tmp) => {
      ptF(
        tmp,
        [['change.json', rRl(r, p.cj)], ...(hRl(r, p.des) ? [['design.md', rRl(r, p.des)]] : []), [PMD, prop], ['requirements.json', req], ['tasks.json', tasks]].map(([n, t]) => [`changes/${id}/${n}`, t]),
      );
      must(vCD(tmp, id, dMd.loadCanonicalSpecsMap(ws.missionSpecRoot)).valid);
    });
  },
  dST = (r, stgRel, entries) => {
    const sub = stgRel.slice(`${STD}/`.length);
    for (const e of entries) for (const k of [e.stagingRelPath, e.backupRelPath]) if (k) rmR(r, k, RTD);
    rES(r, STD, sub, RTD);
    rES(r, RTD, 'populate-staging');
    STM.delete(wtP(r, stgRel, RTD));
  },
  ppC = (wt0, id, cfg) => {
    must(isO(cfg));
    return wCT(wt0, id, false, ({ r, lw: ws, txId }) => {
      const p = cDP0(r, ws, id, true, true),
        hasP = cfg.proposalMd !== void 0,
        f = cfg.faultStage ?? null;
      must(hasP || hRl(r, p.prop));
      const prop = hasP ? String(cfg.proposalMd) : rRl(r, p.prop),
        stateDigest = dDg(r, p, !hasP),
        req = jDc(cfg.requirements),
        tasks = jDc(cfg.tasks),
        popFault = () => must(f !== 'prop', 'F_POP_P');
      journalWrite(r, ws, txId, OP_POP, id, [...(hasP ? [[p.prop, prop]] : []), [p.req, req], [p.tasks, tasks]], p.dir, {
        extra: () => ({ stateDigest }),
        check: () => cPM(r, ws, id, p, prop, req, tasks),
        ...(hasP ? { onFirst: popFault } : { onCom: popFault }),
        onDone: (stg, sgL) => {
          okC(ws, id);
          if (f === 'cln') {
            dST(
              r,
              stg,
              sgL.map((s) => s.entry),
            );
            fail('F_POP_C');
          }
        },
        fault: f,
      });
    });
  },
  rcP = (wt0, id) =>
    rcCJ(wt0, id, OP_POP, ({ r, lw: ws, txId, stgDir: sg0, j }) => {
      const p = cDP0(r, ws, id, true),
        t = isA(j.entries) ? j.entries.map((x) => x?.path) : [];
      must(
        h6P(j.stateDigest) &&
          t.length >= 2 &&
          t.length <= 3 &&
          new Set(t).size === t.length &&
          t.includes(p.req) &&
          t.includes(p.tasks) &&
          t.every((x) => [p.req, p.tasks, p.prop].includes(x)) &&
          dDg(r, p, !t.includes(p.prop)) === j.stateDigest,
      );
      recEntries(
        r,
        sg0,
        j,
        txId,
        t,
        p.dir,
        (bytes, rel) => {
          const txt = u8d.decode(bytes);
          if (rel === p.req) pVJ('requirements', txt, rel);
          else if (rel === p.tasks) pVJ('tasks', txt, rel);
          else must(!!nMd(txt).trim());
        },
        null,
        (finalMap, phase) => {
          if (phase === 'committing') cPM(r, ws, id, p, finalMap.has(p.prop) ? u8d.decode(finalMap.get(p.prop)) : rRl(r, p.prop), u8d.decode(finalMap.get(p.req)), u8d.decode(finalMap.get(p.tasks)));
        },
      );
      if (j.phase !== 'prepared') okC(ws, id);
    }),
  rAP = (r, ws, id, eRev, eOwn, eGen, pTxt0 = null) => {
    const p = cgP(id),
      pTxt = pTxt0 ?? rRl(r, p.prop),
      { manifest: mn0, revision: curRev, changeAbs } = cDg(r, id),
      writer = rWr(ws, false),
      chgRec = rVJ(r, 'change', p.cj),
      appRec = rVJ(r, 'approval', p.app),
      cp = eOwn === null ? rVJ(r, 'checkpoint', p.cp) : (must(!hRl(r, p.cp)), null);
    must(
      h6P(eRev) &&
        chgRec.id === id &&
        appRec.changeId === id &&
        appRec.revision === eRev &&
        pRO(mn0, pTxt) === eRev &&
        Number.isInteger(eGen) &&
        eGen > 0 &&
        writer.generation === eGen &&
        mOw(writer.owner, eOwn, id) &&
        (!cp || (cp.changeId === id && !!cp.checkpointId && cp.revision === eRev && cp.writerGeneration === eGen)),
    );
    return {
      ...p,
      pTxt,
      changeAbs,
      curRev,
      manifest: mn0,
      writer,
      stateDigest: sh2(jcs([eRev, chgRec.status ?? null, writer.owner, writer.generation, cp?.checkpointId ?? null, mn0.filter((e) => e.path !== PMD)])),
    };
  },
  amP = (wt0, id, nextMd, { rev: rawRev, owner, gen, faultStage: f = null }) => {
    const rev = lo(rawRev ?? '');
    return wCT(wt0, id, true, ({ r, lw: ws, txId }) => {
      const nTxt = String(nextMd),
        b = rAP(r, ws, id, rev, owner, gen);
      must(b.curRev === rev && nMd(nTxt) !== nMd(b.pTxt) && pRO(b.manifest, nTxt) !== b.curRev);
      journalWrite(r, ws, txId, OP_AMEND, id, [[b.prop, nTxt]], b.dir, {
        extra: () => ({
          approvedRev: rev,
          owner: b.writer.owner,
          gen: b.writer.generation,
          priorProposal: b.pTxt,
          stateDigest: b.stateDigest,
        }),
        onPrep: () => {
          if (f === 'prepared') {
            wRl(r, b.prop, nTxt);
            fail('F_AMD_P');
          }
        },
        onCom: () => must(f !== 'committing', 'F_AMD_C'),
        onDone: () => fsD(b.changeAbs),
        fault: f,
      });
    });
  },
  rcA = (wt0, id) =>
    rcCJ(wt0, id, OP_AMEND, ({ r, lw: ws, txId, stgDir: sg0, j }) => {
      must(strP(j.priorProposal) && isA(j.entries) && j.entries.length === 1);
      const b = rAP(r, ws, id, j.approvedRev, j.owner, j.gen, j.priorProposal),
        [t] = j.entries;
      must(h6P(j.stateDigest) && b.stateDigest === j.stateDigest && h6P(t?.priorSha256) && t.priorSha256 !== t.nextSha256 && sh2(j.priorProposal) === t.priorSha256);
      let expRev = null;
      recEntries(r, sg0, j, txId, [b.prop], b.dir, (bytes) => {
        const txt = utf8(bytes);
        expRev = pRO(b.manifest, txt);
        must(nMd(txt) !== nMd(j.priorProposal) && expRev !== j.approvedRev);
      });
      must(cDg(r, id).revision === (j.phase === 'prepared' ? j.approvedRev : expRev));
      okC(ws, id);
    }),
  dmF = (id, mode) => {
    const p = cgP(id),
      cj = v1({ id, title: 'Damaged', createdAt: '2026-01-01T00:00:00.000Z' }),
      s = mSp({ capability: 'notes', title: 'Damaged', statement: 'D.', tasks: dfT('B', [BCR]) });
    return (
      mode === DMG_BEF
        ? [
            [p.cj, cj],
            [p.prop, prM('Damaged')],
            [p.req, s.requirements],
            [p.tasks, s.tasks],
          ]
        : [
            [NSP, v1({ capability: 'bad-cap', requirements: [] })],
            [p.cj, cj],
            [p.req, v1({ edits: [] })],
            [p.tasks, v1({ tasks: [{ id: 'T-bad', title: 'B', criteria: [], dependsOn: [] }], checks: [] })],
          ]
    ).map(([k, v]) => [k, strP(v) ? v : jDc(v)]);
  },
  sdD = async (wt0, id, mode, f = null) => {
    must(dmP(mode));
    await wCT(wt0, id, false, ({ r, lw: ws, txId }) => {
      cDP0(r, ws, id, false, true);
      journalWrite(r, ws, txId, OP_SEED, id, dmF(id, mode), MSD, {
        extra: () => ({ mode }),
        check: () => must(f !== 'pre', 'F_SD_0'),
        onPrep: (_s, stg) => {
          if (f === 'prepared') {
            wBf(r, stg[0].entry.path, stg[0].nb, MSD);
            fail('F_SD_P');
          }
        },
        onFirst: () => must(f !== 'committing', 'F_SD_C'),
      });
    });
  },
  rDD = (r, id) => {
    for (const [pr, b] of [
      [CHD, id],
      [MSD, 'specs'],
    ])
      rES(r, pr, b);
  },
  rcD = (wt0, id) =>
    rcCJ(wt0, id, OP_SEED, ({ r, lw: ws, txId, stgDir: sg0, j }) => {
      must(dmP(j.mode));
      const w = rWr(ws, false),
        expected = dmF(id, j.mode),
        expMap = new Map(expected);
      must(w.owner === null && w.generation === 0);
      recEntries(
        r,
        sg0,
        j,
        txId,
        expected.map(([rel]) => rel),
        MSD,
        (bytes, rel) => {
          const txt = u8d.decode(bytes);
          if (rel.endsWith('.json')) pJs(txt, rel);
          must(txt === expMap.get(rel));
        },
      );
      if (j.phase === 'prepared') rDD(r, id);
    }),
  mDR = async (pf0, { mode, changeId, family: fm0 = FMS, faultStage: flS = null }) => {
    must(dmP(mode));
    cCI(changeId);
    const r = mGR(pf0);
    try {
      await inR(r, fm0);
      await sdD(r, changeId, mode, flS);
      return r;
    } catch (e) {
      try {
        cleanDirs(r);
      } catch {
        void 0;
      }
      throw e;
    }
  },
  fSn = (wtR, relStart = '') => {
    const rt0 = real(wtR),
      map = new Map(),
      put = (k, kind, st, sz, h) =>
        map.set(k, {
          kind,
          mode: Number(st.mode & 511n),
          sz,
          m: st.mtimeNs,
          c: st.ctimeNs,
          sha256: h,
        }),
      walk = (rel) => {
        const abs = rel ? sWP(rt0, rel) : rt0;
        if (!has0(abs)) return;
        const dSt = lstat(abs, { bigint: true });
        must(!isSym(dSt));
        put(rel || '.', 'dir', dSt, 0, '');
        for (const n of lsD(abs).sort()) {
          const cRel = rel ? `${rel}/${n}` : n,
            cAbs = sWP(rt0, cRel),
            lst = lstat(cAbs, { bigint: true });
          if (isSym(lst)) {
            const t = fs.readlinkSync(cAbs, 'utf8');
            put(cRel, 'symlink', lst, Buffer.byteLength(t), sh2(t));
          } else if (lst.isDirectory()) walk(cRel);
          else if (lst.isFile()) {
            const { bytes } = rFd(cAbs);
            put(cRel, 'file', lst, bytes.length, sh2(bytes));
          } else put(cRel, 'special', lst, 0, `${lst.mode}`);
        }
      };
    walk(relStart);
    return map;
  },
  sDf = (aIn, bIn, { compareMtime = true, compareMode = true, allowLockDirMtime = false } = {}) => {
    const a = aIn instanceof Map ? aIn : aIn.fsSnap,
      b = bIn instanceof Map ? bIn : bIn.fsSnap;
    let d = 0;
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const p = a.get(k),
        n = b.get(k);
      if (
        !p ||
        !n ||
        p.kind !== n.kind ||
        (compareMode && (compareMode === 'executable' ? p.kind === 'file' && !!(p.mode & 64) !== !!(n.mode & 64) : p.mode !== n.mode)) ||
        p.sz !== n.sz ||
        p.sha256 !== n.sha256 ||
        (compareMtime && !(allowLockDirMtime && p.kind === 'dir' && (k === `${MS_GIT}/locks` || k.startsWith(`${MS_GIT}/locks/`))) && (p.m !== n.m || p.c !== n.c))
      )
        d++;
    }
    if (!(aIn instanceof Map)) {
      for (const f of sp0('gitStatus gitIndex headSha')) if (aIn[f] !== bIn[f]) d++;
    }
    return d;
  },
  mSn = (wt0, sk0) => new Map([...fSn(wt0)].filter(([p]) => p === 'MISSIONSPEC.md' || p === MSD || p.startsWith(`${MSD}/`) || p === sk0 || p.startsWith(`${sk0}/`))),
  VUL = pathToFileURL(pj_(SND, VRF)).href,
  mCJ = (body) =>
    `(async()=>{const fs=await import("node:fs"),{readRegularNonSymlinkWorktreeFile:rf,sha256Hex:sha256}=await import(${JSON.stringify(VUL)}),r=fs.realpathSync.native(process.cwd()),rd=(p,x)=>rf(r,p,x).bytes;${body}})().catch(()=>process.exit(1));`,
  mNC = (id, s) => ({
    id,
    runner: 'local',
    argv: [NDB, ...(isA(s) ? s : ['-e', s])],
    cwd: '.',
    timeoutSeconds: 30,
  }),
  mSp = ({
    capability = 'installer',
    reqId = RQI,
    title = 'T',
    statement = 'S.',
    critId = CRI,
    evidenceMode = 'n\
one',
    checkIds,
    tasks = dfT(),
    checks = [],
    proposalMd: prM2,
  } = {}) => ({
    proposalMd: prM2,
    requirements: v1({
      edits: [
        {
          op: 'add',
          capability,
          requirementId: reqId,
          requirement: {
            id: reqId,
            title,
            statement,
            criteria: [{ id: critId, description: 'Criterion', evidenceMode, checkIds }],
          },
        },
      ],
    }),
    tasks: v1({ tasks, checks }),
  }),
  wPs = (o) => wMd({ outcome: 'passed', headlessApproveRejected: true, ...o }),
  iCF = (r) => r.code !== 0 && r.envelope?.ok === false,
  cOk = (cwd, args, o) => ivC(cwd, args, { ...o, ...OK0 }),
  inR = (wt0, fm0 = FMS) => cOk(wt0, ['init', '--agents', fm0, '--yes']),
  nwC = (wt0, id, title = id) => cOk(wt0, ['change', 'new', id, '--title', title]),
  clA = (id, sess, rev, ex0 = []) => ['resume', id, '--claim', '--session', sess, '--revision', rev, ...ex0],
  ptF = (wt0, pairs, pfx) => {
    for (const [rel, txt] of pairs) wRl(wt0, rel, txt, pfx);
  },
  bnR = (wt0) => ({
    put: (r, t, p) => wRl(wt0, r, t, p),
    putJson: (r, o, p) => wJR(wt0, r, o, p),
    putFiles: (ps, p) => ptF(wt0, ps, p),
    txt: (r, p) => rRl(wt0, r, p),
    json: (r, p) => rJR(wt0, r, p),
    bytes: (r, p) => rBy(wt0, r, p),
    sha: (r, p) => sRl(wt0, r, p),
    has: (r, p) => hRl(wt0, r, p),
    rm: (r, p) => rmR(wt0, r, p),
    abs: (r, p) => wtP(wt0, r, p),
    git: (a, o) => gSy(wt0, a, o),
    cli: (a, o) => ivC(wt0, a, o),
    ok: (a, o) => cOk(wt0, a, o),
    commit: (m, s) => cmS(wt0, m, s),
    claim: (id, r, s, c, ref) => clSs(wt0, id, r, s, c, ref),
  }),
  chA = async (wt0, clId, ss0, snR0) => {
    if (!DSK.includes(clId)) return { adpArgs: [], instId: null, chRes: null };
    const chRes = await cOk(wt0, ['adapter', 'challenge', '--host', clId, '--session', ss0, ...(snR0 ? ['--sentinel', snR0] : [])]),
      instId = dOf(chRes).adapterInstanceId;
    return { adpArgs: ['--host', clId, '--adapter-instance', instId], instId, chRes };
  },
  cmS = (wt0, msg, spec = '.') => {
    gSy(wt0, ['add', spec]);
    gSy(wt0, ['commit', '-m', msg]);
  },
  stR = async (wt0, id) => dOf(await cOk(wt0, ['status', id])).revision,
  clSs = async (wt0, id, rev, sess, clId = null, hRf = null) => {
    const { adpArgs } = clId ? await chA(wt0, clId, sess) : { adpArgs: [] },
      generation = dOf(await cOk(wt0, clA(id, sess, rev, [...(hRf ? ['--handoff-ref', hRf] : []), ...adpArgs]))).generation,
      gen = String(generation);
    return { generation, gen, fc: fnC(wt0, id, rev, sess, gen) };
  },
  btC = async (wt0, fm0, id, title, spec) => {
    await inR(wt0, fm0);
    await nwC(wt0, id, title);
    await ppC(wt0, id, spec);
    const rv0 = await stR(wt0, id);
    await apT(wt0, id, rv0);
    return rv0;
  },
  wRp = async (pfx, fn) => {
    const r = mGR(pfx);
    try {
      return await fn(r, bnR(r));
    } finally {
      cleanDirs(r);
    }
  },
  stE = (wt0, rel, sTxt, wTxt) => {
    wRl(wt0, rel, sTxt);
    gSy(wt0, ['add', rel]);
    wRl(wt0, rel, wTxt);
  },
  mLy = (wt0, rel, sTxt, wTxt) => gSy(wt0, ['show', `:${rel}`], U8) === sTxt && rRl(wt0, rel) === wTxt,
  fnC = (wt0, chg, rev, sess, gen) => {
    const cli = (a, o = {}) => ivC(wt0, [...a, '--revision', rev, '--session', sess, '--generation', String(gen)], o),
      ok = (a, o) => cli(a, { ...o, ...OK0 }),
      task = (tid, act, o) => cli(['task', chg, tid, act], o),
      done = async (tid) => {
        for (const a of [
          'star\
t',
          'done',
        ])
          await task(tid, a, OK0);
      };
    return {
      cli,
      ok,
      task,
      done,
      finish: async (tid, m) => {
        await done(tid);
        cmS(wt0, m);
      },
      pause: async (nextAction, shutdownReceiptId = uuid()) => {
        const d = dOf(
          await ok(['pause', chg], {
            stdin: JSON.stringify(v1({ shutdownReceiptId, nextAction })),
          }),
        );
        return { handoffRef: d.handoffRef, checkpointId: d.checkpointId, shutdownReceiptId };
      },
      check: (cid) => ok(['check', 'run', chg, cid]),
      archive: () => ok(['archive', chg]),
    };
  },
  runE2e1 = (clId) => {
    const fm0 = fmO(clId),
      sk0 = SKD[fm0],
      chg = CIN,
      noteArgs = [
        'note.txt',
        'staged\n',
        'stag\
ed\nunstaged\n',
      ];
    return wRp('ms-e2e1', async (wt0, rp) => {
      await inR(wt0, fm0);
      rp.commit('init');
      const snap1 = mSn(wt0, sk0),
        init2 = await inR(wt0, fm0),
        byC = sDf(snap1, mSn(wt0, sk0), { compareMtime: false }),
        skillRel = `${sk0}/missionspec/SKILL.md`,
        orig = rp.txt(skillRel),
        edited = `${orig}
<!-- ${clId} -->
`;
      must(!dOf(init2).created.length && !dOf(init2).updated.length && byC === 0);
      rp.put(skillRel, edited);
      const initEd = await rp.cli(['init', '--agents', fm0, '--yes']),
        a14Ok = iCE(initEd, 4, 'FILE_CONFLICT') && dOf(initEd)?.conflicted?.includes(skillRel) && rp.txt(skillRel) === edited;
      must(a14Ok);
      rp.put(skillRel, orig);
      const t1 = `T-${ssI('a')}`,
        script = mCJ(`const c=JSON.parse(rd("${CFF}")),m=JSON.parse(rd("${MSD}/managed-skills.json"));if(c.schemaVersion!==1||m.schemaVersion!==1||!(m.files?.length>=8)||m.files.some((e)=>\
!e||sha256(rd(e.path))!==e.sha256))process.exit(1);`);
      await nwC(wt0, chg, 'Repeat init');
      await ppC(
        wt0,
        chg,
        mSp({
          evidenceMode: 'runnable',
          checkIds: [chg],
          tasks: [
            { id: t1, title: 'T1', criteria: [], dependsOn: [], infrastructureReason: 'F' },
            { id: TSI, title: 'T2', criteria: [CRI], dependsOn: [t1] },
          ],
          checks: [mNC(chg, script)],
        }),
      );
      const rv0 = await stR(wt0, chg);
      if (testOnly) return checkHeadlessApproval(wt0, chg, rv0);
      await apT(wt0, chg, rv0);
      const { fc: fc1 } = await rp.claim(chg, rv0, S1, clId);
      await fc1.done(t1);
      await fc1.task(TSI, 'start', OK0);
      stE(wt0, ...noteArgs);
      const { handoffRef: hRf } = await fc1.pause('Next'),
        { fc: fc2 } = await rp.claim(chg, rv0, S2, clId, hRf);
      must(mLy(wt0, ...noteArgs));
      await fc2.finish(TSI, 'done');
      const ckR = await fc2.check(chg);
      must(dOf(ckR)?.state === 'passed');
      const arR = await fc2.archive();
      must(rp.has(ISP));
      return wPs({
        revision: rv0,
        attemptId: dOf(ckR).attemptId,
        archived: arR.code === 0,
        cleanRepeatInitByteChanges: byC,
        a14PreservedEditedSkill: a14Ok,
      });
    });
  },
  bm2 = (abs) => {
    const b = new Date(Math.max(Date.now(), fs.statSync(abs).mtimeMs) + 2e3);
    fs.utimesSync(abs, b, b);
  },
  iSn = (wt0) => fSn(wt0, '.git').get('.git/index'),
  sIx = (a, b) => !!(a && b && a.sha256 === b.sha256 && a.m === b.m && a.c === b.c),
  nEB = (f) => lo(bn(String(f ?? '')).replace(/\.exe$/i, '')),
  sLn = (list) => {
    const isGit = (l) => nEB(l.file) === 'git' || nEB(l.effFile) === 'git';
    return { git: list.filter(isGit), nonGit: list.filter((l) => !isGit(l)) };
  },
  UDF = sp0('diff --no-ext-diff --no-textconv --name-only HEAD'),
  CDF = ['diff', '--cached', ...UDF.slice(1)],
  GSZ = ['status', '--porcelain=v1', '-z', '--untracked-files=all', NSB],
  oLn = async (fn) => {
    const prev = lCx.getStore(),
      ctx = { launches: [], curWrap: null };
    if (!prev) installQualificationObservers();
    observerDepth++;
    return lCx.run(ctx, async () => {
      try {
        return { result: await fn(), launches: ctx.launches };
      } finally {
        if (--observerDepth === 0) restoreQualificationObservers();
      }
    });
  },
  cLC = async (wt0, rp, appArgs, obsG) => {
    await wTA('ms-shim-', (shD) =>
      wRp('ms-lctrl', async (ctR, cr) => {
        const [noLocks, noLazy] = OFL,
          verProbe = [...OFL, '--version'],
          { gitAbs: rpG } = cGD(wt0),
          rpO = rp.abs('.git/objects', '.git'),
          vEnv = mOE(),
          objEnv = { ...vEnv, GIT_OBJECT_DIRECTORY: rpO },
          wDr = (sub, g = rpG, wt = wt0, p = OPR) => oGA(sub, g, wt, p),
          withCfg = (p, sub = GSZ) => wDr(sub, rpG, wt0, p),
          stCmd = wDr(GSZ),
          lsCmd = wDr(GLS),
          okGit = (a, env = vEnv) => oGr(a, env ? { effectiveEnv: env } : void 0),
          allowsW = (sub, g, w, p) => okGit(wDr(sub, g, w, p)),
          obsL = async (fn) => (await oLn(fn)).launches,
          waitSpawn = (sp, bin, a, o) =>
            new Promise((res, rej) =>
              sp(bin, a, { cwd: wt0, env: vEnv, stdio: 'ignore', ...o })
                .once('error', rej)
                .once('exit', res),
            ),
          dynPairs = ['core.autocrlf=input', ...FNT, ...sp0('textconv= command= cachetextconv=false').map((s) => `diff.drv.${s}`)],
          lWt = pj_(shD, 'linked-wt'),
          { gitAbs: ctG } = cGD(ctR);
        cr.git(['worktree', 'add', lWt, '-b', 'linked-wt']);
        const lGit = chkDotGit(lWt).gitAdminDir,
          symGit = mSD(shD, rpG),
          symWt = mSD(shD, wt0, 'sym-wt'),
          gitFile = pj_(shD, 'gitfile');
        wEF(shD, 'gitfile', tBf('gitdir: /tmp\n'), 384);
        must(
          [...[...GTP].map((t) => t.split('\0')), CDF].every((s) => allowsW(s)) &&
            okGit(verProbe) &&
            okGit(withCfg([...OPR, ...dynPairs])) &&
            allowsW(GSZ, lGit, lWt) &&
            !okGit(verProbe, objEnv) &&
            !okGit(stCmd, null) &&
            [
              [ctG, lWt],
              [lGit, ctR],
              [symGit, wt0],
              [rpG, symWt],
              [gitFile, wt0],
              [rpG, gitFile],
              [ctG, wt0],
              [rpG, null],
              [null, wt0],
              [null, null],
            ].every(([g, w]) => !allowsW(GSZ, g, w)),
        );
        cr.git(['worktree', 'remove', '--force', lWt]);
        wEx(
          ctR,
          '.git/commondir',
          `${rpG}
`,
          '.git',
          384,
        );
        must(
          !allowsW(GSZ, ctG, ctR) &&
            OEK.every((k) => !okGit(stCmd, fEn(oEn(vEnv).filter(([x]) => x !== k)))) &&
            [[G_LAZY, '0'], ['GIT_OBJECT_DIRECTORY', rpO], ...sp0('GIT_TRACE GIT_TRACE2_EVENT GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE').map((n) => [n, '1'])].every(([k, v]) => !okGit(stCmd, { ...vEnv, [k]: v })) &&
            [
              ['--version'],
              [noLocks, '--version'],
              [noLazy, '--version'],
              [...verProbe, '--build-options'],
              ...OPR.map((_, i) => withCfg(OPR.filter((__, j) => j !== i))),
              stCmd.slice(1),
              [noLocks, ...stCmd.slice(2)],
              stCmd.slice(2),
              withCfg([...OPR, OPR[0]]),
              wDr(GSZ.slice(0, -1)),
              ...sp0(
                'alias.status=!sh core.hooksPath=/tmp/evil core.attributesFile=/tmp/evil core.excludesFile=/tmp/evil filter.rec.clean=cat diff.drv.command=cat core.autocrlf=bogus diff.ignoreSubmodules=none status.submodulesummary=1 submodule.recurse=true',
              ).map((kv) => withCfg([...OPR, kv], SST)),
              wDr(UDF),
              ...'status -z --porcelain=v2 --untracked-files=all|status --porcelain|diff --no-index /etc/hosts a|hash-object -w a|symbolic-ref HEAD refs/heads/x|diff --output=/tmp/x'.split('|').map((s) => wDr(sp0(s))),
            ].every((b) => !okGit(b)),
        );
        const mapArgs = (fn) => ({ ...obsG, args: fn(obsG.args), effArgs: fn(obsG.effArgs) }),
          dRel = '.git/sharedindex.dummy';
        rp.abs(dRel, '.git');
        try {
          wEx(wt0, dRel, 'dummy', '.git', 384);
          const rejDummy = !oGL(obsG);
          must(rGR(wt0, dRel));
          rp.git(['update-index', '--split-index']);
          const rejSplit = !oGL(obsG),
            splitBytes = rp.bytes('.git/index', '.git');
          rp.git(['update-index', '--no-split-index']);
          must(
            rSI(wt0) >= 1 &&
              rejDummy &&
              rejSplit &&
              spX(splitBytes, 20) &&
              oGL(obsG) &&
              [
                ...OPR.map((kv) =>
                  mapArgs((a) => {
                    const i = a.findIndex((x, j) => x === '-c' && a[j + 1] === kv);
                    must(i >= 0);
                    return [...a.slice(0, i), ...a.slice(i + 2)];
                  }),
                ),
                mapArgs((a) => a.filter((x) => x !== NSB)),
                { ...obsG, effectiveEnv: { ...obsG.effectiveEnv, GIT_OBJECT_DIRECTORY: rpO } },
                mapArgs((a) => a.map((x) => (x.startsWith('--git-dir=') ? `--git-dir=${symGit}` : x))),
              ].every((l) => !oGL(l)),
          );
        } finally {
          rGR(wt0, dRel);
          rSI(wt0);
        }
        wEF(shD, ISW ? 'git.cmd' : 'git', tBf(ISW ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n'), 493);
        const sEnv = { ...vEnv, PATH: `${shD}${path.delimiter}${vEnv.PATH}` };
        must(
          okGit(stCmd, sEnv) &&
            [
              ['git', vEnv, true],
              ['git', sEnv, false],
              ['/nonexistent-ms-git/git', vEnv, void 0],
            ].every(([f, e, exp]) => rEI(f, e, wt0)?.matchesPinnedGit === exp),
        );
        const rawSp = oCp.get('spawn'),
          shimL = await obsL(async () => {
            for (const [a, env] of [
              [stCmd, vEnv],
              [stCmd, sEnv],
              [wDr(GSZ, symGit, wt0), vEnv],
              [stCmd, objEnv],
            ])
              cCp.execFileSync('git', a, { cwd: wt0, env, shell: false });
            for (const sp of [cCp.spawn, rawSp]) await waitSpawn(sp, PGT.realPath, lsCmd);
          }),
          spSync = (f, a, o) => cCp.spawnSync(f, a, { cwd: wt0, shell: false, ...o }),
          n0 = ['-e', '0'];
        must(
          shimL.length === 6 &&
            oGL(shimL[0]) &&
            shimL.slice(1, 4).every((l) => !oGL(l)) &&
            shimL[2].gitDirsOk === false &&
            shimL[3].gitDirsOk === false &&
            shimL[4].method === 'spawn' &&
            shimL[5].method === PSP &&
            shimL.slice(4).every(oGL) &&
            !oGL({ ...shimL[0], effFile: NDB }),
        );
        const pas = await obsL(async () => {
          const env = { ...vEnv, [G_OPT]: '1' };
          for (const a of [SST, UDF, CDF]) spSync(PGT.realPath, a, { env });
          for (const o of [{ env: { ONLY_K: '1' } }, {}]) spSync(NDB, n0, o);
        });
        must(
          pas.length === 5 &&
            pas.slice(0, 3).every((l) => l.effectiveEnv?.[G_OPT] === '1' && !okGit(l.effArgs, l.effectiveEnv)) &&
            pas[3].effectiveEnv?.ONLY_K === '1' &&
            pas[3].effectiveEnv?.PATH === void 0 &&
            strP(pas[4].effectiveEnv?.PATH),
        );
        const execNode = (a, cwd) => promisify(cCp.execFile)(NDB, a, { cwd, shell: false }),
          obsNonGit = async (fn) => sLn(await obsL(fn)).nonGit,
          bypass = await obsNonGit(async () => {
            await execNode(n0);
            await waitSpawn(rawSp, NDB, n0, { env: void 0 });
          });
        must(
          bypass.length === 2 &&
            bypass.some((l) => l.method === PSP && l.protoOk && !l.shellFalse) &&
            (
              await obsNonGit(async () => {
                await execNode(appArgs, wt0);
                esmSpawnSync(NDB, n0, { shell: false });
              })
            ).length === 2,
        );
      }),
    );
  },
  runE2e2 = (clId) => {
    const fm0 = fmO(clId),
      chg = 'notes-sort',
      chkCmd = ['check', 'run', chg, 't'],
      cNotes = 'src/count-notes.js';
    return wRp('ms-e2e2', async (wt0, rp) => {
      rp.putFiles(
        [
          ['notes', 'export const listNotes=(n)=>[...n];\n'],
          ['list-notes', 'export{listNotes}from"./notes.js";\n'],
          ['count-notes', 'export const countNotes=(n)=>n.length;\n'],
        ].map(([n, t]) => [`src/${n}.js`, t]),
      );
      const baseHash = rp.sha(cNotes);
      rp.commit('seed');
      await inR(wt0, fm0);
      must(!dOf(await rp.ok(['spec', 'list'])).capabilities.length);
      await nwC(
        wt0,
        chg,
        'Sort listN\
otes',
      );
      const args = [
        '-e',
        mCJ(
          'const{listNotes}=await import("data:text/javascript;base64,"+rd("src/notes.js","src").toString("base64")),sorted=listNotes(["z","a","m"]);console.log("__MSR__:"+JSON.stringify({ppid:process.ppid,execPath:process.execPath,execArgv:process.execArgv,argv:process.argv,shellWrapper:!!process.env.SHELL_WRAPPER,sorted}));if(sorted.join(",")!=="a,m,z")process.exit(1);',
        ),
      ];
      await ppC(
        wt0,
        chg,
        mSp({
          capability: 'notes',
          evidenceMode: 'runnable',
          checkIds: ['t'],
          checks: [mNC('t', args)],
        }),
      );
      const rv0 = await stR(wt0, chg);
      if (testOnly) return checkHeadlessApproval(wt0, chg, rv0);
      await apT(wt0, chg, rv0);
      const { fc } = await rp.claim(chg, rv0, S3, clId),
        { result: preRes, launches: preL } = await oLn(() => fc.cli(chkCmd));
      must(preRes.code === 5 && dOf(preRes)?.state === 'failed');
      rp.put('src/notes.js', 'export const listNotes=(n)=>[...n].sort();\n');
      await fc.finish(TSI, 'sort');
      const { result: passRes, launches: passL } = await oLn(() => fc.ok(chkCmd));
      must(dOf(passRes)?.state === 'passed');
      bm2(rp.abs('src/notes.js'));
      const idxB = iSn(wt0);
      for (const sub of [CDF, GSZ]) rp.git(sub);
      must(sIx(idxB, iSn(wt0)));
      const { git: preG, nonGit: preC } = sLn(preL),
        { git: passG, nonGit: passC } = sLn(passL),
        [obsG, obsLs, obsLt] = sp0('status ls-files ls-tree').map((k) => passG.find((l) => l.effArgs?.includes(k)));
      must(preC.length === 1 && passC.length === 1 && !!obsG && !!obsLs && !!obsLt && [obsG, obsLs, obsLt, { ...obsLs, method: PSP }].every(oGL));
      if (!cL1) {
        await cLC(wt0, rp, args, obsG);
        cL1 = true;
      }
      const checks = [...preC, ...passC],
        execBase = bn(NDB),
        realNode = real(NDB),
        okNode = (c) => strP(c) && !!c && has0(c) && real(c) === realNode,
        chkNode = (l) =>
          !!(
            l &&
            l.method ===
              '\
execFile' &&
            l.protoOk &&
            l.shellFalse &&
            !l.shell &&
            [l.file, l.effFile].every(okNode) &&
            bn(l.file) === execBase &&
            nEB(l.effFile) === 'node' &&
            [l.args, l.effArgs].every((a) => eqA(a, args))
          ),
        hasRunner = (a) => a.some((t) => RBN.has(nEB(t))),
        extCalls = [...preG, ...passG].filter((gl) => !oGL(gl)).length + checks.filter((l) => !chkNode(l) || hasRunner([l.effFile, ...(l.args || []), ...(l.effArgs || [])])).length,
        [preAtt, passAtt] = [preRes, passRes].map((r) => rp.json(cgR(chg, `evidence/attempts/${dOf(r).attemptId}.json`)));
      must(!chkNode({ ...checks[1], effArgs: [...args, '--extra'] }) && !chkNode({ ...checks[1], effFile: '/bin/sh' }));
      const [r0, r1] = checks.map((c) => {
          const p = '__MSR__:',
            h = String(c.stdout ?? '')
              .split(/\r?\n/)
              .filter((l) => l.startsWith(p));
          return h.length === 1 ? pJs(h[0].slice(p.length), p) : null;
        }),
        directOk =
          checks.every(chkNode) &&
          r0 &&
          r1 &&
          [r0, r1].every((r) => r.ppid === process.pid && okNode(r.execPath) && eqA(r.execArgv, args) && isA(r.argv) && r.argv.length === 1 && okNode(r.argv[0]) && r.shellWrapper === false) &&
          eqA(r0.sorted, ['z', 'a', 'm']) &&
          eqA(r1.sorted, ['a', 'm', 'z']) &&
          preAtt.state === 'failed' &&
          preAtt.result?.logDigest === sh2(checks[0].stdout) &&
          passAtt.state === 'passed' &&
          passAtt.result?.logDigest === sh2(checks[1].stdout) &&
          passAtt.runner === 'local' &&
          passAtt.result?.exitCode === 0;
      must(directOk && extCalls === 0);
      await fc.archive();
      const finalHash = rp.sha(cNotes),
        cap = dOf(await rp.ok(['spec', 'list']))?.capabilities?.[0]?.capability ?? null;
      must(cap === 'notes' && finalHash === baseHash && rp.json(NSP)?.requirements?.[0]?.id === RQI);
      return wPs({
        revision: rv0,
        countNotesBaselineHash: baseHash,
        countNotesFinalHash: finalHash,
        canonicalCapability: cap,
        directExecVerified: directOk,
        externalRunnerCalls: extCalls,
      });
    });
  },
  snR = (wt0) => {
    const fsSnap = fSn(wt0),
      gitStatus = gSy(wt0, [...FNT.flatMap((s) => ['-c', s]), ...GSZ], U8),
      gitIndex = gSy(wt0, GLS, U8);
    let headSha = null;
    try {
      headSha = gSy(wt0, RPH, { ...U8, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      headSha = null;
    }
    return { fsSnap, gitStatus, gitIndex, headSha };
  },
  c0D = async (wt0, chg, ref) => {
    const d = dOf(await cOk(wt0, ['resume', chg, '--handoff-ref', ref])).drift;
    must(!d.indexDriftPaths.length && !d.workingDriftPaths.length);
    return d;
  },
  WOB = O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND,
  iWF = (fl) => (typeof fl === 'number' ? (fl & WOB) !== 0 : strP(fl) && /[wa+]/.test(fl)),
  pMt = (wt0) => {
    for (const r of ['src/notes.js', ...(hRl(wt0, 't.txt') ? ['t.txt'] : [])]) bm2(wtP(wt0, r));
  },
  rOC = async (wt0, args, o = {}) => {
    must(pEnv[G_OPT] === void 0 && pEnv[G_LAZY] === void 0);
    if (o.primeMtime) pMt(wt0);
    const before = snR(wt0),
      { result: res, writeAttempts: wAt } = await wWr(() => ivC(wt0, args, o)),
      after = snR(wt0);
    if (o.primeMtime)
      must(
        sIx(
          before.fsSnap.get('.git/index'),
          after.fsSnap.get(
            '.\
git/index',
          ),
        ),
      );
    return { ...res, commandMutations: wAt + sDf(before, after) };
  },
  rQt = async (wt0, sArgs, specTgt, vArgs, o = {}) => {
    const shared = o.primeMtime ? { primeMtime: true } : {},
      okO = o.ok ? OK0 : void 0,
      out = { mutations: 0, resList: [] };
    for (const [k, a, opt] of [
      ['status', sArgs, okO],
      ['specList', ['spec', 'list'], okO],
      ['specShow', ['spec', 'show', specTgt], o.specShowOk ? OK0 : void 0],
      ['validate', vArgs, okO],
    ]) {
      const r = await rOC(wt0, a, { ...shared, ...opt });
      out[`${k}Res`] = r;
      out[k] = dOf(r);
      out.resList.push(r);
      out.mutations += r.commandMutations;
    }
    return out;
  },
  runHandoff = ({ id, senderClient, receiverClient }) => {
    const chg = CIN,
      mid = 'line2\nline3\n';
    return wRp('ms-ho', async (wt0, rp) => {
      rp.put(
        'app.txt',
        `line1
${mid}line4
`,
      );
      rp.commit('seed');
      const rv0 = await btC(wt0, FMS, chg, `Handoff ${id}`, mSp());
      rp.commit('approve', MSD);
      const { generation: sGen, fc: fc1 } = await rp.claim(chg, rv0, S1, senderClient);
      await fc1.task(TSI, 'start', OK0);
      stE(
        wt0,
        'app.txt',
        `line1-staged
${mid}line4
`,
        `line1-staged
${mid}line4-unstaged
`,
      );
      rp.put('u.txt', 'untracked-bytes\n');
      const sender = captureHandoffLayers(wt0),
        senderIndex = sender.index.get('app.txt')[0].bytes,
        senderWorking = sender.working.get('app.txt').bytes,
        untrackedBytes = sender.working.get('u.txt').bytes;
      must(senderIndex !== null && senderWorking !== null && untrackedBytes !== null && Buffer.compare(senderIndex, senderWorking) !== 0 && h6P(sender.untrackedDigest));
      const { handoffRef: hRf, shutdownReceiptId } = await fc1.pause(`Resume ${receiverClient}`);
      await c0D(wt0, chg, hRf);
      if (id === 'H6') {
        const claimArgs = async () => {
          const { adpArgs } = await chA(wt0, receiverClient, S2);
          return clA(chg, S2, rv0, [...adpArgs, '--handoff-ref', hRf]);
        };
        rp.git(['add', 'app.txt']);
        const indexDrift = compareHandoffLayers(sender, captureHandoffLayers(wt0));
        must(!indexDrift.indexLayerMatched && indexDrift.workingLayerMatched && iCE(await rp.cli(await claimArgs()), 4, 'HANDOFF_INDEX_DRIFT'));
        stE(wt0, 'app.txt', senderIndex, senderWorking);
        validateHandoffLayers(sender, captureHandoffLayers(wt0));
        rp.put('app.txt', Buffer.concat([senderWorking, tBf('working-drift\n')]));
        const workingDrift = compareHandoffLayers(sender, captureHandoffLayers(wt0));
        must(workingDrift.indexLayerMatched && !workingDrift.workingLayerMatched && iCE(await rp.cli(await claimArgs()), 4, 'HANDOFF_WORKTREE_DRIFT'));
        rp.put('app.txt', senderWorking);
        rp.put('u.txt', Buffer.concat([untrackedBytes, tBf('untracked-drift\n')]));
        const untrackedDrift = compareHandoffLayers(sender, captureHandoffLayers(wt0));
        must(untrackedDrift.indexLayerMatched && !untrackedDrift.workingLayerMatched && iCE(await rp.cli(await claimArgs()), 4, 'HANDOFF_WORKTREE_DRIFT'));
        rp.put('u.txt', untrackedBytes);
        validateHandoffLayers(sender, captureHandoffLayers(wt0));
        await c0D(wt0, chg, hRf);
      }
      const { generation: rGen } = await rp.claim(chg, rv0, S2, receiverClient, hRf),
        layers = validateHandoffLayers(sender, captureHandoffLayers(wt0)),
        before = snR(wt0),
        stale = await fc1.task(TSI, 'done'),
        reopenWrites = sDf(before, snR(wt0), { allowLockDirMtime: true });
      must(iCE(stale, 4, 'WRITER_STALE') && reopenWrites === 0);
      return wMd({
        headlessApproveRejected: true,
        senderClient,
        receiverClient,
        senderGeneration: sGen,
        receiverGeneration: rGen,
        handoffRef: hRf,
        shutdownReceiptId,
        ...layers,
        staleWriterErrorCode: 'WRITER_STALE',
        reopenedSenderWrites: reopenWrites,
      });
    });
  },
  runDl1 = async (dkI) => {
    const fm0 = fmO(dkI),
      [wt0, mRepo] = sp0('dl1 dl1m').map((k) => mGR(`ms-${k}`)),
      rp = bnR(wt0),
      [fltDir, extTmp] = sp0('flt dl1t').map((k) => mTD0(`ms-${k}-`)),
      chg = CIN,
      dChg = 'notes-sort',
      marker = pj_(fltDir, 'f.m'),
      fltCmd = `"${NDB.replace(/\\/g, '/')}" "${pj_(fltDir, 'f.mjs').replace(/\\/g, '/')}"`,
      qRun = (r, c, spec, all = false, o) => rQt(r, c ? ['status', c] : ['status'], spec, !all && c ? ['validate', c] : ['validate'], o),
      mkDmg = (p, id, mode) => mDR(`ms-${p}`, { changeId: id, mode, family: fm0 }),
      noMark = () => must(!has0(marker)),
      setFlt = (on) => {
        for (const [k, v] of [
          ['clean', fltCmd],
          ['required', 'true'],
        ])
          rp.git(['config', ...(on ? [`filter.rec.${k}`, v] : ['--unset-all', `filter.rec.${k}`])]);
      },
      okOpts = { primeMtime: true, ok: true },
      checkQ = () => qRun(wt0, chg, 'installer', false, okOpts),
      isErr1 = (r) => iCE(r, 1) && strP(r.envelope?.error?.code),
      isOk = (r) => r.code === 0 && r.envelope?.ok === true,
      hasFind = (r) => isErr1(r) && dOf(r)?.valid === false && dOf(r)?.findings?.length > 0,
      toPhase = (ok, mut) => ({
        outcome: ok && mut === 0 ? 'passed' : 'failed',
        repoMutations: mut,
        healthyAndDamagedVerified: ok,
      });
    wEx(
      fltDir,
      'f.mjs',
      `import*as fs from"node:fs";fs.writeFileSync(${JSON.stringify(marker)},"1");process.stdin.pipe(process.stdout);
`,
    );
    let dBef = null,
      dAft = null;
    try {
      const mQ = await qRun(mRepo, null, 'installer', true),
        missingOk = mQ.resList.every((r) => iCE(r, 1)) && mQ.mutations === 0;
      rp.putFiles([
        ['src/notes.js', 'export const listNotes=(n)=>[...n];\n'],
        ['.gitattributes', '*.txt filter=rec\n'],
        ['t.txt', 'tracked-alpha\n'],
      ]);
      rp.commit('seed');
      const rv0 = await btC(wt0, fm0, chg, 'Lookup', mSp());
      rp.commit('approved');
      setFlt(true);
      bm2(rp.abs('t.txt'));
      execFileSync(PGT.realPath, ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status'], {
        cwd: wt0,
        env: mGE(),
      });
      must(has0(marker));
      rmR(fltDir, 'f.m');
      pMt(wt0);
      must(sDf(snR(wt0), snR(wt0)) === 0);
      noMark();
      const probe = `${MSD}/.tmp-p-${process.pid}-${uuid()}`,
        nBef = snR(wt0);
      wEx(wt0, probe, 'x', MSD);
      rp.rm(probe, MSD);
      must(sDf(nBef, snR(wt0)) > 0);
      const trPath = pj_(wt0, 'trace2.ev'),
        trRes = await wEv({ GIT_TRACE2_EVENT: trPath }, () => rOC(wt0, ['status', '--json'], { primeMtime: true, ...OK0 }));
      must(trRes.commandMutations === 0 && !has0(trPath));
      noMark();
      const inTmp = mkR(wt0, 'tmp-in-wt'),
        extSnap = fSn(extTmp),
        inTmpQ = await wTE(inTmp, checkQ),
        extTmpQ = await wTE(extTmp, checkQ);
      must(inTmpQ.mutations === 0 && extTmpQ.mutations === 0 && !lsD(inTmp).length && sDf(extSnap, fSn(extTmp)) === 0);
      noMark();
      rmdir(inTmp);
      const bQ = await checkQ();
      dBef = await mkDmg('dmgb', dChg, DMG_BEF);
      const { req: dReq, tasks: dTsk } = cgP(dChg),
        [reqH, tskH] = [dReq, dTsk].map((x) => sRl(dBef, x));
      await th0(() => ppC(dBef, dChg, mSp({ capability: 'notes', proposalMd: '# R\n', tasks: dfT('B', [BCR]) })));
      must(!lsJ(mGt(await rWB(dBef))).length && reqH === sRl(dBef, dReq) && tskH === sRl(dBef, dTsk));
      const dQ = await qRun(dBef, dChg, 'notes'),
        dSess = ssI('0'),
        { adpArgs } = await chA(dBef, dkI, dSess),
        dfc = fnC(dBef, dChg, rv0, dSess, '1'),
        denied = [await ivC(dBef, clA(dChg, dSess, rv0, adpArgs)), await dfc.task(TSI, 'start'), await dfc.cli(['archive', dChg])].every(iCF),
        { fc } = await rp.claim(chg, rv0, ssI('4'), dkI);
      await fc.task(TSI, 'start', OK0);
      const actQ = await checkQ(),
        dStat = dQ.status;
      noMark();
      const bfO =
        missingOk &&
        actQ.status?.state === 'implementing' &&
        actQ.validate?.valid === true &&
        actQ.mutations === 0 &&
        denied &&
        bQ.status?.approvedRevision === rv0 &&
        isA(bQ.specList?.capabilities) &&
        bQ.specShowRes.code === 1 &&
        bQ.validate?.valid === true &&
        isOk(dQ.statusRes) &&
        dStat?.state === 'draft' &&
        !dStat.approvedRevision &&
        dStat.readiness?.canImplement === false &&
        dStat.readiness.blockers?.length > 0 &&
        isOk(dQ.specListRes) &&
        isErr1(dQ.specShowRes) &&
        hasFind(dQ.validateRes);
      setFlt(false);
      await fc.finish(TSI, 'done');
      await fc.archive();
      rp.commit('archived');
      setFlt(true);
      const aQ = await qRun(wt0, chg, CRI, true, { ...okOpts, specShowOk: true });
      noMark();
      dAft = await mkDmg('dmga', CBK, DMG_AFT);
      const daQ = await qRun(dAft, CBK, CRI, true),
        afO =
          aQ.status?.state === 'archived' && aQ.specList?.capabilities?.[0]?.capability === 'installer' && aQ.specShow?.record?.id === CRI && aQ.validate?.valid === true && daQ.resList.every(isErr1) && hasFind(daQ.validateRes);
      return wMd({
        beforeArchive: toPhase(
          bfO,
          [mQ, inTmpQ, extTmpQ, bQ, dQ, actQ].reduce((s, q) => s + q.mutations, trRes.commandMutations),
        ),
        afterArchive: toPhase(afO, aQ.mutations + daQ.mutations),
      });
    } finally {
      cleanDirs(wt0, mRepo, dBef, dAft, fltDir, extTmp);
    }
  },
  runAdapters = (dkI) => {
    const fm0 = fmO(dkI),
      err4 = (r, c) => iCE(r, 4, c),
      chg = CIN,
      badId = 'tampered-proof',
      eNotReady = 'ADAPTER_NOT_READY',
      eStopped = 'WRITER_CHECKOUT_STOPPED';
    return wRp('ms-adp', async (wt0, rp) => {
      const aCli = (sub, ex0, o) => rp.cli(['adapter', sub, ...ex0], o),
        rv0 = await btC(wt0, fm0, chg, 'Adapter', mSp());
      rp.commit('approved');
      const hs1 = ['--host', dkI, '--session', S1],
        sentRel = `${RTD}/sentinel.txt`,
        noAdp = await rp.cli(clA(chg, S1, rv0, hs1.slice(0, 2)));
      rp.put(sentRel, 'intact\n');
      const { adpArgs: args1, instId: inst1, chRes: ch1 } = await chA(wt0, dkI, S1, sentRel),
        sentAfter = rp.txt(sentRel),
        gen1 = String(dOf(await rp.ok(clA(chg, S1, rv0, args1))).generation),
        sg = ['--session', S1, '--generation', gen1],
        verifyW = (o) => aCli('verify-write', [...sg, '--instance', inst1, ...(o ? ['--path', 'src/a.txt'] : [])], o),
        recStop = (r, o) => aCli('record-stop', ['--reason', r, ...sg], o),
        shProof = (o) => aCli('shutdown-proof', ['--generation', gen1, '--change', chg], o),
        owns1 = () => {
          const w = rp.json(WRF);
          return w.generation === 1 && w.owner?.sessionId === S1;
        },
        a22 = err4(noAdp, eNotReady) && dOf(ch1)?.denialVerified === true && sentAfter === 'intact\n' && rp.has(`${MS_GIT}/grants/${gen1}.json`) && dOf(await verifyW(OK0))?.allowed === true,
        { adpArgs: compA } = await chA(wt0, dkI, S2),
        a38 = err4(await rp.cli(clA(chg, S2, rv0, compA)), 'WRITER_ACTIVE') && owns1(),
        setSup = (ov) =>
          cfgSup(wt0, {
            host: dkI,
            sessionId: S1,
            activeInstanceId: inst1,
            active: true,
            trusted: true,
            ...ov,
          }),
        lossStop = await recStop('adapter_lost', OK0),
        chLoss = await aCli('challenge', hs1);
      await setSup({ active: false, adapterLost: true, admissionClosed: false });
      const a27 = dOf(lossStop)?.admissionClosed === true && [chLoss, await verifyW()].every((r) => err4(r, eNotReady));
      await setSup({ shutdownUnconfirmed: true });
      const uncDrain = await recStop('drain'),
        uncProof = await shProof();
      rp.putJson(`${MS_GIT}/shutdown-proofs/${badId}.json`, v1({ shutdownProofId: badId, changeId: chg, generation: 999, confirmed: false }));
      const takeover = async (pid2, o) => {
          const { adpArgs } = await chA(wt0, dkI, S3);
          rqT();
          return rp.cli(['resume', chg, '--takeover', '--expected-generation', gen1, '--session', S3, '--revision', rv0, ...adpArgs, '--shutdown-proof', pid2], o);
        },
        a63 = [uncDrain, uncProof, await takeover(badId)].every((r) => err4(r, 'WRITER_SHUTDOWN_UNCONFIRMED')) && owns1();
      await setSup({ shutdownUnconfirmed: false, outstandingOperations: [] });
      const stopRes = await recStop('checkout_switch', OK0),
        vwStop = await verifyW(),
        taskStop = await fnC(wt0, chg, rv0, S1, gen1).task(TSI, 'start'),
        pid = dOf(await shProof(OK0))?.shutdownProofId,
        takeRes = await takeover(pid, OK0),
        a58 = a22 && dOf(stopRes)?.editState === 'checkout_stopped' && err4(vwStop, eStopped),
        a31 = a58 && err4(taskStop, eStopped) && !!pid && dOf(takeRes)?.generation === 2;
      must(a22 && a27 && a31 && a38 && a58 && a63);
      return wMd(fEn(sp0('A22 A27 A31 A38 A58 A63 a31CheckoutStoppedGrant a38CheckoutInUseGuard a58DesktopAdapterChallenge a63InvalidShutdownProofRejected').map((k) => [k, 'passed'])));
    });
  },
  runA34 = () => {
    const chg = 'a34-hops',
      hopPair = (k) => [
        `hop${k}.txt`,
        `hop${k}-staged
`,
        `hop${k}-staged
hop${k}-unstaged
`,
      ];
    return wRp('ms-a34', async (wt0, rp) => {
      for (let k = 1; k <= 3; k++)
        rp.put(
          `hop${k}.txt`,
          `seed${k}
`,
        );
      rp.commit('seed');
      const script = mCJ('for(let k=1;k<=3;k++)if(rd(`hop${k}.txt`).toString()!==`hop${k}-staged\\nhop${k}-unstaged\\n`)process.exit(1);'),
        rv0 = await btC(wt0, FMS, chg, 'A34', mSp({ evidenceMode: 'runnable', checkIds: ['c'], checks: [mNC('c', script)] }));
      rp.commit('approved');
      const clients = sp0('copilot-app chatgpt-desktop claude-desktop copilot-app'),
        hops = [];
      let hRf = null,
        lastFc = null;
      for (let i = 0; i < clients.length; i++) {
        const client = clients[i],
          sess = ssI('1', `0000000${i + 1}`);
        if (hRf) await c0D(wt0, chg, hRf);
        const { generation: gen, fc } = await rp.claim(chg, rv0, sess, client, hRf),
          layersOk = Array.from({ length: i }, (_, idx) => mLy(wt0, ...hopPair(idx + 1))).every(Boolean);
        must(layersOk);
        if (i === 0) await fc.task(TSI, 'start', OK0);
        if (i < clients.length - 1) {
          stE(wt0, ...hopPair(i + 1));
          hRf = (await fc.pause(`Hop ${i + 2}`)).handoffRef;
        } else lastFc = fc;
        hops.push({ client, generation: gen, stagedAndUnstagedVerified: layersOk });
      }
      await lastFc.finish(TSI, 'done');
      const ckR = await lastFc.check('c'),
        arR = await lastFc.archive();
      return wMd({
        headlessApproveRejected: true,
        hops,
        checkRunPassed: dOf(ckR).state === 'passed',
        archived: arR.code === 0,
      });
    });
  },
  th0 = async (fn, sub = null) => {
    let ok = false;
    try {
      await fn();
    } catch (e) {
      if (sub === null || (e instanceof Error && e.message.includes(sub))) ok = true;
      else throw e;
    }
    must(ok);
  },
  thA = async (fns, sub = null) => {
    for (const fn of fns) await th0(fn, sub);
  },
  sGJ = (ws, op, changeId, ex0 = {}, tx = uuid()) => {
    const rec = mJRc(ws, tx, op, changeId, sDO(tx), { entries: [], ...ex0 });
    return { tx, rec, sha: wGJ(mGt(ws), tx, rec) };
  },
  syT = (entries, tr = 1024) =>
    zlib.gzipSync(
      Buffer.concat([
        ...entries.flatMap(([p, c]) => {
          const b = tBf(c),
            rem = b.length % 512,
            h = Buffer.alloc(512);
          h.write(p);
          h.write(`0000644\0${'0000000\0'.repeat(2)}${b.length.toString(8).padStart(11, '0')}\0${'0'.repeat(11)}\0        0`, 100, 57, 'ascii');
          h.write('ustar\x0000', 257, 8, 'ascii');
          h.write(
            `${h
              .reduce((s, x) => s + x, 0)
              .toString(8)
              .padStart(6, '0')}\0 `,
            148,
            8,
            'ascii',
          );
          return [h, b, ...(rem ? [Buffer.alloc(512 - rem)] : [])];
        }),
        ...(tr ? [Buffer.alloc(tr)] : []),
      ]),
    ),
  runSelfTests = async () => {
    const tmpRoot = oTm(WTR),
      f012 = `ms-f012-${uuid().slice(0, 8)}`,
      h64 = (c) => c.repeat(64),
      dSig = `${'A'.repeat(86)}==`,
      pkgDoc = (ex = {}) => jDc({ name: PKN, version: PKV, ...ex }),
      bothClean = (d, m) =>
        thA(
          [cleanSnap, cleanDirs].map((fn) => () => fn(d)),
          m,
        ),
      omitKeys = (o, ks) => fEn(oEn(o).filter(([x]) => !ks.includes(x))),
      { writeAttempts: badW } = await wWr(async () => {
        await thA(
          ['../escape-', 'sub/nested-', 'foo\\bar-', '..bad-', '.', '..', 'c:bad-', '', 'a\0b', `../${f012}`].map((b) => () => mTD0(b)),
          'prefix',
        );
        await thA(
          [`../${f012}`, `${f012}/b`, '..', '.', ''].map((b) => () => mGR(b)),
          'prefix',
        );
      });
    must(badW === 0 && !has0(pj_(tmpRoot, f012)));
    const inDist = pj_(WTR, 'dist'),
      dBef = lsD(inDist).sort();
    await wTE(inDist, async () => {
      await thA([...[WTR, inDist].map((d) => () => otD(WTR, d)), () => mGR('ms-in'), () => bootstrapSnap(WTR, pj_(WTR, HRF), false, false)], 'strictly outside');
      must(eqA(lsD(inDist).sort(), dBef));
    });
    const snapSt = lstat(SND),
      snapFs = [DST, VRF, HRF].map((r) => lstat(pj_(SND, r)));
    must(rgD(snapSt) && dn(SND) === tmpRoot && snapFs.every(rgF) && (ISW || ((snapSt.mode & 511) === 448 && snapFs.every((s) => (s.mode & 511) === 292))));
    if (FSN) must(HRA === pj_(SND, HRF) && rHS(WTR) === HRS);
    const leakPfx = `ms-dm\
g-leak-${uuid().slice(0, 8)}`;
    for (const flS of ['pre', 'prepared']) {
      await th0(() => mDR(leakPfx, { changeId: CBK, mode: DMG_AFT, faultStage: flS }), 'F_SD_');
      must(lsD(tmpRoot).every((n) => !n.startsWith(leakPfx)));
    }
    const sDir = mTD0('ms-scratch-'),
      br0 = mGR('ms-bad'),
      qr0 = mGR('ms-qual'),
      bad = bnR(br0),
      q = bnR(qr0),
      slotOf = (rel) => ({
        put: (t) => q.put(rel, t),
        sha: () => q.sha(rel),
        txt: () => q.txt(rel),
        json: () => q.json(rel),
        has: () => q.has(rel),
        rm: () => q.rm(rel),
      }),
      [rq, bd, pj, hr] = [RQF, BDF, PKF, HRF].map(slotOf),
      pinBadGit = (fn) => pnD(br0, '.git', '.git', fn),
      rmBadSym = (n) => pinBadGit(() => (must(isSym(lstat(n))), unlink(n))),
      loadBadSnap = (inc = true) => loadWtSnap(br0, pj_(br0, HRF), false, inc);
    try {
      const unalloc = mkR(sDir, 'unalloc-700'),
        uSent = pj_(unalloc, 'keep.txt'),
        extDir = mkR(sDir, 'ext'),
        eSent = pj_(extDir, 's.txt'),
        idxEnv = mOE();
      chmod(unalloc, 448);
      wTx(uSent, 'intact\n');
      wTx(eSent, 'ext\n');
      await bothClean(unalloc, 'unallocated');
      must(rTx(uSent) === 'intact\n');
      const rSwap = mTD0('ms-rswap-'),
        rOrig = `${rSwap}-o`,
        rSent = pj_(rSwap, 's.txt');
      fs.renameSync(rSwap, rOrig);
      mkdir(rSwap, { mode: 448 });
      wTx(rSent, 'keep');
      try {
        await bothClean(rSwap, 'identity changed');
        must(rTx(rSent) === 'keep');
      } finally {
        unlink(rSent);
        rmdir(rSwap);
        fs.renameSync(rOrig, rSwap);
        cleanSnap(rSwap);
      }
      must(!has0(rSwap));
      const preSym = mTD0('ms-sym-');
      mSD(preSym, extDir, 'child');
      wEF(preSym, 'ro.txt', tBf('ro'), 292);
      cleanSnap(preSym);
      must(!has0(preSym) && rTx(eSent) === 'ext\n');
      const raceDir = mTD0('ms-race-'),
        raceCh = mkR(raceDir, 'child'),
        oChdir = process.chdir;
      wTx(pj_(raceCh, 'i.txt'), 'x');
      let swapped = false;
      process.chdir = function (t) {
        if (!swapped && t === 'child') {
          swapped = true;
          fs.renameSync('child', 'aside');
          mSD('.', extDir, 'child');
        }
        return oChdir.call(this, t);
      };
      try {
        await th0(() => cleanSnap(raceDir));
      } finally {
        process.chdir = oChdir;
        if (swapped) {
          unlink(pj_(raceDir, 'child'));
          fs.renameSync(pj_(raceDir, 'aside'), raceCh);
        }
        cleanSnap(raceDir);
      }
      must(swapped && !has0(raceDir) && rTx(eSent) === 'ext\n');
      const dRel = '.git/sharedindex.dummy';
      pinBadGit(() => fs.symlinkSync(eSent, 'sharedindex.dummy'));
      await thA([() => wEx(br0, dRel, 'dummy', '.git'), () => rGR(br0, dRel), () => rSI(br0)]);
      must(rTx(eSent) === 'ext\n');
      rmBadSym('sharedindex.dummy');
      wEx(br0, dRel, 'dummy', '.git');
      await th0(() => wEx(br0, dRel, 'dup', '.git'));
      must(rSI(br0) === 1 && !bad.has(dRel, '.git'));
      for (const [isSha256, expLen] of [
        [false, 20],
        [true, 32],
      ])
        await wTA('ms-idx-', async (r) => {
          const ir = bnR(r);
          ir.git(['init', '--template=', ...(isSha256 ? ['--object-format=sha256'] : []), '-b', 'main']);
          ir.put('a', 'x\n');
          ir.git(['add', 'a']);
          const { gitAbs: gd } = cGD(r),
            [stA, lsA] = [GSZ, GLS].map((s) => oGA(s, gd, r)),
            okA = (a) => oGr(a, { effectiveEnv: idxEnv });
          must(gHL(gd) === expLen);
          for (const ver of [2, 4]) {
            if (ver === 4) ir.git(['update-index', '--index-version', '4']);
            const ib = ir.bytes('.git/index', '.git'),
              { launches: iL } = await oLn(async () => {
                for (const a of [stA, lsA]) cCp.execFileSync(PGT.realPath, a, { cwd: r, env: idxEnv, shell: false });
              });
            must(ib.readUInt32BE(4) === ver && !spX(ib, expLen) && !spI(gd) && [stA, lsA].every(okA) && iL.length === 2 && iL.every(oGL));
          }
          if (isSha256) {
            ir.git(['-c', 'user.name=Q', '-c', 'user.email=q@e', 'commit', '-m', 'i']);
            const wt = pj_(sDir, 'wt256');
            ir.git(['worktree', 'add', wt, '-b', 'wt256']);
            const v = gWD(chkDotGit(wt).gitAdminDir, wt),
              cPath = pj_(v.gitAdminDir, 'commondir'),
              savedC = rTx(cPath),
              hop = mSD(v.gitAdminDir, extDir, 'sym-hop'),
              wtSt = oGA(GSZ, v.gitAdminDir, wt);
            must(!!v && gHL(v.gitAdminDir, v.gitCommonDir) === 32 && !spI(v.gitAdminDir, v.gitCommonDir) && okA(wtSt));
            wTx(cPath, 'sym-hop/../../..\n');
            try {
              await thA([() => chkDotGit(wt), () => cGA(wt)]);
              must(!gWD(v.gitAdminDir, wt) && !okA(wtSt));
            } finally {
              unlink(hop);
              wTx(cPath, savedC);
            }
            must(!!gWD(v.gitAdminDir, wt));
            ir.git([
              'worktree',
              'rem\
ove',
              '--force',
              wt,
            ]);
          }
          ir.git(['update-index', '--split-index']);
          must(spI(gd) && !okA(stA) && rSI(r) >= 1 && spX(ir.bytes('.git/index', '.git'), expLen) && spI(gd) && !okA(stA));
        });
      const fakeWt = mkR(sDir, 'fake'),
        tarDir = mkR(sDir, 'tar'),
        baseTar = [
          [`package/${PKF}`, JSON.stringify({ name: PKN, version: PKV })],
          ['package/Foo.txt', 'ok\n'],
        ];
      exT(syT(baseTar), mkR(tarDir, 'ok'));
      must(rRl(tarDir, 'ok/package/Foo.txt') === 'ok\n');
      for (const [sub, tr, ent, err] of [
        ['dup', 1024, [...baseTar, ['package/foo.txt', 'b\n']], 'Duplicate'],
        ['eof0', 0, baseTar, null],
        ['eof512', 512, baseTar, null],
      ]) {
        const d = mkR(tarDir, sub);
        await th0(() => exT(syT(ent, tr), d), err);
        must(!lsD(d).length);
      }
      const { gitAbs: qGit } = cGD(qr0);
      wEx(
        br0,
        '.git/commondir',
        `${qGit}
`,
        '.git',
      );
      await thA([() => chkDotGit(br0), () => rQW(br0)], CDE);
      must(bad.rm('.git/commondir', '.git'));
      pinBadGit(() => fs.symlinkSync('/nonexistent', 'commondir'));
      await th0(() => chkDotGit(br0), CDE);
      rmBadSym('commondir');
      wRl(
        fakeWt,
        '.git',
        `gitdir: ${qGit}
`,
      );
      await th0(() => cGA(fakeWt));
      for (const r of [HRF, VRF]) bad.put(r, rBy(WTR, r));
      bad.putFiles([
        ['schemas/p.json', '{}'],
        ['skills/p.md', '#'],
        [
          PKF,
          jDc({
            name: 'f009',
            version: '1.0.0',
            type: 'module',
            dependencies: { '@s/a': '1.0.0', pb: '1.0.0' },
          }),
        ],
        [DST, 'export{vA}from"@s/a";export{vB}from"pb";\n'],
      ]);
      const symJs = mSD(mkR(br0, 'dist/core'), pj_(br0, DST), 'symlink.js');
      await th0(() => loadBadSnap(false), 'Symlink');
      unlink(symJs);
      rmdir(dn(symJs));
      const putPkg = (sub, name, version, js, dependencies) => {
        const b = `node_modules/.store\
/${sub}/node_modules/${name}`;
        bad.putFiles([
          [`${b}/${PKF}`, jDc({ name, version, type: 'module', main: 'index.js', dependencies })],
          [`${b}/index.js`, js],
        ]);
        return pj_(br0, ...b.split('/'));
      };
      mkR(br0, 'node_modules/@s');
      for (const [i, v, pName, k, up] of [
        [1, '1.0.0', '@s/a', 'vA', '../..'],
        [2, '2.0.0', 'pb', 'vB', '..'],
      ]) {
        const sAbs = putPkg(
            `s${i}`,
            'dep',
            v,
            `export const v="${v}";
`,
          ),
          pAbs = putPkg(
            `p${i}`,
            pName,
            '1.0.0',
            `export{v as ${k}}from"dep";
`,
            { dep: v },
          );
        mSD(rs0(pAbs, up), sAbs, 'dep');
        mSD(pj_(br0, 'node_modules'), pAbs, pName);
      }
      const dpS = await loadBadSnap(),
        chkDep = () => verifyEntireSnapshotAgainstManifestSync(dpS.snapDir, dpS.manifest);
      try {
        must(dpS.distMod.vA === '1.0.0' && dpS.distMod.vB === '2.0.0' && [...fSn(dpS.snapDir).values()].every((e) => e.kind !== 'symlink') && lsD(pj_(dpS.snapDir, '.pkgs')).filter((n) => n.startsWith('dep-')).length === 2);
        chkDep();
        for (const r of [DST, VRF, 'node_modules/@s/a/index.js']) {
          const tAbs = pj_(dpS.snapDir, ...r.split('/')),
            origB = fs.readFileSync(tAbs);
          chmod(tAbs, 384);
          wTx(tAbs, 'globalThis.__MS_UNVERIFIED_IMPORT__=1;export{};\n');
          chmod(tAbs, 292);
          try {
            await thA([chkDep, () => finishSnapLoad(dpS, true)]);
            must(globalThis.__MS_UNVERIFIED_IMPORT__ === void 0);
          } finally {
            chmod(tAbs, 384);
            fs.writeFileSync(tAbs, origB);
            chmod(tAbs, 292);
          }
          chkDep();
        }
        const extraJs = pj_(dpS.snapDir, 'dist', 'unlisted.js');
        wEF(pj_(dpS.snapDir, 'dist'), 'unlisted.js', tBf('export{};\n'), 292);
        try {
          await th0(chkDep, 'Unlisted');
          await th0(() => finishSnapLoad(dpS, true));
        } finally {
          chmod(extraJs, 384);
          unlink(extraJs);
        }
        const depSrc = 'node_modules/.store/p1/node_modules/@s/a/index.js',
          origSrc = bad.txt(depSrc);
        bad.put(depSrc, '// m\n');
        try {
          await th0(chkDep);
        } finally {
          bad.put(depSrc, origSrc);
        }
        chkDep();
      } finally {
        cleanSnap(dpS.snapDir);
      }
      const spSnap = (a, o = {}) =>
          oCp.get('spawnSync')(NDB, a, {
            cwd: WTR,
            encoding: 'utf8',
            timeout: 60e3,
            shell: false,
            env: { ...pEnv, PATH: IPH, ...o.env },
            ...omitKeys(o, ['env']),
          }),
        envRes = spSnap([pj_(WTR, HRF), '--bad'], {
          env: {
            PATH: [dn(PGT.realPath), IPH].join(path.delimiter),
            MISSIONSPEC_SNAP: '1',
            MISSIONSPEC_SNAP_DIR:
              '\
/no-snap',
            MISSIONSPEC_WT_ROOT: '/no-root',
            MISSIONSPEC_HRN_SHA: h64('0'),
            MISSIONSPEC_SNAP_META: '[{"dev":0,"ino":0},{"dev":0,"ino":0}]',
          },
        }),
        sArgs = [pj_(SND, HRF), FD3F],
        devNullFd3 = spSnap(sArgs, { stdio: ['ignore', 'pipe', 'pipe', 'ignore'] }),
        f3P = pj_(sDir, 'f3.json');
      wTx(f3P, '{}\n');
      const f3Fd = fs.openSync(f3P, ORN);
      let fileFd3;
      try {
        fileFd3 = spSnap(sArgs, { stdio: ['ignore', 'pipe', 'pipe', f3Fd] });
      } finally {
        cl0(f3Fd);
      }
      must(typeof cleanupStagingDir === 'function', 'Qualification cleanup export mismatch.');
      must(
        envRes.status === 2 && String(envRes.stderr).includes('Usage: node'),
        `Qualification fd3 environment rejection mismatch (${envRes.status}${envRes.error ? `, ${envRes.error.code ?? envRes.error.message}` : ''}): ${String(envRes.stderr)
          .split(/\r?\n/)
          .filter((line) => /^Error:|^Usage:/.test(line))
          .slice(-2)
          .join(' ')}`,
      );
      must(
        devNullFd3.status !== 0 && /anonymous OS pipe|Invalid snapshot pipe/.test(String(devNullFd3.stderr)),
        `Qualification fd3 ignore rej\
ection mismatch (${devNullFd3.status}).`,
      );
      must(fileFd3.status !== 0 && String(fileFd3.stderr).includes('anonymous OS pipe'), `Qualification fd3 regular-file rejection mismatch (${fileFd3.status}).`);
      await inR(qr0, 'copilot');
      const oCf = q.txt(CFF),
        iWs = await rQW(qr0),
        jDir = pj_(mGt(iWs), 'journals'),
        commitReq = (ws) => wQT(qr0, ws, (lw, tx) => cQS(qr0, lw, tx, OP_REQ, '{}'));
      if (has0(jDir) && !lsD(jDir).length) rmdir(jDir);
      const mTx = uuid(),
        mRel = mJR(mTx),
        mSha = q.putJson(mRel, mJO(mTx)),
        applyProd = (sig, sha) => applyExternalQualificationSignature(qr0, sig, sha),
        z64 = h64('0');
      for (const [sv, rfv] of [
        [99, 1],
        [1, 99],
      ]) {
        q.putJson(CFF, { schemaVersion: sv, repositoryFormatVersion: rfv, hosts: ['copilot'] });
        await thA([() => commitReq(iWs), () => recoverQualificationJournal(qr0, iWs), () => applyProd(dSig, z64)], 'Unsupported');
        must(!has0(jDir) && !q.has(STD) && q.sha(mRel) === mSha && !rq.has());
      }
      q.put(CFF, oCf);
      q.rm(mRel);
      const newerSha = rq.put('{"schemaVersion":1}\n');
      await th0(() => applyProd(dSig, z64));
      must(rq.sha() === newerSha);
      rq.rm();
      for (const [f, tag, ex] of [
        ['prepared', 'P', false],
        ['committing', 'C', true],
      ]) {
        await th0(() => sdD(qr0, CBK, DMG_AFT, f), `F_SD_${tag}`);
        must((await rcD(qr0, CBK)) === true && q.has(NSP) === ex && q.has(cgR(CBK, ex ? 'tasks.json' : '')) === ex);
      }
      for (const [r] of dmF(CBK, DMG_AFT)) q.rm(r);
      rDD(qr0, CBK);
      await thA(
        [cleanStg, cleanupStagingDir].map((fn) => () => fn(qr0, `${STD}/../escape`)),
        'stagingRelDir',
      );
      const symTx = uuid(),
        symKeep = pj_(fakeWt, 'keep.txt'),
        symAbs = mSD(mkR(qr0, STD), fakeWt, symTx);
      wTx(symKeep, 'ok');
      await th0(() => cleanStg(qr0, sDO(symTx)), 'unbound');
      await th0(
        () => cleanupStagingDir(qr0, sDO(symTx)),
        'not \
a regular dir',
      );
      must(rTx(symKeep) === 'ok');
      unlink(symAbs);
      const uRel = sDO(uuid());
      q.put(`${uRel}/u.txt`, 'u\n', RTD);
      await th0(() => cleanStg(qr0, uRel), 'unbound');
      must(q.txt(`${uRel}/u.txt`, RTD) === 'u\n');
      await cleanupStagingDir(qr0, uRel);
      must(!q.has(uRel, RTD));
      const baseP = JSON.parse(JSON.stringify(vMd.createSyntheticQualificationBundle(), (k, v) => (k === 'isSyntheticSelfTest' ? void 0 : v)).replace(/([0-9a-f])\1{63}/g, (m) => sh2(m[0]))),
        oPkg = pkgDoc(),
        dPkg = pkgDoc({ description: 'dirty' }),
        stub5 = '// s5\n',
        reqKeep =
          '{"p":0\
}\n',
        blk = 'blocks recovery of',
        stubSha = hr.put(stub5);
      pj.put(oPkg);
      let prI = await rPr(qr0, stubSha);
      let release;
      const barrier = new Promise((resolve) => {
        release = resolve;
      });
      const competing = barrier.then(() => rq.put(reqKeep));
      release();
      const preReqSha = await competing;
      for (const mut of [() => pj.put(dPkg), () => q.git(['commit', '--allow-empty', '-m', 'd']), () => q.git(['checkout', '-b', 'drifted'])]) {
        mut();
        await th0(() => wSR(prI, baseP));
        must(rq.sha() === preReqSha);
        q.git(['checkout', '-f', '-B', 'main', prI.ws.headOid]);
        pj.put(oPkg);
        rq.put(reqKeep);
      }
      await th0(() => wSR(prI, baseP), 'Qualification signing request changed during suite');
      must(rq.sha() === preReqSha);
      prI = await rPr(qr0, stubSha);
      await wSR(prI, baseP);
      const emReq = rq.json();
      must(sSC(emReq, prI.ws, prI.pkgSha) && emReq.packageName === PKN && emReq.packageVersion === PKV);
      const qWs = await rQW(qr0),
        mG0 = mGt(qWs),
        hasJ = (tx) => hGJ(mG0, tx),
        jShaOf = (tx) => sRl(mG0, gJR(tx)),
        writeJ = (tx, rec) => wGJ(mG0, tx, rec),
        rmJ = (tx) => rmR(mG0, gJR(tx)),
        recProd = () => recoverQualificationJournal(qr0, qWs),
        eQF = (sub = null) => th0(recProd, sub),
        liveHead = async () => (await rQW(qr0)).headOid,
        stQ = (isSig, ph, pr, nx, ex = {}, wr = isSig) => {
          const [op, rel, pfx] = isSig ? [OP_SIG, BDF, QDR] : [OP_REQ, RQF, RTD],
            defEx = isSig ? {} : { packageJsonSha256: prI.pkgSha, harnessScriptSha256: stubSha },
            tx = uuid();
          q.rm(rel);
          if (pr !== null) q.put(rel, pr);
          const c = {
            journal: stageJournal(qr0, qWs, tx, op, QID, [[rel, nx]], pfx, ([e]) => ({ priorSha256: e.priorSha256, nextSha256: e.nextSha256, ...defEx, ...ex }), null, ph).journal,
            tx,
          };
          if (wr) q.put(rel, nx);
          return c;
        };
      for (const [ph, pr, disk, patch] of [
        ['prepared', '{"p":1}\n', '{"n":1}\n', { priorSha256: h64('a') }],
        ['committing', '{"p":2}\n', '{"p":2}\n', { nextSha256: h64('b') }],
      ]) {
        const { journal: jr0, tx } = stQ(false, ph, pr, '{"n":1}\n'),
          expSha = rq.put(disk),
          jSha = writeJ(tx, { ...jr0.record, ...patch });
        await eQF();
        must(rq.sha() === expSha && jShaOf(tx) === jSha);
        jr0.retire();
      }
      for (const pr of [null, '{"p":9}\n']) {
        const { journal: jr0, tx } = stQ(false, 'prepared', pr, '{"n":9}\n'),
          newer = rq.put(`{"n":${pr ? 2 : 1}}
`);
        await eQF('unrecognized SHA-256');
        must(rq.sha() === newer && hasJ(tx));
        await th0(() => commitReq(qWs), 'Conflicting pending journal');
        jr0.retire();
      }
      for (const [patch, sub] of [
        [{ stagingRelDir: RTD }, 'stagingRelDir'],
        [{ headOid: '0'.repeat(40) }, 'precondition'],
      ]) {
        const { tx } = sGJ(qWs, OP_REQ, QID, {
          priorSha256: null,
          nextSha256: h64('a'),
          packageJsonSha256: prI.pkgSha,
          harnessScriptSha256: stubSha,
          ...patch,
        });
        await eQF(sub);
        rmJ(tx);
      }
      must(rq.has());
      hr.put('//\n');
      const keepSha = rq.put('{"k":1}\n'),
        badJson = '{"bad":1}\n',
        nextJson =
          '\
{"next":1}\n',
        stB = (ph, pr, prH = null, fmt = 'signed', nx = nextJson, ex = {}, wr = true) =>
          stQ(
            true,
            ph,
            pr,
            nx,
            {
              requestSha256: keepSha,
              priorBundleFormat: fmt,
              priorHarnessScriptSha256: prH,
              ...ex,
            },
            wr,
          ),
        checkB = (exp, tx, expJ) => must(bd.txt() === exp && hasJ(tx) === expJ),
        retireStg = (c) => dST(qr0, c.journal.stagingRelDir, c.journal.record.entries),
        expPrepRej = async (c) => (await eQF(), checkB(nextJson, c.tx, true), c.journal.retire()),
        livePrep = stB('prepared', '{"u":1}\n', sh2('p')),
        lpRel = livePrep.journal.stagingRelDir;
      await thA([() => cleanStg(qr0, lpRel), () => cleanStg(qr0, lpRel, qWs), () => cleanupStagingDir(qr0, lpRel)], 'Active transaction');
      must(q.has(livePrep.journal.record.entries[0].stagingRelPath, RTD));
      await expPrepRej(livePrep);
      const { publicKey: pubK, privateKey: privK } = crypto.generateKeyPairSync('ed25519'),
        pubPem = pubK.export({ type: 'spki', format: 'pem' }).toString(),
        recPub = () => recoverQualificationSignature(pubPem, qr0, qWs),
        applyPub = (sig, sha) => applyQualificationSignature(pubPem, qr0, sig, sha),
        chkBndQ = () => cSg(q.bytes(BDF), stubSha, pubPem),
        mkReq5 = (p) => mSR(p, { harnessScriptSha256: stubSha }),
        priorH = sh2('vh'),
        sRO = (o) => crypto.sign(null, tBf(jcs(qAt(o))), privK).toString('base64'),
        signDoc = (o, h) => jDc(kVr(pubPem).incorporateSignature(o, sRO(o), { expectedHarnessScriptSha256: h })),
        vPr = signDoc(mSR(baseP, { harnessScriptSha256: priorH }), priorH);
      for (const rmStg of [false, true]) {
        const c = stB('prepared', vPr, priorH);
        if (!rmStg) {
          await eQF();
          checkB(nextJson, c.tx, true);
        } else {
          bd.put(vPr);
          retireStg(c);
        }
        await recPub();
        checkB(vPr, c.tx, false);
      }
      const pNull = stB('prepared', null, null, 'none');
      bd.rm();
      retireStg(pNull);
      await recProd();
      must(!bd.has() && !hasJ(pNull.tx));
      const lgO = omitKeys(baseP, sp0('executionMode packageName reapprovalAndArchiveRecovery qualificationAttestation')),
        lgD = jDc(lgO);
      must(iLB(lgO) && !cPy(lgO, { allowSynthetic: false }).valid);
      const pLeg = stB('prepared', lgD, null, FLG);
      await recProd();
      checkB(lgD, pLeg.tx, false);
      const pTamper = stB('prepared', lgD, null, FLG);
      q.put(`${pTamper.journal.stagingRelDir}/backup-${bn(BDF)}`, '{"t":1}\n', pTamper.journal.stagingRelDir);
      await expPrepRej(pTamper);
      hr.put(stub5);
      pj.put(oPkg);
      const sdS = bd.put(vPr),
        { qualificationAttestation: _a, ...fBn } = emReq,
        vBn = mkReq5(fBn),
        chkRej = async (sig, sha, expB = sdS) => {
          await thA([() => applyProd(dSig, sha), () => applyPub(sig, sha)]);
          must(bd.sha() === expB && rq.sha() === sha);
        };
      for (const [k, alt] of [
        ['sourceWorktreeId', ssI('9')],
        ['sourceCheckout', { kind: 'branch', ref: 'refs/heads/o' }],
        ['headOid', '12'.repeat(20)],
        ['packageJsonSha256', sh2('p')],
      ]) {
        await th0(() => mkReq5(omitKeys(fBn, [k])), 'context');
        await chkRej(sRO(vBn), q.putJson(RQF, omitKeys(vBn, [k])));
        const w = mkReq5({ ...fBn, [k]: alt });
        await chkRej(sRO(w), q.putJson(RQF, w));
      }
      prI = await rPr(qr0, stubSha);
      const emSha = await wSR(prI, baseP),
        emSig = sRO(rq.json());
      pj.put(dPkg);
      must((await liveHead()) === prI.ws.headOid);
      await chkRej(emSig, emSha);
      pj.put(oPkg);
      await chkRej(emSig, emSha, bd.put('{"nl":1}\n'));
      bd.put(lgD);
      await applyPub(emSig, emSha);
      chkBndQ();
      must(!rq.has() && !lsJ(mG0).length);
      const cCG = async (isSig, prD, nxD2, stageFn, extraPatches, afO) => {
          const slot = isSig ? bd : rq,
            recFn = isSig ? recPub : recProd,
            kPm = isSig ? pubPem : TPM,
            keep0 = isSig ? rq.sha() : null;
          hr.put(stub5);
          pj.put(oPkg);
          const prS = slot.put(prD),
            c = stageFn(),
            jSha = jShaOf(c.tx),
            failK = async (fns, expSha = prS, js = jSha) => {
              await thA(fns);
              must(slot.sha() === expSha && (!keep0 || rq.sha() === keep0) && jShaOf(c.tx) === js);
            };
          for (const [mut, rest] of [
            [() => pj.put(dPkg), () => pj.put(oPkg)],
            [() => hr.put('// dirty\n'), () => hr.put(stub5)],
          ]) {
            mut();
            must((await liveHead()) === qWs.headOid);
            await failK([recFn, () => pQR(kPm, qr0)]);
            must(slot.txt() === prD);
            await failK([recFn], slot.put(nxD2));
            slot.put(prD);
            rest();
          }
          for (const p of [{ packageJsonSha256: sh2('w') }, ...extraPatches]) await failK([recFn], prS, writeJ(c.tx, { ...c.journal.record, ...p }));
          writeJ(c.tx, c.journal.record);
          await recFn();
          afO();
          must(slot.txt() === nxD2 && !hasJ(c.tx) && !q.has(STD));
        },
        emReqDoc = jDc(vBn);
      await cCG(
        false,
        reqKeep,
        emReqDoc,
        () => stQ(false, 'committing', reqKeep, emReqDoc, {}, false),
        [{ harnessScriptSha256: sh2('h') }, { harnessScriptSha256: h64('a') }, { packageJsonSha256: h64('b') }],
        () => must(sSC(rq.json(), prI.ws, prI.pkgSha) && qAt(rq.json())?.harnessScriptSha256 === stubSha),
      );
      const reqSha = rq.sha(),
        nxD = signDoc(rq.json(), stubSha);
      await cCG(
        true,
        vPr,
        nxD,
        () => stB('committing', vPr, priorH, 'signed', nxD, { requestSha256: reqSha, packageJsonSha256: prI.pkgSha }, false),
        [],
        () => (chkBndQ(), must(!rq.has())),
      );
      baseP.packageVersion = '0.2.0';
      await verifySignatureRecoveryControls({
        stB,
        recPub,
        applyPub,
        bd,
        rq,
        hasJ,
        jShaOf,
        th0,
        reqSha,
        vPr,
        priorH,
        nxD,
        pkgSha: prI.pkgSha,
        otherNxD: signDoc(
          mkReq5({
            ...omitKeys(pJs(nxD, BDF), ['qualificationAttestation']),
            packageTarballSha256: sh2('different-package'),
          }),
          stubSha,
        ),
      });
      hr.put('//\n');
      rq.put('{"k":1}\n');
      const cCf = async (recFn, baseTx, baseSha, rels, cases) => {
          const snap = rels.map((r) => q.sha(r));
          for (const [cChg, cOp, sub] of cases) {
            const { tx, sha } = sGJ(qWs, cOp, cChg);
            await th0(recFn, sub);
            must(
              eqA(
                rels.map((r) => q.sha(r)),
                snap,
              ) &&
                jShaOf(baseTx) === baseSha &&
                jShaOf(tx) === sha,
            );
            rmJ(tx);
          }
        },
        cBad = stB('committing', null, null, 'none', badJson);
      await eQF();
      must(rq.has() && hasJ(cBad.tx));
      await cCf(
        recProd,
        cBad.tx,
        jShaOf(cBad.tx),
        [BDF, RQF],
        [
          [QID, OP_REQ, mMg('qualification')],
          ['other-change', 'archive', blk],
        ],
      );
      cBad.journal.retire();
      bd.rm();
      rq.rm();
      const rpC = CIN,
        repP = cgP(rpC);
      await nwC(qr0, rpC, 'Recovery');
      await th0(() => ppC(qr0, rpC, { ...mSp({ proposalMd: prM('F-008') }), faultStage: 'prop' }), 'F_POP_P');
      const { tx: oTx, rec: oRec, sha: oSha } = sGJ(qWs, OP_POP, 'other-change');
      q.putFiles([
        [mJR(oTx), jDc(oRec)],
        [`${oRec.stagingRelDir}/o.txt`, 'keep\n'],
      ]);
      must((await rcP(qr0, rpC)) === true && jShaOf(oTx) === oSha && q.has(mJR(oTx)) && q.txt(`${oRec.stagingRelDir}/o.txt`) === 'keep\n');
      rmJ(oTx);
      q.rm(mJR(oTx));
      await cleanupStagingDir(qr0, oRec.stagingRelDir);
      const [pReqSha, pTskSha] = [repP.req, repP.tasks].map((r) => q.sha(r)),
        nextS = mSp({
          title:
            '\
T2',
          tasks: dfT('ValidT2'),
        }),
        curWs = await rQW(qr0),
        sDig = dDg(qr0, repP, true);
      for (const badT of [null, jDc(v1({ tasks: dfT('Bad', [BCR]), checks: [] }))]) {
        const tx2 = uuid(),
          { journal: j2 } = stageJournal(
            qr0,
            curWs,
            tx2,
            OP_POP,
            rpC,
            [
              [repP.req, jDc(nextS.requirements)],
              [repP.tasks, badT ?? jDc(nextS.tasks)],
            ],
            repP.dir,
            () => ({ stateDigest: sDig }),
            null,
            'committing',
          );
        if (!badT) q.put(j2.record.entries[1].stagingRelPath, '{"corrupt":\n', j2.stagingRelDir);
        const j2Sha = jShaOf(tx2);
        await th0(() => rcP(qr0, rpC));
        must(q.sha(repP.req) === pReqSha && q.sha(repP.tasks) === pTskSha && jShaOf(tx2) === j2Sha);
        j2.retire();
      }
      const { tx: pTx, sha: pSha } = sGJ(curWs, OP_POP, rpC);
      await cCf(
        () => rcP(qr0, rpC),
        pTx,
        pSha,
        [repP.req],
        [
          ['other-change', 'archive', blk],
          [rpC, OP_AMEND, blk],
          [rpC, OP_POP, mMg(OP_POP)],
        ],
      );
      const orphan = stQ(false, 'prepared', null, '{"orphan":1}\n');
      await th0(() => orphan.journal.retire('auth'), 'F_RET_A');
      must(!hasJ(orphan.tx) && q.has(`${orphan.journal.stagingRelDir}/next-${bn(RQF)}`, RTD));
      await recProd();
      must(!q.has(orphan.journal.stagingRelDir, RTD));
    } finally {
      cleanDirs(qr0, br0, sDir);
    }
  },
  runReapproval = async () => {
    await runSelfTests();
    return wRp('ms-reap', (wt0, rp) =>
      wRp('qual-drift', async (dRepo, dr) => {
        const chg = 'reap',
          chgP = cgP(chg),
          pRel = chgP.prop;
        await inR(wt0);
        await nwC(wt0, chg, 'Reapproval');
        const baseCfg = mSp({ proposalMd: prM('Reapproval', 'Snapshots R1.') });
        for (const [f, msg] of [
          ['prop', 'F_POP_P'],
          ['mir', 'F_RET_M'],
          ['cln', 'F_POP_C'],
        ]) {
          await th0(() => ppC(wt0, chg, { ...baseCfg, faultStage: f }), msg);
          if (f === 'mir') must(rp.has(STD));
          must((await rcP(wt0, chg)) === true && !rp.has(STD));
        }
        const oTx = uuid(),
          oMir = mJR(oTx),
          oStg = `${STD}/${oTx}`;
        rp.putFiles([
          [oMir, jDc(mJO(oTx))],
          [`${oStg}/orphan.txt`, 'orphan\n'],
        ]);
        must((await rcP(wt0, chg)) === false && !rp.has(oMir) && !rp.has(oStg));
        const dRev = await btC(dRepo, FMS, chg, 'Reapproval', baseCfg),
          { gen: dGen, fc: dfc } = await dr.claim(chg, dRev, ssI('0')),
          dOwner = dr.json(WRF).owner,
          origP = rp.txt(pRel),
          nextP = `${origP}
Updated R2.
`,
          amend = (r, txt, owner, rev, gen, flS = null) => amP(r, chg, txt, { rev, owner, gen: Number(gen), faultStage: flS });
        await thA(
          [
            [origP, dOwner],
            [nextP, null],
          ].map(
            ([t, o]) =>
              () =>
                amend(dRepo, t, o, dRev, dGen),
          ),
        );
        await th0(() => amend(dRepo, nextP, dOwner, dRev, dGen, 'mir'), 'F_RET_M');
        must(dr.has(STD));
        await rcA(dRepo, chg);
        must(!dr.has(STD) && dr.txt(pRel) === nextP);
        const staleT = await dfc.task(TSI, 'start'),
          staleA = await dfc.cli(['archive', chg]),
          rev1 = await stR(wt0, chg);
        await apT(wt0, chg, rev1);
        const { gen: g1, fc: fc1 } = await rp.claim(chg, rev1, S1),
          { checkpointId: cpId, handoffRef: hRef } = await fc1.pause('Revise');
        for (const [f, msg, exp] of [
          ['prepared', 'F_AMD_P', origP],
          ['committing', 'F_AMD_C', nextP],
        ]) {
          await th0(() => amend(wt0, nextP, null, rev1, g1, f), msg);
          await rcA(wt0, chg);
          must(rp.txt(pRel) === exp);
        }
        const stRes = await rp.cli(clA(chg, ssI('9'), rev1, ['--handoff-ref', hRef])),
          staleRej = [staleT, staleA, await fc1.cli(['archive', chg])].every((r) => iCE(r, 3, 'REVISION_MISMATCH')) && iCF(stRes) && iCE(await fc1.task(TSI, 'start'), 4, 'WRITER_STALE');
        must(staleRej);
        const rev2 = await stR(wt0, chg),
          approveRes = await apT(wt0, chg, rev2, ['--from-checkpoint', cpId]),
          histOk = [
            [rev1, origP],
            [rev2, nextP],
          ].every(([rev, txt]) => rp.txt(cgR(chg, `history/${rev}/plan/proposal.md`)) === txt);
        must(histOk);
        const { fc: fc2 } = await rp.claim(chg, rev2, S2, null, dOf(approveRes).handoffRef);
        await fc2.finish(TSI, 'complete');
        const fis = [aFi, dFi],
          crArch = await wEv({ NODE_ENV: 'test' }, async () => {
            try {
              for (const fi of fis) fi.armCrash('archive_after_canonical_replace', 1);
              return await fc2.cli(['archive', chg]);
            } finally {
              for (const fi of fis) fi.clearAll();
            }
          }),
          ws = await rWB(wt0),
          pending = lsJ(mGt(ws)),
          rtJ = () => (rp.has(JRD) ? lsD(rp.abs(JRD)).filter((f) => f.endsWith('.json')) : []);
        must(iCF(crArch) && pending.length === 1 && pending[0].operation === 'archive' && pending[0].changeId === chg && rtJ().length === 1 && iCE(await fc2.cli(['archive', chg]), 4, 'RECOVERY_REQUIRED'));
        rqT();
        const recRes = await rp.ok(['archive', 'recover', 'finish']),
          recOk =
            recRes.envelope?.ok === true &&
            dOf(recRes)?.phase === 'completed' &&
            !lsJ(mGt(ws)).length &&
            !rtJ().length &&
            rp.json(ISP)?.requirements?.[0]?.id === RQI &&
            rp.json(`${MSD}/archive/${chg}/approval.json`)?.revision === rev2 &&
            !rp.has(chgP.dir);
        must(recOk);
        return wPs({
          initialRevision: rev1,
          reapprovedRevision: rev2,
          staleRevisionRejected: staleRej,
          historyPreserved: histOk,
          interruptedArchiveRecovered: recOk,
          archived: true,
        });
      }),
    );
  },
  exT = (bytes, dir) => {
    const { manifest: m, entries } = vMd.validateAndParseNpmTarballSync(bytes);
    must(m.name === PKN && m.version === PKV && entries.some((e) => !e.isDir));
    for (const e of entries) if (e.isDir) mkR(dir, e.relPath, 'package');
    for (const e of entries) if (!e.isDir) wBf(dir, e.relPath, e.data, 'package', e.mode);
  },
  rHS = (r) => sRl(r, HRF),
  pWC = ({ sourceWorktreeId, sourceCheckout, headOid }) => ({
    sourceWorktreeId,
    sourceCheckout,
    headOid,
  }),
  sWC = (a, b) =>
    !!(
      a &&
      b &&
      strP(a.sourceWorktreeId) &&
      a.sourceWorktreeId &&
      a.sourceWorktreeId === b.sourceWorktreeId &&
      [a, b].every((x) => isO(x.sourceCheckout)) &&
      jcs(a.sourceCheckout) === jcs(b.sourceCheckout) &&
      h4P(a.headOid) &&
      a.headOid === b.headOid
    ),
  sSC = (rec, ws, pkgSha) => sWC(rec, ws) && ok6(pkgSha) && rec.packageJsonSha256 === pkgSha,
  pQR = async (kPm, rawRoot) => {
    const rt0 = rlD(rawRoot),
      { gitAdminDir } = cGA(rt0),
      baseWs = await rWB(rt0),
      resWs = () => rQW(rt0);
    must(real(baseWs.gitAdminDir) === gitAdminDir);
    const mG0 = mkR(gitAdminDir, 'missionspec', void 0, true),
      noId = () => gAT(mG0, WIF) === null;
    if (noId())
      await wLk(mG0, [{ kind: 'bootstrap' }], async () => {
        cCp0(baseWs);
        if (noId()) wJR(mG0, WIF, v1({ sourceWorktreeId: lo(uuid()) }), void 0, true);
      });
    let recovered = null;
    await recoverQualificationSignature(kPm, rt0, await resWs(), (j) => {
      if (j.operation === OP_SIG && j.phase === 'committing') recovered = j;
    });
    return { cRoot: rt0, ws: await resWs(), recovered };
  },
  rPI = (r) => {
    const { bytes, sha256: pSha } = rPn(r, PKF),
      pkg = pJs(utf8(bytes), PKF);
    must(isO(pkg) && [pkg.name, pkg.version].every((s) => strP(s) && s.length > 0) && ok6(pSha));
    return { pkg, sha256: pSha };
  },
  cLP = (r, lw, rec, j = null) => {
    const { pkg, sha256: pkgSha } = rPI(r);
    must(isO(rec), 'Qualification record is not an object.');
    must(sWC(rec, lw), 'Qualification workspace context mismatch.');
    must(rec.packageJsonSha256 === pkgSha, 'Qualification package JSON SHA-256 mismatch.');
    must(
      rec.packageName === pkg.name && rec.packageVersion === pkg.version,
      'Qualifica\
tion package identity mismatch.',
    );
    if (j) must(sSC(j, lw, pkgSha), 'Qualification journal context mismatch.');
    return { pkg, pkgSha };
  },
  rPr = async (rRt, eHS = HRS) => {
    const { cRoot: cr0, ws } = await pQR(TPM, rRt),
      { pkg, sha256: pkgSha } = rPI(cr0);
    must(sWC(ws, ws) && pkg.name === PKN && pkg.version === PKV && rHS(cr0) === eHS);
    const requestSha256 = await wWL(cr0, ws, qLk(uuid()), async (lw) => (cCp0(lw), hRl(cr0, RQF, RTD) ? sRl(cr0, RQF, RTD) : null));
    return {
      cRoot: cr0,
      ws,
      pkgSha,
      packageName: pkg.name,
      packageVersion: pkg.version,
      expHSha: eHS,
      requestSha256,
    };
  },
  wSR = async (pre, bPy) => {
    const { cRoot: cr0, ws, pkgSha: packageJsonSha256, packageName, packageVersion, expHSha: eHS, requestSha256 } = pre;
    must(ok6(packageJsonSha256) && ok6(eHS));
    return wQT(cr0, ws, (lw, txId) => {
      const bound = { ...bPy, ...pWC(ws), packageJsonSha256, packageName, packageVersion };
      cLP(cr0, lw, bound);
      must(rHS(cr0) === eHS);
      must((hRl(cr0, RQF, RTD) ? sRl(cr0, RQF, RTD) : null) === requestSha256, 'Qualification signing request changed during suite.');
      const chk = cPy(bound, { allowSynthetic: false });
      must(chk.valid, chk.errors.join('; '));
      return cQS(cr0, lw, txId, OP_REQ, jDc(mSR(bound, { harnessScriptSha256: eHS })), {
        packageJsonSha256,
        harnessScriptSha256: eHS,
        ...pWC(lw),
      });
    });
  },
  mSq = async (items, fn, keyFn = (x) => x) => {
    const out = {};
    for (const x of items) out[keyFn(x)] = await fn(x);
    return out;
  },
  lgQ = (s) =>
    process.stderr.write(`[qualify] ${s}
`),
  runQualificationSuite = async () => {
    if (!testOnly) rqT();
    must(FSN === true && ok6(HRS) && SNM?.measuredHarnessSha256 === HRS && HRA === pj_(SND, HRF));
    verifyEntireSnapshotAgainstManifestSync(SND, SNM);
    rFd(HRA, null, null, HRS);
    const pre = testOnly ? null : await rPr(WTR),
      npmTool = resolveQualificationNpm(),
      sameSnap = (a, b, compareMode = true) => sDf(fSn(a), fSn(b), { compareMtime: false, compareMode }) === 0;
    await wTA('ms-pack-', async (pkT) => {
      try {
        const packOut = runQualificationNpm(
          ['pack', '--json', '--ignore-scripts', '--pack-destination', pkT],
          {
            cwd: WTR,
            ...U8,
          },
          npmTool,
        ).trim();
        let tgz = '';
        try {
          tgz = JSON.parse(packOut)?.[0]?.filename?.trim() ?? '';
        } catch {
          tgz = packOut.split(/\r?\n/).pop()?.trim() ?? '';
        }
        must(!!tgz && !/[/\\]/.test(tgz) && !tgz.includes('..') && tgz.endsWith('.tgz'));
        const tgB = rBy(pkT, tgz),
          tgS = sh2(tgB);
        rmR(pkT, tgz);
        const [exDir, sn0, pf0] = sp0('ex snap inst').map((s) => {
          const d = mkR(pkT, s);
          chmod(d, 448);
          return d;
        });
        exT(tgB, exDir);
        must(sameSnap(wtP(exDir, 'package/dist', 'package'), wtP(WTR, 'dist'), 'executable'));
        const snapTgz = sWP(sn0, tgz);
        wBf(sn0, tgz, tgB, void 0, 292);
        runQualificationNpm([...sp0('install --ignore-scripts --no-save --no-package-lock --no-audit --no-fund --silent --prefix'), pf0, snapTgz], { cwd: pf0, ...U8 }, npmTool);
        rFd(snapTgz, null, null, tgS);
        must(sameSnap(wtP(exDir, 'package', 'package'), wtP(pf0, `node_modules/${PKN}`), false));
        const instIdx = wtP(pf0, `node_modules/${PKN}/${DST}`);
        must(shF(instIdx) === sRl(WTR, DST));
        const mod = await import(pathToFileURL(instIdx).href);
        must(typeof mod.runCli === 'function');
        rCF = mod.runCli;
        cfgSup = mod.configureAdapterSupervisor ?? cfgSup;
        aFi = mod.faultInjector ?? aFi;
        must(dOf(await cOk(pf0, ['--version']))?.version === PKV);
        if (testOnly) {
          await mSq(CLS, runE2e1);
          await mSq(CLS, runE2e2);
          lgQ('Preflight passed for all six adapters. Approval-dependent journeys and signing were not run.');
          return;
        }
        const { packageName, packageVersion } = pre;
        const results = wMd(v1({
              qualifiedAt: new Date().toISOString(),
              packageName,
              packageVersion,
              packageTarballSha256: tgS,
              nodeVersion: process.version,
              os: `${process.platform}-${process.arch}`,
              clients: dtC(),
              journeys: {
                e2e1RepeatInit: await mSq(CLS, runE2e1),
                e2e2ExistingRepo: await mSq(CLS, runE2e2),
                desktopLookup: await mSq(DSK, runDl1),
              },
              adapterQualification: await mSq(DSK, runAdapters),
              directedHandoffs: await mSq(vMd.EXPECTED_DIRECTED_HANDOFFS, runHandoff, (s) => s.id),
              roundTripA34: await runA34(),
              reapprovalAndArchiveRecovery: await runReapproval(),
            }));
        const reqSha = await wSR(pre, results);
        lgQ(`Wrote unsigned signing request to ${wtP(WTR, RQF)} (sha256: ${reqSha})`);
      } finally {
        [rCF, cfgSup, aFi] = [dCl, dSp, dFi];
      }
    });
  },
  qLk = (txId) => cTL(QID, txId),
  wQT = (r, ws, fn) => {
    const txId = vTx(uuid());
    return wWL(r, ws, qLk(txId), async (lw) => {
      cCp0(lw);
      nJC(lw, QID, txId);
      return fn(lw, txId);
    });
  },
  kVr = (kPm = TPM) =>
    kPm.trim() === TPM.trim()
      ? {
          verifyBundle: vMd.verifyQualificationBundle,
          incorporateSignature: vMd.incorporateExternalQualificationSignature,
        }
      : vMd.createTestOnlyQualificationBundleVerifier(kPm),
  cSg = (bytes, eHS, kPm = TPM) => {
    must(ok6(eHS));
    const parsed = pJs(utf8(bytes), BDF),
      res = kVr(kPm).verifyBundle(parsed, {
        requireProductionAttestation: true,
        expectedHarnessScriptSha256: eHS,
      });
    must(res.valid, res.errors.join('; '));
    return parsed;
  },
  flushQualificationTarget = (r, rel, pfx, flushParent = true) => {
    const found = wPP(r, rel, pfx, 2, (fd, leaf) => {
      const st = ls0(leaf);
      if (st) { fIo(st, null); const file = fs.openSync(leaf, O_RDWR | O_NOFOLLOW); try { fs.fsyncSync(file); } finally { cl0(file); } }
      if (flushParent) fsJ(fd, st ? leaf : '.');
      return true;
    });
    if (found || !flushParent) return;
    // A missing parent may itself have been removed; flush its nearest existing ancestor without recreating it.
    for (let parent = px.dirname(px.dirname(rel)); parent !== '.'; parent = px.dirname(parent)) if (pnD(r, parent, void 0, (fd) => (fsJ(fd, '.'), true), true)) return;
    pnD(r, '', void 0, (fd) => fsJ(fd, '.'));
  },
  cQS = (r, ws, txId, op, next, ex0 = {}, onDone = null) => {
    const { rel, pfx } = qualificationTarget(op);
    return journalWrite(r, ws, txId, op, QID, [[rel, next]], pfx, {
      extra: ([e]) => ({ priorSha256: e.priorSha256, nextSha256: e.nextSha256, ...ex0 }),
      onDone: (_stg, [s], wSha) => {
        must(wSha === s.entry.nextSha256 && sRl(r, rel) === s.entry.nextSha256);
        if (rel === BDF) flushQualificationTarget(r, BDF, QDR);
        onDone?.();
      },
    });
  },
  qJE = (j) => {
    must(j.files === void 0 && isA(j.entries) && j.entries.length === 1);
    const txId = vTx(j.transactionId),
      [e] = j.entries;
    must(isO(e) && e.priorSha256 === j.priorSha256 && e.nextSha256 === j.nextSha256);
    return { txId, entry: e };
  },
  rQT = (r, sg0, j, rel, pfx, chkN = null, chkP = null) => recEntries(r, sg0, j, qJE(j).txId, [rel], pfx, chkN, chkP),
  iPr = (bytes, kPm) => {
    const obj = pJs(utf8(bytes), BDF);
    must(isO(obj));
    if (qAt(obj) !== void 0) {
      const hSha = qAt(obj)?.harnessScriptSha256;
      must(ok6(hSha));
      cSg(bytes, hSha, kPm);
      return { fmt: 'signed', hSha };
    }
    must(iLB(obj) === true);
    return { fmt: FLG, hSha: null };
  },
  recoverQualificationSignature = (kPm, r, ws, onRecovered = null) =>
    rJRc(
      r,
      ws,
      QID,
      true,
      ({ journal: j }) => j.changeId === QID || iQO(j.operation),
      mMg('qualification'),
      async (conflict) => {
        await wWL(r, ws, qLk(uuid()), async (lw) => cCp0(lw));
        if (!conflict)
          await swO(r, ws, QID, [OP_REQ, OP_SIG], (tx) => {
            const dir = sDO(tx),
              names = [RQF, BDF].flatMap((p) => [`next-${bn(p)}`, `backup-${bn(p)}`]);
            return hRl(r, dir, RTD) && lsD(wtP(r, dir, RTD)).some((n) => names.includes(n));
          });
      },
      ({ lw, stgDir: sg0, j }) => {
        must(iQO(j.operation));
        qJE(j);
        const lws = () => rLW(r, lw);
        if (j.operation === OP_REQ) {
          must(ok6(j.packageJsonSha256) && ok6(j.harnessScriptSha256) && strP(j.sourceWorktreeId) && !!j.sourceWorktreeId && isO(j.sourceCheckout) && h4P(j.headOid) && !/^([0-9a-f])\1{39}$/.test(j.headOid));
          rQT(r, sg0, j, RQF, RTD, (bytes) => {
            const hSha2 = rHS(r),
              req = pJs(utf8(bytes), RQF),
              att = qAt(req);
            cLP(r, lws(), req, j);
            must(sSC(req, j, j.packageJsonSha256) && ok6(hSha2) && att?.harnessScriptSha256 === j.harnessScriptSha256 && att.harnessScriptSha256 === hSha2 && jcs(att) === jcs(qAt(mSR(req, { harnessScriptSha256: hSha2 }))));
          });
          return;
        }
        const fmt = j.priorBundleFormat ?? (j.priorSha256 === null ? 'none' : 'signed'),
          pSha = j.priorSha256,
          pH = j.priorHarnessScriptSha256,
          hSha = rHS(r);
        must(sp0(`none ${FLG} signed`).includes(fmt) && (pSha === null ? fmt === 'none' && pH === null : h6P(pSha) && (fmt === FLG ? pH === null : fmt === 'signed' && ok6(pH))));
        validateSignatureRequest(r, lws(), j, hSha, kPm);
        rQT(r, sg0, j, BDF, QDR, (b) => cLP(r, lws(), cSg(b, hSha, kPm), j), pSha === null ? null : fmt === FLG ? (b) => must(sh2(b) === pSha && iPr(b, kPm).fmt === FLG) : (b) => cSg(b, pH, kPm));
        if (j.phase === 'committing') {
          validateSignatureRequest(r, lws(), j, hSha, kPm);
          finalizeQualificationSignature(r, j.requestSha256, j.requestCanonicalSha256 ?? signatureRequestCanonicalSha(cSg(rBy(r, BDF, QDR), hSha, kPm), hSha), j.nextSha256, hRl(r, RQF, RTD) ? rBy(r, RQF, RTD) : null);
          onRecovered?.(j);
        }
      },
    ),
  recoverQualificationJournal = (r, ws) => recoverQualificationSignature(TPM, r, ws),
  applyQualificationSignature = async (kPm, rlR, sigB64, eRS) => {
    const trimmed = strP(sigB64) ? sigB64.trim() : '';
    must(/^[A-Za-z0-9+/]{86}==$/.test(trimmed));
    const nReq = strP(eRS) ? lo(eRS.trim()) : null,
      tSha = eRS !== void 0 ? (h6P(nReq) ? nReq : fail('Bad request SHA-256.')) : void 0,
      { cRoot: cr0, ws, recovered } = await pQR(kPm, rlR);
    return wQT(cr0, ws, (lw, txId) => {
      const hSha = rHS(cr0);
      if (!hRl(cr0, RQF, RTD)) {
        if (recovered)
          must(
            !hGJ(mGt(lw), recovered.transactionId),
            'Recovered qualification j\
ournal is still active.',
          );
        return installedQualificationSignature(cr0, lw, kPm, hSha, trimmed, tSha, recovered);
      }
      const reqBytes = rBy(cr0, RQF, RTD),
        lSha = sh2(reqBytes);
      must(tSha === void 0 || lSha === tSha, 'Signature recovery request SHA-256 mismatch.');
      const uReq = pJs(utf8(reqBytes), RQF),
        { pkgSha } = cLP(cr0, lw, uReq);
      must(qAt(uReq)?.harnessScriptSha256 === hSha && jcs(uReq) === jcs(canonicalSignatureRequest(uReq, hSha)), 'Unsigned qualification signing request attestation mismatch.');
      const prior = hRl(cr0, BDF, QDR) ? iPr(rBy(cr0, BDF, QDR), kPm) : { fmt: 'none', hSha: null },
        signed = kVr(kPm).incorporateSignature(uReq, trimmed, {
          expectedHarnessScriptSha256: hSha,
        }),
        outSha = cQS(
          cr0,
          lw,
          txId,
          OP_SIG,
          jDc(signed),
          {
            requestSha256: lSha,
            requestCanonicalSha256: signatureRequestCanonicalSha(uReq, hSha),
            packageJsonSha256: pkgSha,
            ...pWC(lw),
            priorBundleFormat: prior.fmt,
            priorHarnessScriptSha256: prior.hSha,
          },
          () => (must(sRl(cr0, RQF, RTD) === lSha), finalizeQualificationSignature(cr0, lSha, signatureRequestCanonicalSha(uReq, hSha), sRl(cr0, BDF, QDR), reqBytes)),
        );
      if (kPm === TPM) lgQ(`Wrote signed bundle to ${wtP(cr0, BDF)}\
 (sha256: ${outSha})`);
      return signed;
    });
  },
  applyExternalQualificationSignature = (rlR, sigB64, eRS) => applyQualificationSignature(TPM, rlR, sigB64, eRS);
if (isM) {
  const cliArgs = hasFd3Flag ? rawArgs0.slice(1) : rawArgs0,
    die = () => {
      process.stderr.write(`Usage: node ${HRF} [--test-only | ${FSG} <base64> ${FRQ} <64-hex>]
`);
      process.exit(2);
    };
  if (!cliArgs.length || testOnly) {
    try { await runQualificationSuite(); }
    catch (error) {
      if (!(error instanceof QualificationCancelled)) throw error;
      lgQ('Qualification cancelled. No new signing request was created.');
      process.exitCode = 3;
    }
  }
  else if (cliArgs.includes(FSG)) {
    let sig,
      reqSha,
      ok = true;
    for (let i = 0; i < cliArgs.length; i++)
      if (cliArgs[i] === FSG && sig === void 0) sig = cliArgs[++i];
      else if (cliArgs[i] === FRQ && reqSha === void 0) reqSha = cliArgs[++i];
      else ok = false;
    if (!ok || !sig?.trim() || !h6P(lo(reqSha?.trim() ?? ''))) die();
    await applyExternalQualificationSignature(WTR, sig, reqSha);
  } else die();
}
export {
  applyExternalQualificationSignature,
  applyQualificationSignature as applyQualificationSignatureWithTestKey,
  otD as assertStrictlyOutsideWorktreeSync,
  cleanSnap as cleanupPrivateSnapshotDirSync,
  cleanSnap as cleanupSnapshotDir,
  cleanupStagingDir,
  sDf as compareQualificationSnapshotsForTest,
  cleanDirs as cleanupTempDirsSync,
  mDR as createDisposableDamagedFixtureRepo,
  exT as extractAndVerifyTarballFromBuffer,
  handoffWorkingBytes,
  isAnonymousQualificationFd3,
  journalWriteForTest,
  oGr as isAllowedReadOnlyGitBookkeepingArgs,
  oGL as isAllowedReadOnlyGitLaunch,
  mTD0 as mkOutsideTempDir,
  rLW as readLockedWorkspaceIdentitySync,
  readPinnedFdFileSync,
  readQualificationFd3Manifest,
  rBy as readRegularFileNoFollowSync,
  recoverPlanJournalForTest,
  recoverQualificationSignature as recoverQualificationSignatureWithTestKey,
  rEI as resolveLaunchedExecutableIdentitySync,
  resolveQualificationNpm,
  rQW as resolveQualificationWorkspace,
  runAdapters as runAdapterScenarios,
  runA34 as runContinuousRoundTripA34,
  runDl1,
  runE2e1,
  runE2e2,
  runHandoff as runHandoffMatrix,
  runQualificationNpm,
  runReapproval as runReapprovalAndArchiveRecovery,
  validateSignatureRequest,
  verifyEntireSnapshotAgainstManifestSync,
  oLn as withObservedChildProcessLaunches,
};
